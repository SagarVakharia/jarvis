import { NextResponse } from 'next/server';
import { getRecentAudit, verifyAuditChain } from '../../../lib/memory.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json({
      chain: verifyAuditChain(),
      entries: getRecentAudit(40),
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
