import path from 'node:path';
import { readFile } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { compress } from 'hono/compress';
import { streamSSE } from 'hono/streaming';
import open from 'open';
import type { DevServerHint, DevServerStatus, ProjectSnapshot, VisualizerOptions, VisualizerServer } from '../types.js';
import { redactSnapshotEnv } from '../ui/env.js';
import { SnapshotWatcher } from '../watcher/snapshotWatcher.js';
import { startLiveFeed, type LiveFeed } from './liveFeed.js';
import { listenOnFreePort } from './listen.js';
import { assertAllowedTarget, DEFAULT_PROBE_PORTS, resolveDevServerTarget, runningDevPort } from './resolveTarget.js';
import { readTryPayload } from './tryProxy.js';
import { joinSections, patchBetween, sectionsOf, type SnapshotSections } from './snapshotSections.js';
import { dashboardProtection, readBoundedText } from './security.js';

const MAX_TRY_RESPONSE = 100_000;
const MAX_TRY_HEADERS = 100;
const MAX_TRY_HEADER_LENGTH = 4_000;
const MAX_TRY_REQUEST = 256 * 1024;

function emptyTargetStatus(): DevServerStatus {
  return { url: null, source: 'none', mcpReachable: false, reachable: false };
}

function toTargetStatus(hint: DevServerHint | null): DevServerStatus {
  if (!hint) return emptyTargetStatus();
  return {
    url: hint.url,
    source: hint.source,
    mcpReachable: hint.mcpReachable,
    reachable: hint.reachable,
  };
}

/** Header lines in the order fetch reports them. Each Set-Cookie stays on its own line. */
function responseHeaders(headers: Headers): [string, string][] {
  return [...headers].slice(0, MAX_TRY_HEADERS).map(([name, value]) => [name, value.slice(0, MAX_TRY_HEADER_LENGTH)]);
}

function onceAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

export async function startVisualizerServer(options: VisualizerOptions): Promise<VisualizerServer> {
  const { projectRoot, port, host = '127.0.0.1', openBrowser } = options;
  if (options.targetUrl !== undefined) assertAllowedTarget(options.targetUrl, options.allowRemoteTarget);
  const watcher = new SnapshotWatcher(projectRoot, options.workspace, options.evaluateConfig === true);
  const app = new Hono();
  let dashboardPort = port;
  app.use('*', dashboardProtection(host, () => dashboardPort, options.authenticatedProxyOrigin));
  const staticDir = path.join(import.meta.dirname, '../public');
  const probe = async (signal?: AbortSignal) => {
    const own = await runningDevPort(projectRoot, watcher.getSnapshot()?.nextConfig?.distDir);
    const ports = own === null ? DEFAULT_PROBE_PORTS : [own, ...DEFAULT_PROBE_PORTS.filter((entry) => entry !== own)];
    return resolveDevServerTarget(undefined, ports, signal);
  };
  let target: DevServerHint | null = null;
  let live: LiveFeed | null = null;

  let indexHtml: string | null = null;
  try {
    indexHtml = await readFile(path.join(staticDir, 'index.html'), 'utf8');
  } catch {
    indexHtml = null;
  }

  app.use('/api/snapshot', compress());
  app.use('/assets/*', compress());

  app.get('/api/snapshot', (c) => {
    const snapshot = watcher.getSnapshot();
    if (!snapshot) {
      return c.json({ error: 'Snapshot not ready' }, 503);
    }
    return c.json(redactSnapshotEnv(snapshot));
  });

  const currentTarget = async (): Promise<DevServerStatus> => {
    if (options.targetUrl !== undefined) {
      target = await resolveDevServerTarget(options.targetUrl);
    } else if (!target?.reachable) {
      target = await probe();
    }
    return toTargetStatus(target);
  };

  app.get('/api/target', async (c) => {
    return c.json(await currentTarget());
  });

  app.post('/api/try', async (c) => {
    if (c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return c.json({ error: 'expected-json' }, 415);
    }
    const advertisedSize = Number(c.req.header('content-length'));
    if (advertisedSize > MAX_TRY_REQUEST) return c.json({ error: 'request-too-large' }, 413);
    let parsed: unknown;
    try {
      const { text, truncated } = await readBoundedText(c.req.raw.body, MAX_TRY_REQUEST);
      if (truncated) return c.json({ error: 'request-too-large' }, 413);
      parsed = JSON.parse(text);
    } catch {
      return c.json({ error: 'invalid-request' }, 400);
    }
    const payload = readTryPayload(parsed);
    if (!payload) return c.json({ error: 'invalid-request' }, 400);

    const destination = await currentTarget();
    if (!destination.reachable || !destination.url) {
      return c.json({ error: 'no-dev-server' });
    }
    let url: URL;
    try {
      url = new URL(payload.path, `${destination.url}/`);
    } catch {
      return c.json({ error: 'invalid-request' }, 400);
    }
    if (url.origin !== new URL(destination.url).origin) {
      return c.json({ error: 'invalid-request' }, 400);
    }

    try {
      const started = performance.now();
      const response = await fetch(url, {
        method: payload.method,
        headers: payload.headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        ...(payload.body !== undefined ? { body: payload.body } : {}),
      });
      const { text, truncated } = await readBoundedText(response.body, MAX_TRY_RESPONSE);
      return c.json({
        url: `${url.origin}${url.pathname}${url.search}`,
        status: response.status,
        statusText: response.statusText,
        durationMs: Math.round(performance.now() - started),
        headers: responseHeaders(response.headers),
        body: text,
        ...(truncated ? { truncated: true } : {}),
      });
    } catch {
      return c.json({ error: 'no-dev-server' });
    }
  });

  // Server pushes snapshot updates. User actions stay ordinary HTTP requests.
  app.get('/api/events', (c) => {
    return streamSSE(c, async (stream) => {
      let chain: Promise<void> = Promise.resolve();
      const sendRaw = (event: string, data: string) => {
        chain = chain
          .then(async () => {
            if (stream.aborted || c.req.raw.signal.aborted) {
              return;
            }
            await stream.writeSSE({ event, data });
          })
          .catch(() => {
            // The browser closed the event stream.
          });
      };
      const send = (event: string, data: unknown) => sendRaw(event, JSON.stringify(data));

      // `have` is the snapshot the page fetched already. Later events carry only
      // the sections that changed, because a full snapshot can be several megabytes.
      const have = c.req.query('have');
      let sent: SnapshotSections | null = null;
      const stopSnapshot = watcher.onSnapshot((snapshot: ProjectSnapshot) => {
        const sections = sectionsOf(snapshot);
        if (sent) sendRaw('snapshot-patch', patchBetween(sent, sections));
        else if (snapshot.generatedAt !== have) sendRaw('snapshot', joinSections(sections));
        sent = sections;
      });
      const stopError = watcher.onError((error: Error) => {
        send('server-error', { message: error.message });
      });
      const stopMcp = live?.onMcp((mcp) => {
        send('mcp', mcp);
      });
      const stopLog = live?.onLog((entry) => {
        send('log', entry);
      });

      try {
        await onceAbort(c.req.raw.signal);
      } finally {
        stopSnapshot();
        stopError();
        stopMcp?.();
        stopLog?.();
      }
    });
  });

  app.use('*', serveStatic({ root: staticDir }));

  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/assets/') || c.req.path.startsWith('/_next/')) {
      return c.json({ error: 'Not found' }, 404);
    }
    if (!indexHtml) {
      return c.text('Client bundle is missing. Build nextdevtool before starting it.', 500);
    }
    return c.html(indexHtml);
  });

  try {
    const [resolved] = await Promise.all([options.targetUrl === undefined ? probe() : resolveDevServerTarget(options.targetUrl), watcher.start()]);
    target = resolved;
  } catch (error) {
    await watcher.dispose();
    throw error;
  }

  live = startLiveFeed({
    initialTarget: target,
    projectRoot,
    distDir: watcher.getSnapshot()?.nextConfig?.distDir ?? '.next',
    explicit: options.targetUrl !== undefined,
    rediscover: probe,
    ...(options.mcpPollIntervalMs !== undefined ? { pollIntervalMs: options.mcpPollIntervalMs } : {}),
    ...(options.logPollIntervalMs !== undefined ? { logIntervalMs: options.logPollIntervalMs } : {}),
  });

  let listening: Awaited<ReturnType<typeof listenOnFreePort>>;
  try {
    listening = await listenOnFreePort(app, host, port);
    dashboardPort = listening.port;
  } catch (error) {
    await live.stop();
    live = null;
    await watcher.dispose();
    throw error;
  }

  const sockets = new Set<Socket>();
  listening.server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
    socket.on('error', () => {
      // Dropped SSE clients surface as socket errors while the server shuts down.
    });
  });
  listening.server.on('error', (error) => {
    console.error('nextdevtool server error', error);
  });

  const address = options.authenticatedProxyOrigin ?? `http://${host.includes(':') ? `[${host}]` : host}:${listening.port}`;
  if (openBrowser) {
    void open(address).catch((error: unknown) => {
      console.error('Failed to open browser', error);
    });
  }

  return {
    httpServer: listening.server,
    port: listening.port,
    target,
    async close() {
      await live?.stop();
      live = null;
      await watcher.dispose();
      await new Promise<void>((resolve, reject) => {
        listening.server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
        for (const socket of sockets) {
          socket.destroy();
        }
      });
    },
  };
}
