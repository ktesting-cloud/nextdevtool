import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { normalizeTargetUrl, resolveDevServerTarget } from '../dist/server/resolveTarget.js';
import { startVisualizerServer } from '../dist/server/index.js';
import { dashboardProtection, readBoundedText } from '../dist/server/security.js';
import { Hono } from 'hono';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function listen(port, handler) {
  const server = createServer(handler);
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

async function makeFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-'));
  await mkdir(path.join(root, 'app'));
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fixture-app', dependencies: { next: '16.0.1' } }),
  );
  await writeFile(path.join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }\n');
  return root;
}

function runCli(args) {
  const child = spawn(process.execPath, [path.join(repoRoot, 'dist', 'cli.js'), ...args], {
    cwd: repoRoot,
    env: process.env,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  return { child, output: () => ({ stdout, stderr }) };
}

test('normalizes a dev server URL to its origin', () => {
  assert.equal(normalizeTargetUrl('http://localhost:3000/'), 'http://localhost:3000');
  assert.equal(normalizeTargetUrl('localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeTargetUrl('https://example.com/app'), 'https://example.com');
  assert.throws(() => normalizeTargetUrl('ftp://example.com'), /http or https/);
  assert.throws(() => normalizeTargetUrl(''), /empty/);
});

test('an explicit target is kept when /_next/mcp is down', async () => {
  const hint = await resolveDevServerTarget('http://127.0.0.1:9');
  assert.ok(hint);
  assert.equal(hint.url, 'http://127.0.0.1:9');
  assert.equal(hint.source, 'flag');
  assert.equal(hint.mcpReachable, false);
});

test('the port probe prefers /_next/mcp and still reports a Next server without it', async () => {
  const mcp = await listen(0, (request, response) => {
    if (request.url === '/_next/mcp') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
      return;
    }
    response.writeHead(404);
    response.end('nope');
  });
  const legacy = await listen(0, (_request, response) => {
    response.writeHead(404, { 'x-powered-by': 'Next.js' });
    response.end('missing mcp');
  });
  const closed = await listen(0, (_request, response) => {
    response.writeHead(404);
    response.end('not next');
  });
  await new Promise((resolve, reject) => {
    closed.server.close((error) => (error ? reject(error) : resolve()));
  });

  try {
    const preferred = await resolveDevServerTarget(undefined, [legacy.port, mcp.port, closed.port]);
    assert.ok(preferred);
    assert.equal(preferred.url, `http://127.0.0.1:${mcp.port}`);
    assert.equal(preferred.source, 'probe');
    assert.equal(preferred.mcpReachable, true);

    const hinted = await resolveDevServerTarget(undefined, [closed.port, legacy.port]);
    assert.ok(hinted);
    assert.equal(hinted.url, `http://127.0.0.1:${legacy.port}`);
    assert.equal(hinted.mcpReachable, false);

    const missed = await resolveDevServerTarget(undefined, [closed.port]);
    assert.equal(missed, null);

    const flagged = await resolveDevServerTarget('http://127.0.0.1:9', [mcp.port]);
    assert.ok(flagged);
    assert.equal(flagged.url, 'http://127.0.0.1:9');
    assert.equal(flagged.source, 'flag');
  } finally {
    mcp.server.close();
    legacy.server.close();
  }
});

test('the dashboard serves the package UI, SSE updates, and the next free port', async () => {
  const fixture = await makeFixture();
  await writeFile(
    path.join(fixture, 'next.config.mjs'),
    'export default { reactStrictMode: true, basePath: "/docs" };\n',
  );
  // --evaluate-config loads the Next.js installed in the project.
  await mkdir(path.join(fixture, 'node_modules'));
  await symlink(path.join(repoRoot, 'node_modules', 'next'), path.join(fixture, 'node_modules', 'next'), 'junction');
  const blocker = await listen(0, (_request, response) => {
    response.writeHead(200);
    response.end('busy');
  });
  const server = await startVisualizerServer({
    projectRoot: fixture,
    port: blocker.port,
    host: '127.0.0.1',
    openBrowser: false,
    targetUrl: 'http://127.0.0.1:9',
    evaluateConfig: true,
  });

  try {
    assert.notEqual(server.port, blocker.port);
    assert.equal(server.target?.url, 'http://127.0.0.1:9');
    assert.equal(server.target?.source, 'flag');
    assert.equal(server.target?.mcpReachable, false);

    const base = `http://127.0.0.1:${server.port}`;
    const html = await fetch(`${base}/`);
    const htmlBody = await html.text();
    assert.equal(html.status, 200);
    assert.match(html.headers.get('content-type') ?? '', /text\/html/);
    assert.match(htmlBody, /src="\/assets\/bundle\.js"/);
    assert.match(html.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(html.headers.get('x-content-type-options'), 'nosniff');

    const deep = await fetch(`${base}/routes/overview`);
    const deepBody = await deep.text();
    assert.equal(deep.status, 200);
    assert.equal(deepBody, htmlBody);

    const bundle = await fetch(`${base}/assets/bundle.js`);
    const bundleText = await bundle.text();
    assert.equal(bundle.status, 200);
    assert.match(bundle.headers.get('content-type') ?? '', /javascript/);
    assert.ok(bundleText.length > 1000);

    const missingAsset = await fetch(`${base}/assets/missing.js`);
    assert.equal(missingAsset.status, 404);
    assert.match(missingAsset.headers.get('content-type') ?? '', /json/);
    assert.equal(await resolveDevServerTarget(undefined, [server.port]), null);

    const snapshotResponse = await fetch(`${base}/api/snapshot`);
    const snapshot = await snapshotResponse.json();
    assert.equal(snapshotResponse.status, 200);
    assert.equal(snapshotResponse.headers.get('cache-control'), 'no-store');
    assert.equal(snapshot.projectName, 'fixture-app');
    assert.equal(snapshot.projectRoot, fixture);
    assert.equal(snapshot.nextConfig?.reactStrictMode, true);
    assert.equal(snapshot.nextConfig?.basePath, '/docs');
    assert.equal(snapshot.nextConfig?.evaluation, 'loaded');

    const targetResponse = await fetch(`${base}/api/target`);
    assert.deepEqual(await targetResponse.json(), {
      url: 'http://127.0.0.1:9',
      source: 'flag',
      mcpReachable: false,
      reachable: false,
    });

    const events = await fetch(`${base}/api/events`);
    assert.equal(events.status, 200);
    assert.match(events.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.equal(events.headers.get('cache-control'), 'no-store');
    const reader = events.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let streamed = '';
    const started = Date.now();
    while (!streamed.includes('event: snapshot') && Date.now() - started < 5000) {
      const chunk = await reader.read();
      if (chunk.done) break;
      streamed += decoder.decode(chunk.value, { stream: true });
    }
    assert.match(streamed, /event: snapshot/);
    assert.match(streamed, /fixture-app/);
    await reader.cancel();
  } finally {
    await server.close();
    blocker.server.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('dashboard access is limited to its configured local or proxy origin', async () => {
  assert.throws(() => dashboardProtection('0.0.0.0', () => 4747), /authenticated HTTPS proxy/);
  const local = new Hono();
  local.use('*', dashboardProtection('127.0.0.1', () => 4747));
  local.get('/api/snapshot', (c) => c.json({ ok: true }));
  const localhost = 'http://localhost:4747';
  for (const origin of [localhost, 'https://unrelated.example']) {
    const response = await local.request(`${localhost}/api/snapshot`, { headers: { host: 'localhost:4747', origin } });
    assert.equal(response.status, origin === localhost ? 200 : 403);
  }
  const remote = new Hono();
  remote.use('*', dashboardProtection('0.0.0.0', () => 4747, 'https://dashboard.example'));
  remote.get('/api/snapshot', (c) => c.json({ ok: true }));
  assert.equal((await remote.request('https://dashboard.example/api/snapshot', {
    headers: { host: 'dashboard.example', origin: 'https://dashboard.example' },
  })).status, 200);
  assert.equal((await remote.request(`${localhost}/api/snapshot`, { headers: { host: 'localhost:4747' } })).status, 403);
});

test('bounded text reads retain UTF-8 and stop at the configured byte limit', async () => {
  const bytes = new TextEncoder().encode('éclair');
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 1));
      controller.enqueue(bytes.slice(1));
      controller.close();
    },
  });
  assert.deepEqual(await readBoundedText(stream, 4), { text: 'écl', truncated: true });
  assert.deepEqual(await readBoundedText(new Response('éclair').body, 7), { text: 'éclair', truncated: false });
});

test('the server boots when the dev server probe finds nothing required', async () => {
  const fixture = await makeFixture();
  const holder = await listen(0, (_request, response) => {
    response.end();
  });
  const port = holder.port;
  await new Promise((resolve, reject) => {
    holder.server.close((error) => (error ? reject(error) : resolve()));
  });
  const server = await startVisualizerServer({
    projectRoot: fixture,
    port,
    host: '127.0.0.1',
    openBrowser: false,
  });

  try {
    assert.ok(server.port >= 1);
    const status = await fetch(`http://127.0.0.1:${server.port}/api/target`);
    const body = await status.json();
    assert.equal(status.status, 200);
    assert.equal(body.mcpReachable === true || body.mcpReachable === false, true);
    if (body.source === 'none') {
      assert.equal(body.url, null);
      assert.equal(body.reachable, false);
      assert.equal(server.target, null);
    } else {
      assert.equal(body.source, 'probe');
      assert.equal(body.reachable, true);
      assert.match(body.url, /^http:\/\/127\.0\.0\.1:30(0\d|10)$/);
    }
  } finally {
    await server.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('cli help names nextdevtool and keeps version 2.0.0', async () => {
  const help = runCli(['--help']);
  const [helpCode] = await once(help.child, 'exit');
  const helpOutput = help.output();
  assert.equal(helpCode, 0);
  assert.match(helpOutput.stdout, /Usage: nextdevtool/);
  assert.match(helpOutput.stdout, /--target <url>/);
  assert.match(helpOutput.stdout, /4747/);
  assert.doesNotMatch(helpOutput.stdout, /nextjs-visualizer/);

  const version = runCli(['--version']);
  const [versionCode] = await once(version.child, 'exit');
  assert.equal(versionCode, 0);
  assert.equal(version.output().stdout.trim(), '2.0.0');
});

test('cli boots with --target when the dev server is absent', async () => {
  const fixture = await makeFixture();
  const blocker = await listen(0, (_request, response) => {
    response.writeHead(200);
    response.end('busy');
  });
  const cli = runCli([
    fixture,
    '--port',
    String(blocker.port),
    '--host',
    '127.0.0.1',
    '--target',
    'http://127.0.0.1:9',
  ]);

  try {
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`CLI did not boot\n${cli.output().stdout}\n${cli.output().stderr}`));
      }, 15000);
      cli.child.stdout.on('data', () => {
        if (cli.output().stdout.includes('Next dev server:')) {
          clearTimeout(timer);
          resolve();
        }
      });
      cli.child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited ${code}\n${cli.output().stdout}\n${cli.output().stderr}`));
      });
    });
    assert.equal(ready, undefined);

    const stdout = cli.output().stdout;
    assert.match(stdout, new RegExp(`Port ${blocker.port} is busy`));
    assert.match(stdout, /Next dev server: http:\/\/127\.0\.0\.1:9 is not answering/);
    const url = stdout.match(/running at (http:\/\/127\.0\.0\.1:\d+)/);
    assert.ok(url);
    const status = await fetch(`${url[1]}/api/target`);
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), {
      url: 'http://127.0.0.1:9',
      source: 'flag',
      mcpReachable: false,
      reachable: false,
    });
  } finally {
    cli.child.kill('SIGINT');
    await once(cli.child, 'exit');
    blocker.server.close();
    await rm(fixture, { recursive: true, force: true });
  }
});
