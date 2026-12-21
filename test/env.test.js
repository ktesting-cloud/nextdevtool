import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { startVisualizerServer } from '../dist/server/index.js';
import { envFileSide, publishEnvVariables } from '../dist/ui/env.js';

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

function lineOf(source, needle) {
  const index = source.split('\n').findIndex((line) => line.includes(needle));
  assert.ok(index >= 0, needle);
  return index + 1;
}

function findRow(variables, name, file) {
  return variables.find((row) => row.name === name && row.file === file);
}

async function makeProject() {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-env-'));
  await mkdir(path.join(root, 'app'), { recursive: true });
  await mkdir(path.join(root, 'pages', 'api'), { recursive: true });
  await mkdir(path.join(root, 'lib'), { recursive: true });
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fixture-env', dependencies: { next: '16.0.1' } }),
  );
  await writeFile(
    path.join(root, '.env'),
    'DATABASE_URL=postgres://user:env-secret-9f3c2a@localhost/db\nNEXT_PUBLIC_SHOP=shop-value-should-not-leak\n',
  );

  const serverPage = ['export default function Page() {', '  return process.env.DATABASE_URL;', '}', ''].join('\n');
  const clientBadge = ["'use client';", 'export function Badge() {', '  return process.env.NEXT_PUBLIC_SHOP;', '}', ''].join('\n');
  const widget = ['export function Widget() {', '  return process.env.WIDGET_TOKEN;', '}', ''].join('\n');
  const pagesIndex = ['export default function Page() {', '  return process.env.PAGE_FLAG;', '}', ''].join('\n');
  const pagesApi = ['export default function handler() {', '  return process.env.API_TOKEN;', '}', ''].join('\n');
  const documentFile = ['export default function Document() {', '  return process.env.DOCUMENT_ONLY;', '}', ''].join('\n');
  const appFile = ['export default function App() {', '  return process.env.APP_FLAG;', '}', ''].join('\n');
  const middleware = ['export function middleware() {', '  return process.env.MIDDLEWARE_SECRET;', '}', ''].join('\n');
  const nextConfig = ['const token = process.env.CONFIG_TOKEN;', 'export default { reactStrictMode: true, token };', ''].join('\n');
  const config = [
    '// process.env.COMMENT_ONLY_NAME',
    "const label = 'process.env.STRING_ONLY_NAME';",
    'const {',
    '  OPTIONAL_KEY,',
    '  RENAMED: alias = "default-secret-value",',
    '} = process.env || {};',
    'const quoted = process.env["SHOP_ID"];',
    'const templated = process.env[`TEMPLATE_NAME`];',
    'const optional = process?.env?.OPTIONAL_CHAIN;',
    'const asserted = process.env.ASSERTED_TOKEN!;',
    'const checked = process.env.OPTIONAL_CALL?.includes("[");',
    'const dynamicKey = "DYNAMIC";',
    'const dynamic = process.env[dynamicKey];',
    'const blank = process.env[""];',
    'const same = process.env.SAME_LINE || process.env.SAME_LINE;',
    'const first = process.env.TWICE;',
    'const second = process.env.TWICE;',
    'const globalName = globalThis.process.env.GLOBAL_TOKEN;',
    'export const values = { label, alias, quoted, templated, optional, asserted, checked, dynamic, blank, same, first, second, globalName, OPTIONAL_KEY };',
    '',
  ].join('\n');

  await writeFile(path.join(root, 'app', 'page.tsx'), serverPage);
  await writeFile(path.join(root, 'app', 'badge.tsx'), clientBadge);
  await writeFile(path.join(root, 'app', 'widget.tsx'), widget);
  await writeFile(path.join(root, 'pages', 'index.tsx'), pagesIndex);
  await writeFile(path.join(root, 'pages', 'api', 'health.ts'), pagesApi);
  await writeFile(path.join(root, 'pages', '_document.tsx'), documentFile);
  await writeFile(path.join(root, 'pages', '_app.tsx'), appFile);
  await writeFile(path.join(root, 'middleware.ts'), middleware);
  await writeFile(path.join(root, 'next.config.mjs'), nextConfig);
  await writeFile(path.join(root, 'lib', 'config.ts'), config);

  return {
    root,
    sources: { serverPage, clientBadge, widget, pagesIndex, pagesApi, documentFile, appFile, middleware, nextConfig, config },
  };
}

test('a file is client when it has use client or is a browser page', () => {
  assert.equal(envFileSide('app/page.tsx', false), 'server');
  assert.equal(envFileSide('app/page.tsx', true), 'client');
  assert.equal(envFileSide('pages/index.tsx', false), 'client');
  assert.equal(envFileSide('src/pages/blog/index.tsx', false), 'client');
  assert.equal(envFileSide('pages/api/health.ts', false), 'server');
  assert.equal(envFileSide('src/pages/api/health.ts', false), 'server');
  assert.equal(envFileSide('pages/_document.tsx', false), 'server');
  assert.equal(envFileSide('pages/_app.tsx', false), 'client');
  assert.equal(envFileSide('middleware.ts', false), 'server');
  assert.equal(envFileSide('lib/db.ts', true), 'client');
});

test('the scan lists env reads and the API returns names only', async () => {
  const project = await makeProject();
  const { root, sources } = project;
  try {
    const index = new ProjectIndex(root);
    const snapshot = await index.coldScan();
    const rows = snapshot.envVariables;
    const names = new Set(rows.map((row) => row.name));

    assert.equal(findRow(rows, 'DATABASE_URL', 'app/page.tsx').line, lineOf(sources.serverPage, 'DATABASE_URL'));
    assert.equal(findRow(rows, 'DATABASE_URL', 'app/page.tsx').side, 'server');
    assert.equal(findRow(rows, 'DATABASE_URL', 'app/page.tsx').exposed, false);

    const shop = findRow(rows, 'NEXT_PUBLIC_SHOP', 'app/badge.tsx');
    assert.equal(shop.line, lineOf(sources.clientBadge, 'NEXT_PUBLIC_SHOP'));
    assert.equal(shop.side, 'client');
    assert.equal(shop.exposed, true);

    assert.equal(findRow(rows, 'PAGE_FLAG', 'pages/index.tsx').side, 'client');
    assert.equal(findRow(rows, 'PAGE_FLAG', 'pages/index.tsx').exposed, true);
    assert.equal(findRow(rows, 'APP_FLAG', 'pages/_app.tsx').exposed, true);
    assert.equal(findRow(rows, 'API_TOKEN', 'pages/api/health.ts').side, 'server');
    assert.equal(findRow(rows, 'API_TOKEN', 'pages/api/health.ts').exposed, false);
    assert.equal(findRow(rows, 'DOCUMENT_ONLY', 'pages/_document.tsx').side, 'server');
    assert.equal(findRow(rows, 'MIDDLEWARE_SECRET', 'middleware.ts').side, 'server');
    assert.equal(findRow(rows, 'CONFIG_TOKEN', 'next.config.mjs').line, 1);
    assert.equal(findRow(rows, 'CONFIG_TOKEN', 'next.config.mjs').side, 'server');

    assert.equal(findRow(rows, 'OPTIONAL_KEY', 'lib/config.ts').line, lineOf(sources.config, 'OPTIONAL_KEY'));
    assert.equal(findRow(rows, 'RENAMED', 'lib/config.ts').line, lineOf(sources.config, 'RENAMED'));
    assert.equal(findRow(rows, 'SHOP_ID', 'lib/config.ts').line, lineOf(sources.config, 'SHOP_ID'));
    assert.equal(findRow(rows, 'TEMPLATE_NAME', 'lib/config.ts').line, lineOf(sources.config, 'TEMPLATE_NAME'));
    assert.equal(findRow(rows, 'OPTIONAL_CHAIN', 'lib/config.ts').line, lineOf(sources.config, 'OPTIONAL_CHAIN'));
    assert.equal(findRow(rows, 'ASSERTED_TOKEN', 'lib/config.ts').line, lineOf(sources.config, 'ASSERTED_TOKEN'));
    assert.equal(findRow(rows, 'OPTIONAL_CALL', 'lib/config.ts').line, lineOf(sources.config, 'OPTIONAL_CALL'));
    assert.equal(findRow(rows, 'GLOBAL_TOKEN', 'lib/config.ts').line, lineOf(sources.config, 'GLOBAL_TOKEN'));
    assert.equal(rows.filter((row) => row.name === 'SAME_LINE').length, 1);
    assert.deepEqual(
      rows.filter((row) => row.name === 'TWICE').map((row) => row.line),
      [lineOf(sources.config, 'const first'), lineOf(sources.config, 'const second')],
    );

    assert.equal(names.has('COMMENT_ONLY_NAME'), false);
    assert.equal(names.has('STRING_ONLY_NAME'), false);
    assert.equal(names.has('DYNAMIC'), false);
    assert.equal(rows.some((row) => row.name.trim() === ''), false);
    assert.equal(findRow(rows, 'WIDGET_TOKEN', 'app/widget.tsx').exposed, false);

    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), ['exposed', 'file', 'line', 'name', 'side']);
      assert.equal(row.exposed, row.side === 'client');
      assert.ok(row.line >= 1);
    }

    const encoded = JSON.stringify(snapshot);
    assert.doesNotMatch(encoded, /env-secret-9f3c2a/);
    assert.doesNotMatch(encoded, /shop-value-should-not-leak/);
    assert.doesNotMatch(encoded, /default-secret-value/);
    assert.doesNotMatch(encoded, /"value"/);

    const widgetPath = path.join(root, 'app', 'widget.tsx');
    const clientWidget = ["'use client';", 'export function Widget() {', '  return process.env.WIDGET_TOKEN;', '}', ''].join('\n');
    await writeFile(widgetPath, clientWidget);
    const updated = await index.applyChange('change', widgetPath);
    const widget = findRow(updated.envVariables, 'WIDGET_TOKEN', 'app/widget.tsx');
    assert.equal(widget.line, lineOf(clientWidget, 'WIDGET_TOKEN'));
    assert.equal(widget.side, 'client');
    assert.equal(widget.exposed, true);
    assert.equal(updated.envVariables.some((row) => row.name === 'WIDGET_TOKEN' && row.line === 2), false);

    const addedPath = path.join(root, 'lib', 'added.ts');
    await writeFile(addedPath, 'export const added = process.env.ADDED_ON_SAVE;\n');
    const added = await index.applyChange('add', addedPath);
    assert.equal(findRow(added.envVariables, 'ADDED_ON_SAVE', 'lib/added.ts').line, 1);
    assert.equal(findRow(added.envVariables, 'ADDED_ON_SAVE', 'lib/added.ts').exposed, false);
    const removed = await index.applyChange('unlink', addedPath);
    assert.equal(removed.envVariables.some((row) => row.name === 'ADDED_ON_SAVE'), false);

    const holder = await listen(0, (_request, response) => {
      response.end();
    });
    const port = holder.port;
    await new Promise((resolve, reject) => {
      holder.server.close((error) => (error ? reject(error) : resolve()));
    });
    const server = await startVisualizerServer({
      projectRoot: root,
      port,
      host: '127.0.0.1',
      openBrowser: false,
      targetUrl: 'http://127.0.0.1:9',
    });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
      const body = await response.json();
      assert.equal(response.status, 200);
      const text = JSON.stringify(body);
      assert.match(text, /DATABASE_URL/);
      assert.match(text, /app\/page\.tsx/);
      assert.doesNotMatch(text, /env-secret-9f3c2a/);
      assert.doesNotMatch(text, /shop-value-should-not-leak/);
      assert.doesNotMatch(text, /default-secret-value/);
      assert.equal(body.envVariables.some((row) => Object.hasOwn(row, 'value')), false);
      const exposed = body.envVariables.find((row) => row.name === 'NEXT_PUBLIC_SHOP');
      assert.equal(exposed.exposed, true);
      assert.equal(exposed.side, 'client');
      assert.equal(exposed.file, 'app/badge.tsx');

      const events = await fetch(`http://127.0.0.1:${server.port}/api/events`);
      const reader = events.body?.getReader();
      assert.ok(reader);
      const decoder = new TextDecoder();
      let streamed = '';
      const started = Date.now();
      while (!streamed.includes('DATABASE_URL') && Date.now() - started < 5000) {
        const chunk = await reader.read();
        if (chunk.done) break;
        streamed += decoder.decode(chunk.value, { stream: true });
      }
      assert.match(streamed, /DATABASE_URL/);
      assert.doesNotMatch(streamed, /env-secret-9f3c2a/);
      assert.doesNotMatch(streamed, /default-secret-value/);
      await reader.cancel();
    } finally {
      await server.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('publish drops empty env rows before they can render', () => {
  assert.deepEqual(
    publishEnvVariables([
      { name: ' ', file: 'a.ts', line: 1, side: 'server' },
      { name: 'KEEP', file: '', line: 2, side: 'client' },
      { name: 'KEEP', file: 'a.ts', line: 2, side: 'server' },
      null,
      { name: 'KEEP', file: 'a.ts', line: 2, side: 'client' },
    ]),
    [{ name: 'KEEP', file: 'a.ts', line: 2, side: 'server', exposed: false }],
  );
});
