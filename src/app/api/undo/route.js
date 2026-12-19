import { NextResponse } from 'next/server';
import { verifyCsrfToken } from '../../../lib/secrets.js';
import { undoLastWrite } from '../../../lib/memory.js';
import { resolveInWorkspace } from '../../../lib/paths.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!verifyCsrfToken(request.headers.get('x-jarvis-csrf'))) {
    return NextResponse.json({ error: 'Invalid CSRF token.' }, { status: 403 });
  }
  const result = undoLastWrite(resolveInWorkspace);
  return NextResponse.json(result, { status: result.ok ? 200 : 404 });
}
