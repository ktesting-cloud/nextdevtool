import { readFileSync } from 'node:fs';
import type { CompilationIssue, LiveDevError, LiveRouteLists } from '../types.js';
import { readBoundedText } from './security.js';

const MAX_MCP_RESPONSE = 1024 * 1024;
const MCP_TIMEOUT_MS = 5_000;
const { version: PACKAGE_VERSION } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version: string };

interface RpcResponse {
  status: number;
  sessionId: string | null;
  contentType: string | null;
  body: string;
}

let rpcId = 0;

function nextRpcId(): number {
  rpcId += 1;
  return rpcId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0) names.push(item);
  }
  return names;
}

function textContent(content: unknown): string {
  if (!Array.isArray(content)) return '';
  for (const item of content) {
    if (!isRecord(item)) continue;
    if (item.type === 'text' && typeof item.text === 'string') return item.text;
  }
  return '';
}

function needsInitialize(status: number, body: string): boolean {
  const lower = body.toLowerCase();
  return (
    lower.includes('not initialized') ||
    lower.includes('session not found') ||
    lower.includes('missing session') ||
    (status === 400 && lower.includes('session'))
  );
}

/**
 * Next.js replies with either a JSON body or an SSE `data:` line.
 * The tool payload is JSON stored in `result.content[0].text`.
 */
export function parseMcpToolResult(contentType: string | null, body: string): unknown {
  const message = extractRpcMessage(contentType, body);
  if (message.error) {
    const reason = isRecord(message.error) && typeof message.error.message === 'string' ? message.error.message : 'MCP tool call failed';
    throw new Error(reason);
  }
  if (!isRecord(message.result)) {
    throw new Error('MCP response is missing a result');
  }
  const text = textContent(message.result.content);
  if (message.result.isError === true) {
    throw new Error(text || 'MCP tool returned an error');
  }
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function extractRpcMessage(contentType: string | null, body: string): Record<string, unknown> {
  const trimmed = body.trim();
  if (!trimmed) {
    throw new Error('Empty MCP response');
  }

  const type = (contentType ?? '').toLowerCase();
  if (type.includes('application/json') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (isRecord(parsed)) return parsed;
    } catch {
      // Fall through to the SSE framing Next.js still sends.
    }
  }

  const messages: Record<string, unknown>[] = [];
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const parsed = JSON.parse(payload) as unknown;
      if (isRecord(parsed) && ('result' in parsed || 'error' in parsed)) {
        messages.push(parsed);
      }
    } catch {
      // Ignore progress or comment lines.
    }
  }

  const message = messages[messages.length - 1];
  if (!message) {
    throw new Error('MCP event stream had no JSON-RPC result');
  }
  return message;
}

async function postJsonRpc(
  endpoint: string,
  message: unknown,
  sessionId: string | null,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<RpcResponse> {
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(message),
    redirect: 'manual',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
  const { text: body, truncated } = await readBoundedText(response.body, MAX_MCP_RESPONSE);
  if (truncated) throw new Error('MCP response exceeded the size limit');
  return {
    status: response.status,
    sessionId: response.headers.get('mcp-session-id'),
    contentType: response.headers.get('content-type'),
    body,
  };
}

export interface NextMcpClient {
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
}

/** Small Streamable HTTP client for the Next.js dev server's `/_next/mcp`. */
export function createMcpClient(endpoint: string, timeoutMs = MCP_TIMEOUT_MS): NextMcpClient {
  let sessionId: string | null = null;
  let triedInitialize = false;

  async function initialize(signal: AbortSignal): Promise<void> {
    const init = await postJsonRpc(
      endpoint,
      {
        jsonrpc: '2.0',
        id: nextRpcId(),
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'nextdevtool', version: PACKAGE_VERSION },
        },
      },
      null,
      signal,
      timeoutMs,
    );
    if (init.sessionId) sessionId = init.sessionId;
    if (init.status < 200 || init.status >= 300) {
      throw new Error(`MCP initialize failed: HTTP ${init.status}`);
    }
    try {
      await postJsonRpc(endpoint, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId, signal, timeoutMs);
    } catch {
      // The initialized notification is optional for a stateless dev server.
    }
  }

  return {
    async callTool(name, args, signal) {
      const request = () =>
        postJsonRpc(
          endpoint,
          {
            jsonrpc: '2.0',
            id: nextRpcId(),
            method: 'tools/call',
            params: { name, arguments: args },
          },
          sessionId,
          signal,
          timeoutMs,
        );

      let response = await request();
      if (!triedInitialize && needsInitialize(response.status, response.body)) {
        triedInitialize = true;
        await initialize(signal);
        response = await request();
      }
      if (response.sessionId) sessionId = response.sessionId;
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`MCP ${name} failed: HTTP ${response.status}`);
      }
      return parseMcpToolResult(response.contentType, response.body);
    },
  };
}

export function readLiveRoutes(payload: unknown): LiveRouteLists {
  if (!isRecord(payload)) {
    return { appRouter: [], pagesRouter: [] };
  }
  return {
    appRouter: stringList(payload.appRouter),
    pagesRouter: stringList(payload.pagesRouter),
  };
}

export function isLiveRouteInventory(payload: unknown): boolean {
  return isRecord(payload) && ['appRouter', 'pagesRouter'].some((router) => {
    const entries = payload[router];
    return Array.isArray(entries) && entries.every((entry) => typeof entry === 'string');
  });
}

export function readLogFilePath(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const value = payload.logFilePath;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readLiveErrors(payload: unknown): { errors: LiveDevError[]; notice: string | null } {
  const errors: LiveDevError[] = [];
  let notice: string | null = null;
  if (!isRecord(payload)) return { errors, notice };

  if (typeof payload.error === 'string' && payload.error.trim()) {
    if (/no browser sessions connected/i.test(payload.error)) {
      notice = payload.error;
    } else {
      errors.push({ source: 'mcp', message: payload.error });
    }
  }

  if (Array.isArray(payload.configErrors)) {
    for (const item of payload.configErrors) {
      if (!isRecord(item) || typeof item.message !== 'string' || !item.message) continue;
      const error: LiveDevError = { source: 'config', message: item.message };
      if (typeof item.name === 'string' && item.name) error.name = item.name;
      errors.push(error);
    }
  }

  if (Array.isArray(payload.sessionErrors)) {
    for (const item of payload.sessionErrors) {
      if (!isRecord(item)) continue;
      const url = typeof item.url === 'string' && item.url ? item.url : undefined;
      if (typeof item.buildError === 'string' && item.buildError) {
        const error: LiveDevError = { source: 'session', message: item.buildError, name: 'Build error' };
        if (url) error.url = url;
        errors.push(error);
      }
      if (!Array.isArray(item.runtimeErrors)) continue;
      for (const runtime of item.runtimeErrors) {
        if (!isRecord(runtime) || typeof runtime.message !== 'string' || !runtime.message) continue;
        const error: LiveDevError = { source: 'session', message: runtime.message };
        if (url) error.url = url;
        if (typeof runtime.errorName === 'string' && runtime.errorName) error.name = runtime.errorName;
        errors.push(error);
      }
    }
  }

  return { errors, notice };
}

/**
 * Compilation issues from `get_compilation_issues`.
 * Returns null when the payload is not that tool's result, so a missing or failing tool is omitted.
 * Status and timing are never copied.
 */
export function readCompilationIssues(payload: unknown): CompilationIssue[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.issues)) return null;
  const issues: CompilationIssue[] = [];
  for (const item of payload.issues) {
    if (!isRecord(item)) continue;
    const severity = typeof item.severity === 'string' ? item.severity : '';
    const title = typeof item.title === 'string' ? item.title : '';
    const source = isRecord(item.source) ? item.source : undefined;
    const filePath =
      typeof item.filePath === 'string' && item.filePath
        ? item.filePath
        : source && typeof source.filePath === 'string'
          ? source.filePath
          : '';
    if (!severity && !title && !filePath) continue;
    const issue: CompilationIssue = { severity, filePath, title };
    if (typeof item.description === 'string' && item.description) issue.description = item.description;
    if (typeof item.detail === 'string' && item.detail) issue.detail = item.detail;
    const range = source && isRecord(source.range) ? source.range : undefined;
    const start = range && isRecord(range.start) ? range.start : undefined;
    if (start && typeof start.line === 'number') issue.line = start.line;
    if (start && typeof start.column === 'number') issue.column = start.column;
    issues.push(issue);
  }
  return issues;
}
