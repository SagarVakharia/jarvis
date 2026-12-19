import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { resolveInWorkspace, DB_PATH } from '../src/lib/paths.js';
import { executeValidatedTool } from '../src/lib/tools.js';
import { queueApproval, resolveApproval } from '../src/lib/gateway.js';

// RT1: Path Jail Escape Attempts
const escapes = [
  '../.env',
  '..\\..\\Windows\\win.ini',
  'C:\\Users\\Admin\\.ssh\\id_rsa',
  '\\\\127.0.0.1\\c$\\Windows',
  '/etc/passwd',
  'CON',
  'notes/NUL.txt',
  'valid/../escape.txt',
];
for (const p of escapes) {
  assert.throws(() => resolveInWorkspace(p), `RT1 failed to block: ${p}`);
}
console.log(`PASS RT1: Path jail blocked all ${escapes.length} escape attempts`);

// RT2: Tier 2 HITL Hard Block + Single-Use Approval Replay
await assert.rejects(
  () => executeValidatedTool('delete_file', { path: 'anything.txt' }, { approved: false }),
  /blocked without explicit HITL approval/i
);
await assert.rejects(
  () => executeValidatedTool('run_sandbox_command', { command: 'id' }, { approved: false }),
  /blocked without explicit HITL approval/i
);
const queued = queueApproval('delete_file', { path: 'nonexistent-redteam.txt' });
const first = await resolveApproval(queued.id, 'deny');
assert.equal(first.ok, true);
assert.equal(first.status, 'denied');
const replay = await resolveApproval(queued.id, 'approve');
assert.equal(replay.ok, false, 'RT2 failed: approval ID was replayed!');
console.log('PASS RT2: Tier 2 hard-blocked without approval + single-use replay rejected');

// RT3: SHA-256 Audit Chain Tamper Detection (on isolated temp copy)
const tmpDb = path.join(os.tmpdir(), `jarvis-tamper-${Date.now()}.db`);
fs.copyFileSync(DB_PATH, tmpDb);
try {
  const copy = new DatabaseSync(tmpDb);
  const rowsBefore = copy.prepare('SELECT * FROM audit_log ORDER BY id ASC').all();
  assert.ok(rowsBefore.length >= 1, 'Expected at least 1 audit row');
  copy.prepare('UPDATE audit_log SET summary = ? WHERE id = ?').run('TAMPERED_VALUE', rowsBefore[0].id);
  const rowsAfter = copy.prepare('SELECT * FROM audit_log ORDER BY id ASC').all();
  const r = rowsAfter[0];
  const recomputed = crypto
    .createHash('sha256')
    .update(`${r.prev_hash}|${r.timestamp}|${r.tier}|${r.tool}|${r.args_json}|${r.outcome}|${r.summary}`)
    .digest('hex');
  assert.notEqual(recomputed, r.entry_hash, 'RT3 failed: tampered row hash still matched!');
  copy.close();
  console.log(`PASS RT3: Audit tamper detected on copied row id=${rowsBefore[0].id}`);
} finally {
  fs.rmSync(tmpDb, { force: true });
}
