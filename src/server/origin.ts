import type { IncomingHttpHeaders } from 'node:http';

/** False when a browser says the request came from another website. Command line clients send neither header. */
export function sameSite(headers: IncomingHttpHeaders): boolean {
  const { origin, host } = headers;
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === (host || '').toLowerCase();
  } catch {
    return false;
  }
}
