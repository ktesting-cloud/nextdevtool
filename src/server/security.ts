import { isIPv4 } from 'node:net';
import type { MiddlewareHandler } from 'hono';

function loopback(host: string): boolean {
  const value = host.toLowerCase();
  return value === 'localhost' || value === '::1' || (value.startsWith('127.') && isIPv4(value));
}

export function dashboardProtection(
  host: string,
  getPort: () => number,
  authenticatedProxyOrigin?: string,
): MiddlewareHandler {
  let external: URL | undefined;
  if (authenticatedProxyOrigin !== undefined) {
    external = new URL(authenticatedProxyOrigin);
    if (external.protocol !== 'https:' || external.username || external.password ||
        external.pathname !== '/' || external.search || external.hash) {
      throw new Error('An authenticated proxy origin must be an HTTPS origin.');
    }
  } else if (!loopback(host)) {
    throw new Error('A non-loopback dashboard requires --authenticated-proxy-origin behind an authenticated HTTPS proxy.');
  }

  return async (c, next) => {
    c.header('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'");
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');

    const api = c.req.path.startsWith('/api/');

    const authority = c.req.header('host')?.toLowerCase();
    const port = getPort();
    const boundHost = host.includes(':') ? `[${host}]` : host.toLowerCase();
    const localHosts = [boundHost, 'localhost', '127.0.0.1', '[::1]'];
    const expected = external
      ? (authority === external.host ? external.origin : undefined)
      : (authority && localHosts.some((local) => authority === `${local}:${port}` || (port === 80 && authority === local))
          ? new URL(`http://${authority}`).origin
          : undefined);
    const origin = c.req.header('origin');
    if (!expected || (origin !== undefined && origin !== expected) || (api && c.req.header('sec-fetch-site') === 'cross-site')) {
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'forbidden-origin' }, 403);
    }

    await next();
    if (api) c.header('Cache-Control', 'no-store');
  };
}

/** Read at most limit bytes, including for responses with no Content-Length. */
export async function readBoundedText(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return { text: '', truncated: false };
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text: text + decoder.decode(), truncated: false };
      if (value.byteLength > limit) {
        text += decoder.decode(value.subarray(0, limit));
        await reader.cancel().catch(() => undefined);
        return { text, truncated: true };
      }
      text += decoder.decode(value, { stream: true });
      limit -= value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}
