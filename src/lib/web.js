import dns from 'node:dns/promises';
import net from 'node:net';

function isPrivateIp(ip) {
  if (!net.isIP(ip)) return true;
  if (ip === '::1' || ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd')) {
    return true;
  }
  const normalized = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const parts = normalized.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Validates that a URL is strictly HTTPS and does not target localhost/LAN/metadata IPs.
 */
export function validateSafeHttpsUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Only https:// URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`Blocked local/internal host: ${host}`);
  }
  if (net.isIP(host) && isPrivateIp(host)) {
    throw new Error(`Blocked private IP address: ${host}`);
  }
  return parsed;
}

export async function assertPublicDns(hostname) {
  const results = await dns.lookup(hostname, { all: true });
  if (!results.length) {
    throw new Error(`Could not resolve hostname: ${hostname}`);
  }
  for (const r of results) {
    if (isPrivateIp(r.address)) {
      throw new Error(`Blocked SSRF: ${hostname} resolved to private IP ${r.address}`);
    }
  }
}

export function stripHtmlToText(html, maxChars = 6000) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

/**
 * Read-only, SSRF-protected HTTPS fetch for checking public updates.
 */
export async function fetchPublicUpdateText(rawUrl) {
  const parsed = validateSafeHttpsUrl(rawUrl);
  await assertPublicDns(parsed.hostname);

  const res = await fetch(parsed.toString(), {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
    headers: {
      'User-Agent': 'JarvisLocal/2.0 (read-only update checker)',
      Accept: 'text/html,application/json,text/plain',
    },
  });

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location') || '';
    throw new Error(`Redirect blocked (${res.status}) to ${loc.slice(0, 120)}`);
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${parsed.hostname}`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const raw = (await res.text()).slice(0, 512 * 1024);
  const text = contentType.includes('json')
    ? raw.slice(0, 6000)
    : stripHtmlToText(raw, 6000);

  return {
    url: parsed.toString(),
    hostname: parsed.hostname,
    contentType,
    text,
  };
}
