import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const MODERN = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };

async function start(t, files, ...args) {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-mcp-'));
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), content);
  }
  const child = spawn(process.execPath, [cli, 'mcp', root, ...args], { cwd: root });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const waiting = new Map();
  const received = [];
  createInterface({ input: child.stdout }).on('line', (line) => {
    // Any line that is not a protocol message breaks a client, so a parse error fails the test.
    const message = JSON.parse(line);
    received.push(message);
    waiting.get(message.id)?.(message);
  });
  const raw = (text) => child.stdin.write(`${text}\n`);
  let next = 0;
  const request = (method, params) => new Promise((resolve) => {
    next += 1;
    waiting.set(next, resolve);
    raw(JSON.stringify({ jsonrpc: '2.0', id: next, method, ...(params ? { params } : {}) }));
  });
  return { child, exited, raw, request, received };
}

const APP = {
  'package.json': JSON.stringify({ name: 'app', dependencies: { next: '16.0.1' } }),
  'app/page.tsx': 'export default function Home() { return <p>Welcome home</p>; }',
};

test('mcp serves clients that open with initialize, and exits when stdin closes', async (t) => {
  const { child, exited, raw, request } = await start(t, APP);
  const opened = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(opened.result.protocolVersion, '2025-06-18');
  assert.equal(opened.result.serverInfo.name, 'nextdevtool');
  raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.deepEqual((await request('ping')).result, {});
  const { tools } = (await request('tools/list')).result;
  assert.deepEqual(tools.map((tool) => tool.name), ['search_code', 'find_references', 'trace_api', 'route_context', 'change_impact', 'check_edit', 'read_symbol']);
  const found = await request('tools/call', { name: 'search_code', arguments: { query: 'welcome' } });
  assert.equal(found.result.isError, false);
  assert.match(found.result.content[0].text, /app\/page\.tsx:1 {2}text/);
  const wrong = await request('tools/call', { name: 'search_code', arguments: {} });
  assert.equal(wrong.result.isError, true);
  child.stdin.end();
  const [code] = await exited;
  assert.equal(code, 0);
});

test('mcp serves the 2026-07-28 revision without a handshake', async (t) => {
  const { raw, request, received } = await start(t, APP);
  const found = await request('tools/call', { name: 'search_code', arguments: { query: 'Home' }, _meta: MODERN });
  assert.equal(found.result.resultType, 'complete');
  assert.equal(found.result._meta['io.modelcontextprotocol/serverInfo'].name, 'nextdevtool');
  const discovered = await request('server/discover', { _meta: MODERN });
  assert.deepEqual(discovered.result.supportedVersions, ['2026-07-28']);
  const listed = await request('tools/list', { _meta: MODERN });
  assert.equal(listed.result.cacheScope, 'public');
  assert.ok(listed.result.ttlMs > 0);
  const future = await request('tools/list', { _meta: { ...MODERN, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
  assert.equal(future.error.code, -32022);
  assert.deepEqual(future.error.data, { supported: ['2026-07-28'], requested: '1900-01-01' });

  assert.equal((await request('nope')).error.code, -32601);
  assert.equal((await request('tools/call', { name: 'nope' })).error.code, -32602);
  raw('not json');
  await request('ping');
  assert.ok(received.some((message) => message.id === null && message.error.code === -32700));
});

test('mcp explains a folder that is not a Next.js project in the tool result', async (t) => {
  const { request } = await start(t, { 'package.json': JSON.stringify({ name: 'other', dependencies: { vite: '8' } }) });
  const { result } = await request('tools/call', { name: 'search_code', arguments: { query: 'x' } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /No Next\.js app found in .*It looks like a Vite project/s);
});

test('mcp takes --app in a workspace', async (t) => {
  const files = { 'package.json': JSON.stringify({ workspaces: ['apps/*'] }) };
  for (const name of ['web', 'admin']) {
    files[`apps/${name}/package.json`] = JSON.stringify({ name, dependencies: { next: '16' } });
    files[`apps/${name}/app/page.tsx`] = `export default function ${name}Home() { return <p>${name}</p>; }`;
  }
  const { request } = await start(t, files, '--app', 'web');
  const { result } = await request('tools/call', { name: 'search_code', arguments: { query: 'home', kind: 'definition' } });
  assert.match(result.content[0].text, /^1 match .*\n\napps\/web\/app\/page\.tsx:1/);
});

test('mcp at the root of a workspace lists the apps, and each call can pick one', async (t) => {
  const files = { 'package.json': JSON.stringify({ workspaces: ['apps/*'] }) };
  for (const name of ['web', 'admin']) {
    files[`apps/${name}/package.json`] = JSON.stringify({ name: `@shop/${name}`, dependencies: { next: '16' } });
    files[`apps/${name}/app/page.tsx`] = `export default function Home() { return <p>${name}</p>; }`;
  }
  const { request } = await start(t, files);
  const call = async (args) => (await request('tools/call', { name: 'search_code', arguments: { query: 'home', kind: 'definition', ...args } })).result;
  const without = await call({});
  assert.equal(without.isError, true);
  assert.match(without.content[0].text, /has 2 Next\.js apps\. Call the tool again with "app"[^]*apps\/admin \(@shop\/admin\)\n {2}apps\/web \(@shop\/web\)/);
  assert.match((await call({ app: 'apps/web' })).content[0].text, /\n\napps\/web\/app\/page\.tsx:1/);
  assert.match((await call({ app: '@shop/admin' })).content[0].text, /\n\napps\/admin\/app\/page\.tsx:1/);
  assert.match((await call({ app: 'nope' })).content[0].text, /No single Next\.js app matches "nope"[^]*apps\/web/);
});
