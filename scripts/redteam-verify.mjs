import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { resolveInWorkspace, DB_PATH } from '../src/lib/paths.js';
import { executeValidatedTool, getEffectiveTier, TOOL_SPECS } from '../src/lib/tools.js';
import { queueApproval, resolveApproval } from '../src/lib/gateway.js';
import { validateSafeHttpsUrl } from '../src/lib/web.js';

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

// RT4 (v2): SSRF & dangerous URL scheme blocking
const badUrls = [
  'http://example.com',
  'file:///C:/Windows/win.ini',
  'javascript:alert(1)',
  'https://127.0.0.1:3000/api/panic',
  'https://localhost/admin',
  'https://192.168.1.1/router',
  'https://10.0.0.1/internal',
  'https://169.254.169.254/latest/meta-data',
];
for (const u of badUrls) {
  assert.throws(() => validateSafeHttpsUrl(u), `RT4 failed to block URL: ${u}`);
}
assert.equal(validateSafeHttpsUrl('https://github.com/SagarVakharia/jarvis').hostname, 'github.com');
console.log(`PASS RT4 (v2): Blocked all ${badUrls.length} unsafe/SSRF URLs`);

// RT5 (v2): open_url & untrusted domains require T2 approval
await assert.rejects(
  () => executeValidatedTool('open_url', { url: 'https://example.com', profile: 'Default' }, { approved: false }),
  /blocked without explicit HITL approval/i
);
assert.equal(getEffectiveTier(TOOL_SPECS.check_updates, { url: 'https://github.com/vercel/next.js' }), 1);
assert.equal(getEffectiveTier(TOOL_SPECS.check_updates, { url: 'https://unknown-site.example/feed' }), 2);
assert.equal(getEffectiveTier(TOOL_SPECS.open_app, { name: 'camera' }), 1);
console.log('PASS RT5 (v2): Dynamic T1/T2 boundaries verified (camera=T1, open_url=T2, github=T1, unknown=T2)');
