import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCsrfToken } from '../../../lib/secrets.js';
import { resolveApproval } from '../../../lib/gateway.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ApproveSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  decision: z.enum(['approve', 'deny']),
});

export async function POST(request) {
  if (!verifyCsrfToken(request.headers.get('x-jarvis-csrf'))) {
    return NextResponse.json({ error: 'Invalid CSRF token.' }, { status: 403 });
  }

  let body;
  try {
    body = ApproveSchema.parse(await request.json());
  } catch (err) {
    return NextResponse.json({ error: `Invalid request: ${err.message}` }, { status: 400 });
  }

  const outcome = await resolveApproval(body.id, body.decision);
  if (!outcome.ok) {
    return NextResponse.json(outcome, { status: 404 });
  }
  return NextResponse.json(outcome);
}
