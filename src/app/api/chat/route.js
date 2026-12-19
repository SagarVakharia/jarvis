import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCsrfToken } from '../../../lib/secrets.js';
import { runChatTurn } from '../../../lib/gateway.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ChatBodySchema = z.object({
  message: z.string().min(1).max(8000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(4000),
      })
    )
    .max(12)
    .default([]),
});

export async function POST(request) {
  if (!verifyCsrfToken(request.headers.get('x-jarvis-csrf'))) {
    return NextResponse.json({ error: 'Invalid CSRF token.' }, { status: 403 });
  }

  let body;
  try {
    body = ChatBodySchema.parse(await request.json());
  } catch (err) {
    return NextResponse.json({ error: `Invalid request: ${err.message}` }, { status: 400 });
  }

  try {
    const result = await runChatTurn({
      userMessage: body.message,
      history: body.history,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err.name === 'AbortError') {
      return NextResponse.json({ error: 'Generation aborted by Panic Stop.' }, { status: 499 });
    }
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
