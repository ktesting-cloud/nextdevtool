import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile, appendFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMcpClient, parseMcpToolResult, readCompilationIssues, readLiveErrors, readLiveRoutes, readLogFilePath } from '../dist/server/mcpClient.js';
import { startVisualizerServer } from '../dist/server/index.js';
import { projectLogPath } from '../dist/server/liveFeed.js';
import { compareLiveRoutes } from '../dist/ui/liveRoutes.js';

test('live route comparison matches dynamic conventions and keeps router and source distinctions', () => {
  const report = compareLiveRoutes({
    routes: [
      { kind: 'page', segmentType: 'app', path: '/book/:slug', file: 'app/book/[slug]/page.tsx' },
      { kind: 'page', segmentType: 'app', path: '/guide/*path?', file: 'app/guide/[[...path]]/page.tsx' },
      { kind: 'layout', segmentType: 'app', path: '/layout-only', file: 'app/layout-only/layout.tsx' },
      { kind: 'page', segmentType: 'pages', path: '/book/:slug', file: 'pages/book/[slug].tsx' },
    ],
    apiEndpoints: [
      { source: 'pages-api', path: '/api/item', file: 'pages/api/item.ts', methods: ['GET'] },
      { source: 'pages-api', path: '/api/item', file: 'pages/api/item.ts', methods: ['POST'] },
    ],
  }, { appRouter: ['/book/[slug]/', '/guide/[[...path]]', '/generated'], pagesRouter: ['/api/item'] });
  assert.deepEqual(report.map(({ router, path, status }) => [router, path, status]), [
    ['pages', '/api/item', 'confirmed'], ['app', '/book/:slug', 'confirmed'],
    ['pages', '/book/:slug', 'source-only'], ['app', '/generated', 'live-only'],
    ['app', '/guide/*path?', 'confirmed'],
  ]);
  assert.deepEqual(report[0].files, ['pages/api/item.ts']);
});

function listen(port, handler) {
  const server = createServer((request, response) => {
    void Promise.resolve(handler(request, response)).catch((error) => {
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'text/plain' });
      }
      response.end(error instanceof Error ? error.message : String(error));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      resolve({
        server,
        port: typeof address === 'object' && address ? address.port : port,
      });
    });
  });
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function toolResult(id, payload) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    },
  };
}

async function makeFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-live-'));
  await mkdir(path.join(root, 'app'));
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'live-fixture', dependencies: { next: '16.0.1' } }),
  );
  await writeFile(path.join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }\n');
  return root;
}

async function freePort() {
  const holder = await listen(0, (_request, response) => {
    response.end();
  });
  await new Promise((resolve, reject) => {
    holder.server.close((error) => (error ? reject(error) : resolve()));
  });
  return holder.port;
}

function openEvents(port) {
  return fetch(`http://127.0.0.1:${port}/api/events`).then(async (response) => {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('missing event stream');
    const decoder = new TextDecoder();
    let streamed = '';
    let closed = false;
    const waiters = new Set();
    const pump = (async () => {
      try {
        while (!closed) {
          const chunk = await reader.read();
          if (chunk.done) break;
          streamed += decoder.decode(chunk.value, { stream: true });
          for (const waiter of waiters) waiter();
        }
      } finally {
        closed = true;
        for (const waiter of waiters) waiter();
      }
    })();
    return {
      text: () => streamed,
      until(predicate, timeoutMs = 5000) {
        const deadline = Date.now() + timeoutMs;
        return new Promise((done, fail) => {
          let timer;
          const finish = (error) => {
            clearTimeout(timer);
            waiters.delete(check);
            if (error) fail(error);
            else done(streamed);
          };
          const check = () => {
            if (predicate(streamed)) {
              finish();
              return;
            }
            if (closed || Date.now() >= deadline) {
              finish(new Error(`event stream timed out\n${streamed}`));
            }
          };
          waiters.add(check);
          timer = setTimeout(check, timeoutMs);
          check();
        });
      },
      async cancel() {
        closed = true;
        await reader.cancel().catch(() => undefined);
        await pump.catch(() => undefined);
      },
    };
  });
}

const sampleErrors = {
  error: 'No browser sessions connected. Open the app in a browser to include errors from its dev overlay.',
  configErrors: [{ name: 'Error', message: 'Invalid next config', stack: null }],
  sessionErrors: [
    {
      url: '/blog',
      buildError: null,
      runtimeErrors: [{ type: 'recoverable', errorName: 'Error', message: 'Hydration failed', stack: [] }],
    },
  ],
};

test('reads compilation issues and drops status and timing', () => {
  assert.equal(readCompilationIssues({ error: 'Turbopack project is not available' }), null);
  assert.equal(readCompilationIssues({ issues: 'nope' }), null);
  const issues = readCompilationIssues({
    issues: [
      {
        severity: 'error',
        filePath: 'app/page.tsx',
        title: 'Module not found',
        description: 'Cannot find module',
        detail: '',
        status: 500,
        timing: 12,
        source: { filePath: 'app/page.tsx', range: { start: { line: 4, column: 2 }, end: { line: 4, column: 8 } } },
      },
      { severity: '', title: '', filePath: '' },
    ],
  });
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0], {
    severity: 'error',
    filePath: 'app/page.tsx',
    title: 'Module not found',
    description: 'Cannot find module',
    line: 4,
    column: 2,
  });
  assert.equal(Object.hasOwn(issues[0], 'status'), false);
  assert.equal(Object.hasOwn(issues[0], 'timing'), false);
  assert.equal(Object.hasOwn(issues[0], 'detail'), false);
});

test('parses SSE and JSON tool results from /_next/mcp', () => {
  const sse = [
    'event: message',
    `data: ${JSON.stringify(toolResult('logs-1', { logFilePath: '/tmp/next-development.log' }))}`,
    '',
  ].join('\n');
  assert.deepEqual(parseMcpToolResult('text/event-stream', sse), {
    logFilePath: '/tmp/next-development.log',
  });

  const json = JSON.stringify(toolResult(2, { appRouter: ['/', '/blog/[slug]'], pagesRouter: ['/about'] }));
  assert.deepEqual(parseMcpToolResult('application/json', json), {
    appRouter: ['/', '/blog/[slug]'],
    pagesRouter: ['/about'],
  });

  assert.throws(
    () =>
      parseMcpToolResult(
        'application/json',
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          result: { isError: true, content: [{ type: 'text', text: 'Turbopack project is not available' }] },
        }),
      ),
    /Turbopack project is not available/,
  );
});

test('flattens Next.js route, error, and log payloads', () => {
  assert.deepEqual(readLiveRoutes({ appRouter: ['/'], pagesRouter: undefined }), {
    appRouter: ['/'],
    pagesRouter: [],
  });
  assert.equal(readLogFilePath({ logFilePath: '/var/log/next-development.log' }), '/var/log/next-development.log');
  assert.equal(readLogFilePath({ error: 'Log file not found' }), null);

  const flat = readLiveErrors(sampleErrors);
  assert.equal(flat.notice?.includes('No browser sessions connected'), true);
  assert.deepEqual(
    flat.errors.map((error) => error.message),
    ['Invalid next config', 'Hydration failed'],
  );
  assert.equal(flat.errors[1].url, '/blog');
  assert.equal(flat.errors[1].source, 'session');
});

test('the mcp client initializes when the dev server requires a session', async () => {
  let initialized = false;
  const endpoint = await listen(0, async (request, response) => {
    const body = JSON.parse(await readBody(request));
    if (body.method === 'initialize') {
      initialized = true;
      response.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'sess-1',
      });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'notifications/initialized') {
      assert.equal(request.headers['mcp-session-id'], 'sess-1');
      response.writeHead(202);
      response.end();
      return;
    }
    if (!initialized || request.headers['mcp-session-id'] !== 'sess-1') {
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { message: 'Server not initialized' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(`event: message\ndata: ${JSON.stringify(toolResult(body.id, { appRouter: ['/'], pagesRouter: [] }))}\n\n`);
  });

  try {
    const client = createMcpClient(`http://127.0.0.1:${endpoint.port}/_next/mcp`);
    const routes = await client.callTool('get_routes', {}, AbortSignal.timeout(2000));
    assert.deepEqual(routes, { appRouter: ['/'], pagesRouter: [] });
    assert.equal(initialized, true);
  } finally {
    endpoint.server.close();
  }
});

test('live routes, errors, and log lines arrive on the event stream', async () => {
  const fixture = await makeFixture();
  await writeFile(path.join(fixture, 'next.config.mjs'), 'export default { distDir: "build" };\n');
  const logPath = path.join(fixture, 'build', 'dev', 'logs', 'next-development.log');
  await mkdir(path.dirname(logPath), { recursive: true });
  await writeFile(logPath, 'alpha-line\n');
  const routes = { appRouter: ['/', '/blog/[slug]'], pagesRouter: ['/about'] };

  const mcp = await listen(0, async (request, response) => {
    if (request.method === 'GET' && request.url === '/_next/mcp') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    if (request.method !== 'POST' || request.url !== '/_next/mcp') {
      response.writeHead(404);
      response.end('missing');
      return;
    }
    const body = JSON.parse(await readBody(request));
    const name = body.params?.name;
    let payload = { error: 'unknown tool' };
    if (name === 'get_routes') payload = routes;
    if (name === 'get_errors') payload = sampleErrors;
    if (name === 'get_logs') payload = { logFilePath: logPath };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(`event: message\ndata: ${JSON.stringify(toolResult(body.id, payload))}\n\n`);
  });

  const server = await startVisualizerServer({
    projectRoot: fixture,
    port: await freePort(),
    host: '127.0.0.1',
    openBrowser: false,
    targetUrl: `http://127.0.0.1:${mcp.port}`,
    mcpPollIntervalMs: 50,
    logPollIntervalMs: 50,
  });
  const events = await openEvents(server.port);

  try {
    assert.equal(server.target?.source, 'flag');
    assert.equal(server.target?.mcpReachable, true);

    const snapshotResponse = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
    const snapshot = await snapshotResponse.json();
    assert.equal(snapshotResponse.status, 200);
    assert.equal(snapshot.projectName, 'live-fixture');
    assert.equal(snapshot.nextConfig.evaluation, 'source-only');
    assert.equal(snapshot.nextConfig.distDir, 'build');
    assert.equal(snapshot.routes.some((route) => route.path === '/'), true);

    const first = await events.until(
      (text) => text.includes('event: mcp') && text.includes('/blog/[slug]') && text.includes('Hydration failed') && text.includes('alpha-line'),
    );
    assert.match(first, /event: snapshot/);
    assert.match(first, /live-fixture/);
    assert.match(first, /Invalid next config/);

    await appendFile(logPath, 'beta-line\n');
    const next = await events.until((text) => text.includes('beta-line'));
    assert.match(next, /beta-line/);
  } finally {
    await events.cancel();
    await server.close();
    mcp.server.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('only the project’s Next.js development log is eligible for tailing', async (t) => {
  const fixture = await makeFixture();
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const log = path.join(fixture, 'build', 'dev', 'logs', 'next-development.log');
  const unrelated = path.join(fixture, 'project-notes.txt');
  await mkdir(path.dirname(log), { recursive: true });
  await writeFile(log, 'fixture log\n');
  await writeFile(unrelated, 'fixture notes\n');
  assert.equal(await projectLogPath(fixture, 'build', log), await realpath(log));
  assert.equal(await projectLogPath(fixture, '.next', log), null);
  assert.equal(await projectLogPath(fixture, 'build', unrelated), null);
});

test('a relative log path is not tailed and a broken mcp server still serves the static scan', async () => {
  const fixture = await makeFixture();
  const relative = await listen(0, async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    const body = JSON.parse(await readBody(request));
    const name = body.params?.name;
    let payload = { appRouter: ['/from-mcp'], pagesRouter: [] };
    if (name === 'get_logs') payload = { logFilePath: 'next-development.log' };
    if (name === 'get_errors') payload = { configErrors: [], sessionErrors: [] };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(toolResult(body.id, payload)));
  });
  const broken = await listen(0, (request, response) => {
    request.resume();
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(500, { 'content-type': 'text/plain' });
    response.end('mcp failed');
  });

  const relativeServer = await startVisualizerServer({
    projectRoot: fixture,
    port: await freePort(),
    host: '127.0.0.1',
    openBrowser: false,
    targetUrl: `http://127.0.0.1:${relative.port}`,
    mcpPollIntervalMs: 50,
    logPollIntervalMs: 50,
  });
  const brokenServer = await startVisualizerServer({
    projectRoot: fixture,
    port: await freePort(),
    host: '127.0.0.1',
    openBrowser: false,
    targetUrl: `http://127.0.0.1:${broken.port}`,
    mcpPollIntervalMs: 50,
    logPollIntervalMs: 50,
  });
  const relativeEvents = await openEvents(relativeServer.port);
  const brokenEvents = await openEvents(brokenServer.port);

  try {
    const relativeStream = await relativeEvents.until(
      (text) => text.includes('event: mcp') && text.includes('/from-mcp') && text.includes('"logFilePath":null'),
    );
    assert.match(relativeStream, /"logFilePath":null/);
    assert.doesNotMatch(relativeStream, /event: log/);

    const brokenStream = await brokenEvents.until((text) => text.includes('event: snapshot'));
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.match(brokenEvents.text(), /live-fixture/);
    assert.doesNotMatch(brokenStream, /event: mcp/);
    assert.equal(brokenEvents.text().includes('event: mcp'), false);

    const snapshotResponse = await fetch(`http://127.0.0.1:${brokenServer.port}/api/snapshot`);
    assert.equal(snapshotResponse.status, 200);
    assert.equal((await snapshotResponse.json()).projectName, 'live-fixture');
  } finally {
    await relativeEvents.cancel();
    await brokenEvents.cancel();
    await relativeServer.close();
    await brokenServer.close();
    relative.server.close();
    broken.server.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('compilation issues arrive from get_compilation_issues and a failing tool still serves the scan', async () => {
  const fixture = await makeFixture();
  const issues = {
    issues: [
      {
        severity: 'error',
        filePath: 'app/missing/page.tsx',
        title: 'Module not found',
        description: 'Cannot find module',
        status: 500,
        timing: 9,
        source: { range: { start: { line: 3, column: 1 } } },
      },
    ],
  };
  const mcp = await listen(0, async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    const body = JSON.parse(await readBody(request));
    const name = body.params?.name;
    let payload = { appRouter: ['/'], pagesRouter: [] };
    if (name === 'get_errors') payload = { configErrors: [], sessionErrors: [] };
    if (name === 'get_logs') payload = { logFilePath: null };
    if (name === 'get_compilation_issues') payload = issues;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(toolResult(body.id, payload)));
  });
  const failing = await listen(0, async (request, response) => {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    const body = JSON.parse(await readBody(request));
    const name = body.params?.name;
    if (name === 'get_compilation_issues') {
      response.writeHead(500, { 'content-type': 'text/plain' });
      response.end('turbopack unavailable');
      return;
    }
    const payload = name === 'get_routes' ? { appRouter: ['/still-live'], pagesRouter: [] } : { configErrors: [], sessionErrors: [] };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(toolResult(body.id, payload)));
  });

  const server = await startVisualizerServer({
    projectRoot: fixture,
    port: await freePort(),
    host: '127.0.0.1',
    openBrowser: false,
    targetUrl: `http://127.0.0.1:${mcp.port}`,
    mcpPollIntervalMs: 50,
    logPollIntervalMs: 50,
  });
  const failingServer = await startVisualizerServer({
    projectRoot: fixture,
    port: await freePort(),
    host: '127.0.0.1',
    openBrowser: false,
    targetUrl: `http://127.0.0.1:${failing.port}`,
    mcpPollIntervalMs: 50,
    logPollIntervalMs: 50,
  });
  const events = await openEvents(server.port);
  const failingEvents = await openEvents(failingServer.port);

  try {
    const stream = await events.until((text) => text.includes('event: mcp') && text.includes('Module not found'));
    const dataLine = stream.split('\n').find((line) => line.startsWith('data: ') && line.includes('Module not found'));
    const payload = JSON.parse(dataLine.slice('data: '.length));
    assert.equal(payload.compilationIssues.length, 1);
    assert.equal(payload.compilationIssues[0].filePath, 'app/missing/page.tsx');
    assert.equal(payload.compilationIssues[0].line, 3);
    assert.equal(Object.hasOwn(payload.compilationIssues[0], 'status'), false);
    assert.equal(Object.hasOwn(payload.compilationIssues[0], 'timing'), false);

    const failingStream = await failingEvents.until((text) => text.includes('event: mcp') && text.includes('/still-live'));
    assert.doesNotMatch(failingStream, /compilationIssues/);
    const snapshotResponse = await fetch(`http://127.0.0.1:${failingServer.port}/api/snapshot`);
    assert.equal(snapshotResponse.status, 200);
    assert.equal((await snapshotResponse.json()).projectName, 'live-fixture');
  } finally {
    await events.cancel();
    await failingEvents.cancel();
    await server.close();
    await failingServer.close();
    mcp.server.close();
    failing.server.close();
    await rm(fixture, { recursive: true, force: true });
  }
});
