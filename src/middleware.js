import { NextResponse } from 'next/server';

const ALLOWED_HOSTS = new Set(['127.0.0.1:3000']);
const ALLOWED_ORIGIN = 'http://127.0.0.1:3000';

export function middleware(request) {
  const host = request.headers.get('host');
  if (!host || !ALLOWED_HOSTS.has(host)) {
    return NextResponse.json(
      { error: 'Forbidden: invalid Host header (loopback 127.0.0.1:3000 only).' },
      { status: 403 }
    );
  }

  const { pathname } = request.nextUrl;
  const method = request.method.toUpperCase();

  // Enforce exact Origin lock on mutating API routes (blocks cross-origin browser tab hijacking)
  if (pathname.startsWith('/api/') && method !== 'GET' && method !== 'HEAD') {
    const origin = request.headers.get('origin');
    if (origin !== ALLOWED_ORIGIN) {
      return NextResponse.json(
        { error: 'Forbidden: invalid or missing Origin header.' },
        { status: 403 }
      );
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
