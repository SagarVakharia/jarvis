import os from 'node:os';
import { NextResponse } from 'next/server';
import { getCsrfToken } from '../../../lib/secrets.js';
import { verifyAuditChain } from '../../../lib/memory.js';
import { listPendingApprovals } from '../../../lib/gateway.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  let ollamaOnline = false;
  let loadedModels = [];
  try {
    const res = await fetch('http://127.0.0.1:11434/api/ps', {
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) {
      ollamaOnline = true;
      const data = await res.json();
      loadedModels = (data.models || []).map((m) => ({
        name: m.name,
        sizeGb: Number((m.size / 1e9).toFixed(2)),
        vramGb: Number((m.size_vram / 1e9).toFixed(2)),
      }));
    }
  } catch {
    ollamaOnline = false;
  }

  let audit = { valid: true, count: 0 };
  try {
    audit = verifyAuditChain();
  } catch (err) {
    audit = { valid: false, error: err.message };
  }

  return NextResponse.json({
    csrfToken: getCsrfToken(),
    ollamaOnline,
    loadedModels,
    audit,
    pendingApprovals: listPendingApprovals(),
    memory: {
      totalGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
      freeGb: Number((os.freemem() / 1024 ** 3).toFixed(2)),
    },
  });
}
