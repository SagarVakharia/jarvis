import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCsrfToken } from '../../../../lib/secrets.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TtsSchema = z.object({
  text: z.string().min(1).max(2000),
  voice: z.string().max(40).default('af_heart'),
  speed: z.number().min(0.7).max(1.4).default(1.0),
});

export async function POST(request) {
  if (!verifyCsrfToken(request.headers.get('x-jarvis-csrf'))) {
    return NextResponse.json({ error: 'Invalid CSRF token.' }, { status: 403 });
  }

  let body;
  try {
    body = TtsSchema.parse(await request.json());
  } catch (err) {
    return NextResponse.json({ error: `Invalid request: ${err.message}` }, { status: 400 });
  }

  try {
    const res = await fetch('http://127.0.0.1:3001/tts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Jarvis-Voice-Token': process.env.JARVIS_VOICE_TOKEN || '',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
    if (!res.ok) {
      const errText = await res.text();
      return NextResponse.json({ error: errText.slice(0, 300) }, { status: res.status });
    }
    const audio = await res.arrayBuffer();
    return new NextResponse(audio, {
      status: 200,
      headers: {
        'Content-Type': 'audio/wav',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: `Voice server offline (127.0.0.1:3001): ${err.message}` },
      { status: 503 }
    );
  }
}
