import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';

const GLOBAL_STATE = globalThis.__jarvisSecrets ?? (globalThis.__jarvisSecrets = {
  masterKey: null,
  csrfToken: crypto.randomBytes(32).toString('hex'),
});

const DPAPI_SCRIPT = path.resolve(process.cwd(), 'scripts', 'dpapi-secret.ps1');

/**
 * Retrieves (or generates on first run) the 32-byte AES-256 master key
 * protected by Windows DPAPI (CurrentUser scope). Never stored in .env or Git.
 */
export function getMasterKey() {
  if (GLOBAL_STATE.masterKey) {
    return GLOBAL_STATE.masterKey;
  }
  const hex = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', DPAPI_SCRIPT, '-Action', 'get'],
    { encoding: 'utf8', windowsHide: true, timeout: 45000 }
  ).trim();

  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error('DPAPI master key retrieval returned invalid key material.');
  }
  GLOBAL_STATE.masterKey = Buffer.from(hex, 'hex');
  return GLOBAL_STATE.masterKey;
}

export function getCsrfToken() {
  return GLOBAL_STATE.csrfToken;
}

export function verifyCsrfToken(candidate) {
  if (typeof candidate !== 'string' || candidate.length !== GLOBAL_STATE.csrfToken.length) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(candidate, 'utf8'),
    Buffer.from(GLOBAL_STATE.csrfToken, 'utf8')
  );
}
