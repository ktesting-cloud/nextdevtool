import path from 'node:path';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import type { CompilationIssue, DevServerHint, LiveLogEvent, LiveMcpSnapshot, LiveRouteLists } from '../types.js';
import { createMcpClient, isLiveRouteInventory, readCompilationIssues, readLiveErrors, readLiveRoutes, readLogFilePath, type NextMcpClient } from './mcpClient.js';

const MAX_CATCHUP_BYTES = 32 * 1024;
const MAX_READ_BYTES = 64 * 1024;
const MAX_LINE_CHARS = 2_000;
const MAX_RECENT_LINES = 200;
const REDISCOVER_MS = 5_000;
const MIN_INTERVAL_MS = 50;

export interface LiveFeedOptions {
  initialTarget: DevServerHint | null;
  projectRoot: string;
  distDir: string;
  explicit: boolean;
  pollIntervalMs?: number;
  logIntervalMs?: number;
  rediscover?: (signal: AbortSignal) => Promise<DevServerHint | null>;
}

export interface LiveFeed {
  onMcp(listener: (snapshot: LiveMcpSnapshot) => void): () => void;
  onLog(listener: (event: LiveLogEvent) => void): () => void;
  stop(): Promise<void>;
}

function clampInterval(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(MIN_INTERVAL_MS, Math.floor(value));
}

class LogTail {
  private offset = 0;
  private partial = '';
  private primed = false;
  private skipTorn = false;
  private filePath: string | null = null;

  reset(filePath: string | null): void {
    this.filePath = filePath;
    this.offset = 0;
    this.partial = '';
    this.primed = false;
    this.skipTorn = false;
  }

  async read(): Promise<string[]> {
    if (!this.filePath) return [];
    try {
      return await this.readFile();
    } catch {
      return [];
    }
  }

  private async readFile(): Promise<string[]> {
    if (!this.filePath || await realpath(this.filePath) !== this.filePath) return [];
    const handle = await open(this.filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile()) return [];
      const size = info.size;

      if (!this.primed) {
        this.primed = true;
        if (size > MAX_CATCHUP_BYTES) {
          this.offset = size - MAX_CATCHUP_BYTES;
          this.skipTorn = true;
        }
      }
      if (size < this.offset) {
        this.offset = 0;
        this.partial = '';
        this.skipTorn = false;
      }
      if (size === this.offset) return [];

      const length = Math.min(size - this.offset, MAX_READ_BYTES);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, this.offset);
      this.offset += bytesRead;
      let text = buffer.subarray(0, bytesRead).toString('utf8');
      if (this.skipTorn) {
        this.skipTorn = false;
        const newline = text.indexOf('\n');
        if (newline === -1) return [];
        text = text.slice(newline + 1);
      }
      text = this.partial + text;
      const parts = text.split(/\r?\n/);
      this.partial = parts.pop() ?? '';
      if (this.partial.length > MAX_LINE_CHARS) {
        this.partial = this.partial.slice(-MAX_LINE_CHARS);
      }
      const lines: string[] = [];
      for (const part of parts) {
        if (!part) continue;
        lines.push(part.length > MAX_LINE_CHARS ? part.slice(0, MAX_LINE_CHARS) : part);
      }
      return lines;
    } finally {
      await handle.close();
    }
  }
}

export async function projectLogPath(projectRoot: string, distDir: string, candidate: string | null): Promise<string | null> {
  if (!candidate || !path.isAbsolute(candidate)) return null;
  const projectDirectory = path.resolve(projectRoot);
  const root = await realpath(projectDirectory).catch(() => null);
  if (!root) return null;

  const relative = path.relative(projectDirectory, path.resolve(projectDirectory, distDir));
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  const file = path.resolve(candidate);
  const log = path.join('logs', 'next-development.log');
  const relativeLog = [path.join(relative, log), path.join(relative, 'dev', log)].find(
    (location) => file === path.join(projectDirectory, location) || file === path.join(root, location),
  );
  if (!relativeLog) return null;

  const expected = path.join(root, relativeLog);
  return await realpath(file).catch(() => null) === expected ? expected : null;
}

type ToolResult = { ok: true; value: unknown } | { ok: false };

/**
 * Polls `/_next/mcp` and tails the log file from `get_logs`.
 * Failures stay inside the feed so a missing endpoint cannot stop the static scan.
 */
export function startLiveFeed(options: LiveFeedOptions): LiveFeed {
  const pollIntervalMs = clampInterval(options.pollIntervalMs, 2_000);
  const logIntervalMs = clampInterval(options.logIntervalMs, 500);
  const controller = new AbortController();
  const tail = new LogTail();
  const mcpListeners = new Set<(snapshot: LiveMcpSnapshot) => void>();
  const logListeners = new Set<(event: LiveLogEvent) => void>();

  let stopped = false;
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let lastToolPoll = 0;
  let nextDiscoverAt = Date.now() + REDISCOVER_MS;
  let activeUrl: string | null = options.explicit ? (options.initialTarget?.url ?? null) : options.initialTarget?.mcpReachable ? options.initialTarget.url : null;
  let clientUrl: string | null = null;
  let client: NextMcpClient | null = null;
  let snapshot: LiveMcpSnapshot | null = null;
  let snapshotKey = '';
  let routes: LiveRouteLists = { appRouter: [], pagesRouter: [] };
  let routesAvailable = false;
  let errors: LiveMcpSnapshot['errors'] = [];
  let notice: string | null = null;
  let logFilePath: string | null = null;
  let compilationIssues: CompilationIssue[] | undefined;
  let recentLines: string[] = [];

  function emitMcp(next: LiveMcpSnapshot): void {
    const key = JSON.stringify({
      targetUrl: next.targetUrl,
      routes: next.routes,
      routesAvailable: next.routesAvailable,
      errors: next.errors,
      notice: next.notice,
      logFilePath: next.logFilePath,
      compilationIssues: next.compilationIssues ?? null,
    });
    snapshot = next;
    if (key === snapshotKey) return;
    snapshotKey = key;
    for (const listener of mcpListeners) listener(next);
  }

  function emitLog(event: LiveLogEvent): void {
    for (const listener of logListeners) listener(event);
  }

  async function capture(run: () => Promise<unknown>): Promise<ToolResult> {
    try {
      return { ok: true, value: await run() };
    } catch {
      return { ok: false };
    }
  }

  async function resolveUrl(): Promise<string | null> {
    if (options.explicit) return options.initialTarget?.url ?? null;
    if (activeUrl) return activeUrl;
    if (!options.rediscover || Date.now() < nextDiscoverAt) return null;
    nextDiscoverAt = Date.now() + REDISCOVER_MS;
    try {
      const hint = await options.rediscover(controller.signal);
      if (hint?.mcpReachable) {
        activeUrl = hint.url;
        return activeUrl;
      }
    } catch {
      return null;
    }
    return null;
  }

  async function retargetLog(filePath: string | null): Promise<void> {
    logFilePath = filePath;
    recentLines = [];
    tail.reset(filePath);
    const lines = filePath ? await tail.read() : [];
    if (stopped) return;
    recentLines = lines.slice(-MAX_RECENT_LINES);
    emitLog({
      filePath: filePath ?? '',
      lines: [...recentLines],
      reset: true,
    });
  }

  async function pollTools(): Promise<void> {
    const url = await resolveUrl();
    if (!url || stopped) return;
    if (clientUrl !== url) {
      client = createMcpClient(new URL('/_next/mcp', `${url}/`).toString());
      clientUrl = url;
    }
    const current = client;
    if (!current) return;
    const signal = controller.signal;

    const routesPayload = await capture(() => current.callTool('get_routes', {}, signal));
    if (stopped) return;
    const errorsPayload = await capture(() => current.callTool('get_errors', {}, signal));
    if (stopped) return;
    const logsPayload = await capture(() => current.callTool('get_logs', {}, signal));
    if (stopped) return;
    const compilationPayload = await capture(() => current.callTool('get_compilation_issues', {}, signal));
    if (stopped) return;
    if (!routesPayload.ok && !errorsPayload.ok && !logsPayload.ok && !snapshot) return;

    routesAvailable = routesPayload.ok && isLiveRouteInventory(routesPayload.value);
    routes = routesAvailable && routesPayload.ok ? readLiveRoutes(routesPayload.value) : { appRouter: [], pagesRouter: [] };
    if (errorsPayload.ok) {
      const parsed = readLiveErrors(errorsPayload.value);
      errors = parsed.errors;
      notice = parsed.notice;
    }

    let nextLogPath = logFilePath;
    if (logsPayload.ok) {
      nextLogPath = await projectLogPath(options.projectRoot, options.distDir, readLogFilePath(logsPayload.value));
    }
    if (nextLogPath !== logFilePath) {
      await retargetLog(nextLogPath);
    }
    if (compilationPayload.ok) {
      const issues = readCompilationIssues(compilationPayload.value);
      if (issues) compilationIssues = issues;
    }

    emitMcp({
      updatedAt: new Date().toISOString(),
      targetUrl: url,
      routes,
      routesAvailable,
      errors,
      notice,
      logFilePath,
      ...(compilationIssues ? { compilationIssues } : {}),
    });
  }

  async function pollLogs(): Promise<void> {
    if (!logFilePath || stopped) return;
    const lines = await tail.read();
    if (!lines.length || stopped) return;
    recentLines = recentLines.concat(lines).slice(-MAX_RECENT_LINES);
    emitLog({ filePath: logFilePath, lines, reset: false });
  }

  async function tick(): Promise<void> {
    try {
      const now = Date.now();
      if (now - lastToolPoll >= pollIntervalMs) {
        lastToolPoll = now;
        await pollTools();
      }
      await pollLogs();
    } catch {
      // A broken dev server must not surface on the static-scan path.
    }
  }

  const loop = (): void => {
    if (stopped || running) return;
    const work = tick().finally(() => {
      if (running === work) running = null;
    });
    running = work;
  };

  loop();
  timer = setInterval(loop, logIntervalMs);

  return {
    onMcp(listener) {
      mcpListeners.add(listener);
      if (snapshot) listener(snapshot);
      return () => {
        mcpListeners.delete(listener);
      };
    },
    onLog(listener) {
      logListeners.add(listener);
      if (logFilePath && recentLines.length > 0) {
        listener({ filePath: logFilePath, lines: [...recentLines], reset: true });
      }
      return () => {
        logListeners.delete(listener);
      };
    },
    async stop() {
      stopped = true;
      controller.abort();
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      await running;
    },
  };
}
