import type { HttpMethod } from '../types.js';

const METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'upgrade',
  'keep-alive',
  'te',
  'trailer',
  'proxy-connection',
  'proxy-authorization',
]);

const MAX_BODY = 256 * 1024;
const MAX_HEADERS = 40;

export interface TryPayload {
  method: HttpMethod;
  path: string;
  headers: Record<string, string>;
  body?: string;
}

export function nextTryPath(input: string): string | null {
  if (!input.startsWith('/') || input.startsWith('//')) return null;
  if (input.includes('\\') || input.includes('://') || input.includes('@')) return null;
  let url: URL;
  try {
    url = new URL(input, 'http://next.local');
  } catch {
    return null;
  }
  if (url.origin !== 'http://next.local' || url.username || url.password) return null;
  return `${url.pathname}${url.search}`;
}

export function readTryPayload(input: unknown): TryPayload | null {
  if (!input || typeof input !== 'object') return null;
  const record = input as Record<string, unknown>;
  if (typeof record.method !== 'string' || !METHODS.has(record.method as HttpMethod)) return null;
  if (typeof record.path !== 'string') return null;
  const path = nextTryPath(record.path);
  if (!path) return null;
  const headers = sanitizeTryHeaders(record.headers);
  if (!headers) return null;
  const payload: TryPayload = { method: record.method as HttpMethod, path, headers };
  if (typeof record.body === 'string') {
    if (record.body.length > MAX_BODY) return null;
    if (payload.method !== 'GET' && payload.method !== 'HEAD' && record.body.length > 0) payload.body = record.body;
  } else if (record.body !== undefined && record.body !== null) {
    return null;
  }
  return payload;
}

function sanitizeTryHeaders(input: unknown): Record<string, string> | null {
  if (input === undefined || input === null) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const headers: Record<string, string> = {};
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_HEADERS) return null;
  for (const [name, value] of entries) {
    if (!/^[A-Za-z0-9-]+$/.test(name)) return null;
    if (HOP_BY_HOP.has(name.toLowerCase())) continue;
    if (typeof value !== 'string' || value.length > 8_000 || /[\r\n]/.test(value)) return null;
    headers[name] = value;
  }
  return headers;
}
