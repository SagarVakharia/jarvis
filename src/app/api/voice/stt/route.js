import { NextResponse } from 'next/server';
import { verifyCsrfToken } from '../../../../lib/secrets.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!verifyCsrfToken(request.headers.get('x-jarvis-csrf'))) {
    return NextResponse.json({ error: 'Invalid CSRF token.' }, { status: 403 });
  }

  try {
    const wavBytes = await request.arrayBuffer();
    if (!wavBytes || wavBytes.byteLength === 0 || wavBytes.byteLength > 15 * 1024 * 1024) {
      return NextResponse.json({ error: 'Invalid audio payload size.' }, { status: 400 });
    }

    const res = await fetch('http://127.0.0.1:3001/stt', {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/wav',
        'X-Jarvis-Voice-Token': process.env.JARVIS_VOICE_TOKEN || '',
      },
      body: wavBytes,
      signal: AbortSignal.timeout(90000),
    });
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { error: `Voice server offline (127.0.0.1:3001): ${err.message}` },
      { status: 503 }
    );
  }
}
