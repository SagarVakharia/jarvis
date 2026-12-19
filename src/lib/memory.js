import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR, DB_PATH, SNAPSHOT_DIR } from './paths.js';
import { getMasterKey } from './secrets.js';

const GENESIS_HASH = '0'.repeat(64);
const GLOBAL_DB = globalThis.__jarvisDbState ?? (globalThis.__jarvisDbState = { db: null });

function getDb() {
  if (GLOBAL_DB.db) return GLOBAL_DB.db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      title_enc TEXT NOT NULL,
      content_enc TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      iv_title TEXT NOT NULL,
      tag_title TEXT NOT NULL,
      iv_content TEXT NOT NULL,
      tag_content TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL,
      tier INTEGER NOT NULL,
      tool TEXT NOT NULL,
      args_json TEXT NOT NULL,
      outcome TEXT NOT NULL,
      summary TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      entry_hash TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      existed INTEGER NOT NULL,
      backup_file TEXT,
      restored INTEGER NOT NULL DEFAULT 0
    );
  `);

  GLOBAL_DB.db = db;
  return db;
}

function encryptText(plainText) {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    data: enc.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
  };
}

function decryptText(dataB64, ivB64, tagB64) {
  const key = getMasterKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

function computeAuditHash(prevHash, timestamp, tier, tool, argsJson, outcome, summary) {
  return crypto
    .createHash('sha256')
    .update(`${prevHash}|${timestamp}|${tier}|${tool}|${argsJson}|${outcome}|${summary}`)
    .digest('hex');
}

export function appendAudit({ tier, tool, args = {}, outcome, summary = '' }) {
  const db = getDb();
  const last = db.prepare('SELECT entry_hash FROM audit_log ORDER BY id DESC LIMIT 1').get();
  const prevHash = last ? last.entry_hash : GENESIS_HASH;
  const timestamp = new Date().toISOString();
  const argsJson = JSON.stringify(args ?? {});
  const safeSummary = String(summary).slice(0, 500);
  const entryHash = computeAuditHash(prevHash, timestamp, tier, tool, argsJson, outcome, safeSummary);

  db.prepare(`
    INSERT INTO audit_log (timestamp, tier, tool, args_json, outcome, summary, prev_hash, entry_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(timestamp, tier, tool, argsJson, outcome, safeSummary, prevHash, entryHash);

  return { timestamp, tier, tool, outcome, entryHash };
}

export function verifyAuditChain() {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM audit_log ORDER BY id ASC').all();
  let expectedPrev = GENESIS_HASH;

  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, count: rows.length, brokenAtId: row.id, reason: 'prev_hash mismatch' };
    }
    const recomputed = computeAuditHash(
      row.prev_hash,
      row.timestamp,
      row.tier,
      row.tool,
      row.args_json,
      row.outcome,
      row.summary
    );
    if (row.entry_hash !== recomputed) {
      return { valid: false, count: rows.length, brokenAtId: row.id, reason: 'entry_hash mismatch' };
    }
    expectedPrev = row.entry_hash;
  }

  return { valid: true, count: rows.length, headHash: expectedPrev };
}

export function getRecentAudit(limit = 30) {
  const db = getDb();
  return db
    .prepare('SELECT id, timestamp, tier, tool, outcome, summary, entry_hash FROM audit_log ORDER BY id DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, Number(limit) || 30)));
}

export function saveEncryptedMemory({ title, content, tags = [] }) {
  const db = getDb();
  const tEnc = encryptText(title);
  const cEnc = encryptText(content);
  const createdAt = new Date().toISOString();
  const res = db.prepare(`
    INSERT INTO memories (created_at, title_enc, content_enc, tags_json, iv_title, tag_title, iv_content, tag_content)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    createdAt,
    tEnc.data,
    cEnc.data,
    JSON.stringify(tags),
    tEnc.iv,
    tEnc.tag,
    cEnc.iv,
    cEnc.tag
  );
  return { id: Number(res.lastInsertRowid), createdAt, title };
}

export function searchEncryptedMemories(query, limit = 5) {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM memories ORDER BY id DESC LIMIT 200').all();
  const qTerms = String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);

  const scored = [];
  for (const row of rows) {
    try {
      const title = decryptText(row.title_enc, row.iv_title, row.tag_title);
      const content = decryptText(row.content_enc, row.iv_content, row.tag_content);
      const tags = JSON.parse(row.tags_json || '[]');
      const hay = `${title} ${content} ${tags.join(' ')}`.toLowerCase();
      let score = 0;
      if (qTerms.length === 0) {
        score = 1;
      } else {
        for (const term of qTerms) {
          if (hay.includes(term)) score += 1;
        }
      }
      if (score > 0 || qTerms.length === 0) {
        scored.push({
          id: row.id,
          createdAt: row.created_at,
          title,
          content: content.slice(0, 600),
          tags,
          score,
        });
      }
    } catch {
      // Skip rows that fail authentication tag verification
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || b.id - a.id)
    .slice(0, Math.max(1, Math.min(20, Number(limit) || 5)));
}

export function recordSnapshot(relPath, absPath) {
  const db = getDb();
  const existed = fs.existsSync(absPath);
  let backupFile = null;

  if (existed && fs.statSync(absPath).isFile()) {
    const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.bak`;
    backupFile = path.join(SNAPSHOT_DIR, safeName);
    fs.copyFileSync(absPath, backupFile);
  }

  const res = db.prepare(`
    INSERT INTO snapshots (created_at, rel_path, existed, backup_file, restored)
    VALUES (?, ?, ?, ?, 0)
  `).run(new Date().toISOString(), relPath, existed ? 1 : 0, backupFile);

  return { id: Number(res.lastInsertRowid), relPath, existed, backupFile };
}

export function undoLastWrite(resolveFn) {
  const db = getDb();
  const snap = db
    .prepare('SELECT * FROM snapshots WHERE restored = 0 ORDER BY id DESC LIMIT 1')
    .get();

  if (!snap) {
    return { ok: false, message: 'No Tier 1 write snapshot available to undo.' };
  }

  const target = resolveFn(snap.rel_path);
  if (snap.existed && snap.backup_file && fs.existsSync(snap.backup_file)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(snap.backup_file, target);
  } else if (!snap.existed && fs.existsSync(target)) {
    fs.unlinkSync(target);
  }

  db.prepare('UPDATE snapshots SET restored = 1 WHERE id = ?').run(snap.id);
  appendAudit({
    tier: 1,
    tool: 'undo_write',
    args: { relPath: snap.rel_path, snapshotId: snap.id },
    outcome: 'restored',
    summary: snap.existed ? `Restored ${snap.rel_path}` : `Removed newly created ${snap.rel_path}`,
  });

  return {
    ok: true,
    message: snap.existed
      ? `Restored previous version of "${snap.rel_path}".`
      : `Removed newly created file "${snap.rel_path}".`,
    relPath: snap.rel_path,
  };
}
