import { open } from 'node:fs/promises';
import path from 'node:path';
import type { DevServerHint } from '../types.js';

/** Ports checked only when `--target` is omitted. The result is a hint, not a boot requirement. */
export const DEFAULT_PROBE_PORTS: readonly number[] = [
  3000, 3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008, 3009, 3010,
];

const PROBE_TIMEOUT_MS = 400;

interface ProbeHit {
  reachable: boolean;
  mcp: boolean;
  nextLike: boolean;
}

export function normalizeTargetUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('Invalid target URL: value is empty');
  }

  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withProtocol);
  } catch {
    throw new Error(`Invalid target URL: ${input}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Target URL must use http or https: ${input}`);
  }
  if (!url.hostname) {
    throw new Error(`Invalid target URL: ${input}`);
  }

  return url.origin;
}

/** True when the URL can only reach this machine. */
export function isLoopbackTarget(url: string): boolean {
  const host = new URL(url).hostname.replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function assertAllowedTarget(input: string, allowRemote = false): void {
  const url = normalizeTargetUrl(input);
  if (allowRemote || isLoopbackTarget(url)) return;
  throw new Error(`${url} is not on this computer, and the API explorer would send requests to it. Add --allow-remote-target if you trust that server.`);
}

/** Port of the dev server running in this project. Next.js 16 writes it to `<distDir>/dev/lock`. */
export async function runningDevPort(projectRoot: string, distDir = '.next'): Promise<number | null> {
  let handle;
  try {
    handle = await open(path.resolve(projectRoot, distDir, 'dev', 'lock'), 'r');
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    const port = (JSON.parse(buffer.toString('utf8', 0, bytesRead)) as { port?: unknown }).port;
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    // Older Next.js versions write no port, and Windows can refuse to read a held lock.
    return null;
  } finally {
    await handle?.close();
  }
}

function isNextResponse(response: Response): boolean {
  const poweredBy = response.headers.get('x-powered-by') ?? '';
  if (poweredBy.toLowerCase().includes('next.js')) {
    return true;
  }
  for (const [name] of response.headers) {
    if (name.startsWith('x-next')) {
      return true;
    }
  }
  return false;
}

function probeSignal(parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  if (!parent) return timeout;
  return AbortSignal.any([timeout, parent]);
}

async function probeDevServer(baseUrl: string, signal?: AbortSignal): Promise<ProbeHit> {
  const unreachable: ProbeHit = { reachable: false, mcp: false, nextLike: false };
  if (signal?.aborted) return unreachable;
  try {
    const response = await fetch(new URL('/_next/mcp', `${baseUrl}/`), {
      method: 'GET',
      redirect: 'manual',
      signal: probeSignal(signal),
    });
    const hit: ProbeHit = {
      reachable: true,
      mcp: response.status !== 404,
      nextLike: isNextResponse(response),
    };
    await response.body?.cancel().catch(() => undefined);
    return hit;
  } catch {
    return unreachable;
  }
}

/**
 * Resolves the Next.js dev server origin.
 * An explicit URL always wins. Otherwise ports 3000–3010 are probed.
 * A missing dev server, or a dev server without `/_next/mcp`, does not throw.
 */
export async function resolveDevServerTarget(
  explicitUrl?: string,
  ports: readonly number[] = DEFAULT_PROBE_PORTS,
  signal?: AbortSignal,
): Promise<DevServerHint | null> {
  if (explicitUrl !== undefined) {
    const url = normalizeTargetUrl(explicitUrl);
    const hit = await probeDevServer(url, signal);
    return {
      url,
      source: 'flag',
      mcpReachable: hit.mcp,
      reachable: hit.reachable,
    };
  }

  let fallback: DevServerHint | null = null;
  for (const port of ports) {
    if (signal?.aborted) break;
    const url = `http://127.0.0.1:${port}`;
    const hit = await probeDevServer(url, signal);
    if (!hit.reachable) {
      continue;
    }
    if (hit.mcp) {
      return { url, source: 'probe', mcpReachable: true, reachable: true };
    }
    if (hit.nextLike && !fallback) {
      fallback = { url, source: 'probe', mcpReachable: false, reachable: true };
    }
  }

  return fallback;
}
