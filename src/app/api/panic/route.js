import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { NextResponse } from 'next/server';
import { verifyCsrfToken } from '../../../lib/secrets.js';
import { abortAllActiveTurns } from '../../../lib/gateway.js';
import { appendAudit } from '../../../lib/memory.js';

const execFileAsync = promisify(execFile);
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!verifyCsrfToken(request.headers.get('x-jarvis-csrf'))) {
    return NextResponse.json({ error: 'Invalid CSRF token.' }, { status: 403 });
  }

  const abortedTurns = abortAllActiveTurns();
  const script = path.resolve(process.cwd(), 'scripts', 'panic-stop.ps1');
  let podmanStatus = { ok: false };

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { timeout: 10000, windowsHide: true }
    );
    podmanStatus = JSON.parse(stdout.trim());
  } catch (err) {
    podmanStatus = { ok: false, error: err.message };
  }

  appendAudit({
    tier: 2,
    tool: 'panic_stop',
    args: { abortedTurns },
    outcome: 'triggered',
    summary: `Panic Stop killed containers=${Boolean(podmanStatus.killedContainers)}, aborted=${abortedTurns}`,
  });

  return NextResponse.json({ ok: true, abortedTurns, podmanStatus });
}
