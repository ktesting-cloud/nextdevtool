import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

/** MCP revision that carries its version on each request. */
const MODERN_VERSIONS = ['2026-07-28'];
/** Revisions that open with an `initialize` request, newest first. */
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion';
const LIST_TTL_MS = 3_600_000;

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerOptions {
  name: string;
  version: string;
  instructions: string;
  tools: readonly McpTool[];
  /** Returns the text for the agent. A thrown error is reported as a failed tool call. */
  callTool: (name: string, args: Record<string, unknown>) => Promise<string>;
  input: Readable;
  output: Writable;
}

type JsonObject = Record<string, unknown>;

class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
  }
}

const isObject = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Serve tools over stdio, one JSON-RPC message per line. Speaks both the
 * current MCP revision and the earlier ones that start with `initialize`.
 * Resolves when the client closes stdin and the calls in progress are answered.
 */
export async function serveMcp(options: McpServerOptions): Promise<void> {
  const { input, output, tools } = options;
  const serverInfo = { name: options.name, version: options.version };
  const capabilities = { tools: {} };
  const running = new Map<string | number, Promise<void>>();
  const cancelled = new Set<string | number>();
  const send = (message: JsonObject) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

  const handle = async (method: string, params: JsonObject): Promise<JsonObject> => {
    switch (method) {
      case 'initialize': {
        const asked = params.protocolVersion;
        return {
          protocolVersion: typeof asked === 'string' && LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0]!,
          capabilities,
          serverInfo,
          instructions: options.instructions,
        };
      }
      case 'ping':
        return {};
      case 'server/discover':
        return { supportedVersions: MODERN_VERSIONS, capabilities, instructions: options.instructions, ttlMs: LIST_TTL_MS, cacheScope: 'public' };
      case 'tools/list':
        return {
          tools: tools.map((tool) => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } })),
          ttlMs: LIST_TTL_MS,
          cacheScope: 'public',
        };
      case 'tools/call': {
        const { name } = params;
        const tool = tools.find((item) => item.name === name);
        if (!tool) throw new RpcError(-32602, `Unknown tool: ${String(name)}`);
        const args = params.arguments ?? {};
        if (!isObject(args)) throw new RpcError(-32602, 'Tool arguments must be an object.');
        try {
          return { content: [{ type: 'text', text: await options.callTool(tool.name, args) }], isError: false };
        } catch (error) {
          return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
        }
      }
      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  };

  const respond = async (id: string | number, method: string, params: JsonObject) => {
    try {
      const meta = isObject(params._meta) ? params._meta : {};
      const version = meta[VERSION_KEY];
      if (version !== undefined && !MODERN_VERSIONS.includes(String(version))) {
        throw new RpcError(-32022, 'Unsupported protocol version', { supported: MODERN_VERSIONS, requested: version });
      }
      const result = await handle(method, params);
      if (cancelled.has(id)) return;
      const modern = version !== undefined || method === 'server/discover';
      send({
        id,
        result: modern ? { resultType: 'complete', ...result, _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo } } : result,
      });
    } catch (error) {
      if (cancelled.has(id)) return;
      const known = error instanceof RpcError;
      send({
        id,
        error: {
          code: known ? error.code : -32603,
          message: error instanceof Error ? error.message : String(error),
          ...(known && error.data !== undefined ? { data: error.data } : {}),
        },
      });
    } finally {
      running.delete(id);
      cancelled.delete(id);
    }
  };

  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    if (!isObject(message) || typeof message.method !== 'string') {
      // A response has no method, and this server sends no requests that could have one.
      if (!isObject(message) || !('result' in message || 'error' in message)) {
        send({ id: null, error: { code: -32600, message: 'Invalid request' } });
      }
      continue;
    }
    const params = isObject(message.params) ? message.params : {};
    const { id } = message;
    if (typeof id !== 'string' && typeof id !== 'number') {
      const target = params.requestId;
      if (message.method === 'notifications/cancelled' && (typeof target === 'string' || typeof target === 'number') && running.has(target)) cancelled.add(target);
      continue;
    }
    running.set(id, respond(id, message.method, params));
  }
  await Promise.all(running.values());
}
