import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { buildDirectory, isIgnoredSource } from '../dist/analyzer/ignoredPaths.js';
import { generateSnapshot, ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { parseSource } from '../dist/analyzer/sourceFacts.js';
import { startVisualizerServer } from '../dist/server/index.js';
import { assertAllowedTarget, runningDevPort } from '../dist/server/resolveTarget.js';
import { patchBetween, sectionsOf } from '../dist/server/snapshotSections.js';
import { filterGraphNodes } from '../dist/ui/componentViews.js';
import { filterCacheFunctions, filterDataCalls } from '../dist/ui/dataFetching.js';
import { filterEnvVariables } from '../dist/ui/env.js';
import { filterHooks } from '../dist/ui/hooks.js';
import { countLogErrors, parseLogLine } from '../dist/ui/liveLog.js';
import { countRouteFiles, filterRouteTrees, routeTrees } from '../dist/ui/routes.js';
import { SnapshotWatcher } from '../dist/watcher/snapshotWatcher.js';

async function project(t, files) {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-v21-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const all = { 'package.json': JSON.stringify({ name: 'v21', dependencies: { next: '16.0.1' } }), ...files };
  for (const [file, content] of Object.entries(all)) await write(root, file, content);
  return root;
}

async function write(root, file, content) {
  const target = path.join(root, ...file.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

const kinds = (snapshot) => Object.fromEntries(snapshot.componentGraph.nodes.map((node) => [node.file, node.renderKind]));

test('components that only client components use are client', async (t) => {
  const root = await project(t, {
    'app/page.tsx': [
      "import { Menu } from '../components/Menu';",
      "import { Shared, Plain } from '../components/barrel';",
      "import type { Item } from '../components/Item';",
      'export default function Page() { return <><Menu /><Shared /><Plain /></>; }',
    ].join('\n'),
    'pages/old.tsx': "import { Legacy } from '../components/Legacy';\nexport default function Old() { return <Legacy />; }\n",
    'components/Menu.tsx': [
      "'use client';",
      "import { Item } from './Item';",
      "import { Shared, OnlyClient } from './barrel';",
      "import { save } from './actions';",
      "import { Legacy } from './Legacy';",
      'export function Menu() { return <><Item /><Shared /><OnlyClient action={save} /><Legacy /></>; }',
    ].join('\n'),
    'components/Item.tsx': "import { label } from './label';\nimport { Item as Self } from './Item';\nexport function Item() { return <b>{label()}</b>; }\n",
    'components/label.ts': 'export const label = () => process.env.NEXT_PUBLIC_LABEL;\n',
    'components/Item.test.tsx': "import { Item } from './Item';\nexport const Test = () => <Item />;\n",
    'components/barrel.ts': "export * from './Shared';\nexport { OnlyClient } from './OnlyClient';\nexport { default as Plain } from './Plain';\n",
    'components/unused.ts': "export { OnlyClient } from './OnlyClient';\n",
    'components/Shared.tsx': 'export function Shared() { return <i />; }\n',
    'components/OnlyClient.tsx': 'export function OnlyClient() { return <i />; }\n',
    'components/Plain.tsx': 'export default function Plain() { return <i />; }\n',
    'components/Legacy.tsx': 'export function Legacy() { return <i />; }\n',
    'components/actions.ts': "'use server';\nexport async function save() {}\n",
    'components/Orphan.tsx': 'export function Orphan() { return <i />; }\n',
  });
  const index = new ProjectIndex(root);
  const snapshot = await index.coldScan();
  const kind = kinds(snapshot);
  const expected = {
    'components/Menu.tsx': 'client',
    'components/Item.tsx': 'client',
    'components/OnlyClient.tsx': 'client',
    'components/Shared.tsx': 'server',
    'components/Plain.tsx': 'server',
    'components/Legacy.tsx': 'server',
    'components/Orphan.tsx': 'server',
    'components/actions.ts': 'server',
  };
  for (const [file, value] of Object.entries(expected)) assert.equal(kind[file], value, file);
  assert.equal(snapshot.componentGraph.nodes.find((node) => node.file === 'components/Item.tsx').boundary, 'client');
  assert.deepEqual(snapshot.envVariables.map((read) => [read.file, read.side]), [['components/label.ts', 'client']]);

  const page = path.join(root, 'app', 'page.tsx');
  await writeFile(page, "import { Item } from '../components/Item';\nexport default function Page() { return <Item />; }\n");
  assert.equal(kinds(await index.applyChange('change', page))['components/Item.tsx'], 'server');
});

test('panel searches match names, files and values, ignoring case', () => {
  const hooks = [{ name: 'useState', file: 'app/a.tsx', line: 3, component: 'Cart' }, { name: 'useMemo', file: 'app/b.tsx', line: 9 }];
  assert.deepEqual(filterHooks(hooks, ' cart ').map((hook) => hook.name), ['useState']);
  assert.deepEqual(filterHooks(hooks, 'b.tsx:9').map((hook) => hook.name), ['useMemo']);
  assert.equal(filterHooks(hooks, '').length, 2);
  assert.equal(filterHooks(hooks, 'nothing').length, 0);

  const calls = [
    { call: 'fetch', file: 'lib/a.ts', line: 1, method: 'POST', url: '/api/orders', tags: ['orders-tag'] },
    { call: 'fetch', file: 'lib/b.ts', line: 2, url: null },
  ];
  assert.deepEqual(filterDataCalls(calls, 'post').map((call) => call.line), [1]);
  assert.deepEqual(filterDataCalls(calls, 'ORDERS-tag').map((call) => call.line), [1]);
  assert.deepEqual(filterDataCalls(calls, 'dynamic').map((call) => call.line), [2]);
  assert.equal(filterCacheFunctions([{ file: 'lib/c.ts', line: 4, name: 'getMenu', cacheTag: 'menu' }], 'getmenu').length, 1);

  const env = [{ name: 'API_KEY', file: 'lib/a.ts', line: 1, side: 'server', exposed: false }];
  assert.equal(filterEnvVariables(env, 'api_').length, 1);
  assert.equal(filterEnvVariables(env, 'other').length, 0);
});

test('the route search keeps matching branches', () => {
  const routes = ['pages/shop/cart.tsx', 'pages/about.tsx'].map((file) => ({
    id: file, file, kind: 'page', segmentType: 'pages', path: file.slice(5, -4),
  }));
  const trees = routeTrees(undefined, routes);
  assert.equal(countRouteFiles(filterRouteTrees(trees, '')), 2);
  assert.equal(countRouteFiles(filterRouteTrees(trees, 'CART')), 1);
  assert.deepEqual(filterRouteTrees(trees, 'missing'), []);
});

test('the relationship filter treats hooks and utilities as their own kinds', () => {
  const nodes = [
    { kind: 'component', boundary: 'server', exportedName: 'Card', file: 'Card.tsx' },
    { kind: 'utility', boundary: 'server', exportedName: 'logger', file: 'logger.ts' },
    { kind: 'hook', boundary: 'client', exportedName: 'useCart', file: 'useCart.ts' },
  ];
  assert.deepEqual(filterGraphNodes(nodes, 'server', '').map((node) => node.file), ['Card.tsx']);
  assert.deepEqual(filterGraphNodes(nodes, 'utility', '').map((node) => node.file), ['logger.ts']);
  assert.deepEqual(filterGraphNodes(nodes, 'client', ''), []);
  assert.equal(filterGraphNodes(nodes, 'all', '').length, 3);
});

test('build output is ignored, including a custom distDir', () => {
  assert.equal(isIgnoredSource('.next/dev/server/chunk.js'), true);
  assert.equal(isIgnoredSource('app/page.tsx'), false);
  assert.equal(isIgnoredSource('build/server/a.js', buildDirectory('./build/')), true);
  assert.equal(isIgnoredSource('builder/a.js', buildDirectory('build')), false);
  for (const value of [undefined, '.', '..', '../out', '/tmp/x', 'C:\\x']) assert.equal(buildDirectory(value), undefined, String(value));
  assert.equal(buildDirectory('build\\web'), 'build/web');
});

test('output written while the dashboard runs is not indexed', async (t) => {
  const root = await project(t, {
    'next.config.js': "module.exports = { distDir: 'build' };\n",
    'app/page.tsx': 'export default function Page() { return null; }\n',
    'build/early.js': 'process.env.EARLY;\n',
  });
  const index = new ProjectIndex(root);
  const cold = await index.coldScan();
  assert.deepEqual(cold.envVariables, []);
  const output = ['.next/dev/server/chunk.js', 'build/server/chunk.js', 'node_modules/x/index.js', 'dist/a.js'];
  for (const file of output) await write(root, file, 'process.env.FROM_OUTPUT;\n');
  const updated = await index.applyChanges(output.map((file) => ({ kind: 'add', filePath: path.join(root, file) })));
  assert.deepEqual(updated.envVariables, []);
  assert.equal(updated.scan.indexedFiles, cold.scan.indexedFiles);

  const watcher = new SnapshotWatcher(root);
  t.after(() => watcher.dispose());
  await watcher.start();
  let updates = 0;
  const changed = new Promise((resolve) => {
    watcher.onSnapshot((snapshot) => {
      updates += 1;
      if (snapshot.envVariables.length) resolve(snapshot);
    });
  });
  for (const file of output) await write(root, file, 'process.env.AGAIN;\n');
  await delay(600);
  assert.equal(updates, 1);
  await write(root, 'app/page.tsx', 'export default function Page() { return process.env.REAL; }\n');
  assert.deepEqual((await changed).envVariables.map((read) => read.name), ['REAL']);
});

test('assets named after a base URL or in a stylesheet are referenced', async (t) => {
  const root = await project(t, {
    'app/page.tsx': "const BASE = process.env.BASE;\nexport default function Page() {\n  return <img src={`${BASE}/img/og.png?v=${1}`} />;\n}\n",
    'app/globals.css': 'body {\n  background: url("/img/bg.png");\n  mask: url(data:image/png;base64,AAAA);\n}\n',
    'public/theme.css': "@font-face { src: url(fonts/a.woff2) format('woff2'), url( '/fonts/b.woff2' ); }\n",
    'public/img/og.png': 'x',
    'public/img/bg.png': 'x',
    'public/img/none.png': 'x',
    'public/fonts/a.woff2': 'x',
    'public/fonts/b.woff2': 'x',
  });
  const index = new ProjectIndex(root);
  const references = (snapshot) => Object.fromEntries(snapshot.assets.files.map((file) => [file.path, file.referencedBy]));
  const found = references(await index.coldScan());
  assert.deepEqual(found['img/og.png'], [{ file: 'app/page.tsx', line: 3 }]);
  assert.deepEqual(found['img/bg.png'], [{ file: 'app/globals.css', line: 2 }]);
  assert.deepEqual(found['fonts/a.woff2'], [{ file: 'public/theme.css', line: 1 }]);
  assert.deepEqual(found['fonts/b.woff2'], [{ file: 'public/theme.css', line: 1 }]);
  assert.deepEqual(found['img/none.png'], []);

  const css = path.join(root, 'app', 'globals.css');
  await writeFile(css, 'body { background: url(/img/none.png); }\n');
  const next = references(await index.applyChange('change', css));
  assert.deepEqual(next['img/bg.png'], []);
  assert.equal(next['img/none.png'].length, 1);
});

test('not-found and error files at the app root are routes', async (t) => {
  const body = 'export default function View() { return null; }\n';
  const root = await project(t, {
    'app/page.tsx': body,
    'app/not-found.tsx': body,
    'app/shop/not-found.tsx': body,
    'app/global-error.tsx': `'use client';\n${body}`,
    'app/shop/global-error.tsx': body,
  });
  const snapshot = await generateSnapshot(root);
  assert.deepEqual(snapshot.routes.map((route) => [route.file, route.kind]), [
    ['app/global-error.tsx', 'global-error'],
    ['app/not-found.tsx', 'not-found'],
    ['app/page.tsx', 'page'],
    ['app/shop/not-found.tsx', 'not-found'],
  ]);
  assert.deepEqual(snapshot.appLayoutTree.files.map((file) => file.kind), ['global-error', 'not-found', 'page']);
  assert.equal(snapshot.pages.length, 1);
});

test('a guard on req.method names the methods a Pages API route accepts', async (t) => {
  const methods = (source) => parseSource('/p/pages/api/a.ts', source).apiHandlers.filter((entry) => entry.kind === 'pages').map((entry) => entry.name);
  const handler = (body) => `export default function handler(req, res) { ${body} }`;
  assert.deepEqual(methods(handler("if (req.method !== 'POST') return res.status(405).end(); res.json(req.body.id);")), ['POST']);
  assert.deepEqual(methods(handler("if (req.method !== 'GET' && req.method !== 'PUT') { res.status(405).end(); return; } res.end();")).sort(), ['GET', 'PUT']);
  assert.deepEqual(methods(handler("if (!['GET', 'POST'].includes(req.method)) { throw new Error('no'); } res.end();")).sort(), ['GET', 'POST']);
  assert.deepEqual(methods(handler("try { if (req.method !== 'DELETE') { throw new Error('no'); } } catch { res.end(); }")), ['DELETE']);
  // These do not reject other methods, so nothing is proven.
  assert.deepEqual(methods(handler("if (req.method !== 'POST') { console.log('odd'); } res.end();")), ['']);
  assert.deepEqual(methods(handler("if (req.method !== 'POST' && req.body.strict) return res.end(); res.end();")), ['']);

  const root = await project(t, { 'pages/api/any.ts': handler('res.end();'), 'pages/api/post.ts': handler("if (req.method !== 'POST') return; res.end();") });
  const endpoints = (await generateSnapshot(root)).apiEndpoints;
  assert.deepEqual(endpoints.map((entry) => [entry.path, entry.methods, entry.methodsUnknown]), [['/api/any', [], true], ['/api/post', ['POST'], undefined]]);
});

test('server log errors are counted once, without their stack frames', () => {
  const line = (level, message) => JSON.stringify({ timestamp: '00:00:06.192', source: 'Server', level, message });
  const lines = [line('ERROR', '[auth][error] MissingSecret'), line('ERROR', '    at run (/app/a.js:1:2)'), line('WARN', 'careful'), '[00:00:01.000] Server  ERROR  old format', 'plain text ERROR'];
  assert.equal(countLogErrors(lines), 2);
  assert.deepEqual(parseLogLine(lines[2]), { time: '00:00:06.192', source: 'Server', level: 'WARN', message: 'careful' });
  assert.equal(countLogErrors([`${lines[0].slice(0, 60)}{"level":"ERROR"`]), 1);
});

test('a target on another machine needs an explicit option', () => {
  for (const url of ['localhost:3000', 'http://app.localhost:3000', 'http://127.0.0.1:3000', 'http://127.1.2.3', 'http://[::1]:3000', 'http://2130706433:3000']) {
    assert.doesNotThrow(() => assertAllowedTarget(url), url);
  }
  for (const url of ['https://example.com', 'http://192.168.1.5:3000', 'http://localhost.example.com', 'http://127.0.0.1.example.com', 'http://localhost@example.com']) {
    assert.throws(() => assertAllowedTarget(url), /--allow-remote-target/, url);
    assert.doesNotThrow(() => assertAllowedTarget(url, true), url);
  }
});

test('the running dev server port comes from the Next.js lock file', async (t) => {
  const root = await project(t, { '.next/dev/lock': JSON.stringify({ pid: 1, port: 3456 }), 'build/dev/lock': '{"port":"3000"}', 'old/dev/lock': '' });
  assert.equal(await runningDevPort(root), 3456);
  assert.equal(await runningDevPort(root, 'build'), null);
  assert.equal(await runningDevPort(root, 'old'), null);
  assert.equal(await runningDevPort(root, 'missing'), null);
});

test('a patch holds only the sections that changed', () => {
  const base = { generatedAt: 'a', routes: [1], nextVersion: '16', envVariables: [] };
  const patch = JSON.parse(patchBetween(sectionsOf(base), sectionsOf({ generatedAt: 'b', routes: [1], envVariables: [], hooks: [2] })));
  assert.deepEqual(patch, { set: { generatedAt: 'b', hooks: [2] }, remove: ['nextVersion'] });
});

/** Reads server-sent events until the caller stops. */
async function* events(response) {
  let text = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    text += chunk;
    for (let end = text.indexOf('\n\n'); end >= 0; end = text.indexOf('\n\n')) {
      const block = text.slice(0, end).split('\n');
      text = text.slice(end + 2);
      const field = (name) => block.filter((line) => line.startsWith(`${name}: `)).map((line) => line.slice(name.length + 2)).join('\n');
      yield { event: field('event'), data: JSON.parse(field('data')) };
    }
  }
}

test('the dashboard finds the project dev server, compresses the snapshot and streams patches', async (t) => {
  const next = createServer((request, response) => {
    response.writeHead(request.url === '/_next/mcp' ? 200 : 201, { 'x-test': 'yes', 'set-cookie': ['a=1', 'b=2'] });
    response.end('{}');
  });
  next.listen(0, '127.0.0.1');
  await once(next, 'listening');
  const { port } = next.address();
  const root = await project(t, {
    '.next/dev/lock': JSON.stringify({ port }),
    'app/page.tsx': 'export default function Page() { return null; }\n',
    'app/api/a/route.ts': `export function GET() {}\n// ${'x'.repeat(2000)}\n`,
  });
  const dashboard = await startVisualizerServer({ projectRoot: root, port: 47910, openBrowser: false });
  const abort = new AbortController();
  t.after(async () => {
    abort.abort();
    await dashboard.close();
    next.closeAllConnections();
    next.close();
  });
  const origin = `http://127.0.0.1:${dashboard.port}`;
  assert.equal(dashboard.target.url, `http://127.0.0.1:${port}`);

  const response = await fetch(`${origin}/api/snapshot`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(response.headers.get('content-encoding'), 'gzip');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const snapshot = await response.json();

  const tried = await (await fetch(`${origin}/api/try`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'GET', path: '/api/a' }),
  })).json();
  assert.equal(tried.status, 201);
  assert.equal(typeof tried.durationMs, 'number');
  assert.ok(tried.headers.some(([name, value]) => name === 'x-test' && value === 'yes'));
  assert.deepEqual(tried.headers.filter(([name]) => name === 'set-cookie').map(([, value]) => value), ['a=1', 'b=2']);

  const first = async (query) => {
    const stream = await fetch(`${origin}/api/events${query}`, { signal: abort.signal });
    assert.equal(stream.headers.get('content-encoding'), null);
    return events(stream);
  };
  const full = await (await first('')).next();
  assert.equal(full.value.event, 'snapshot');
  assert.deepEqual(full.value.data, snapshot);

  const stream = await first(`?have=${encodeURIComponent(snapshot.generatedAt)}`);
  const pending = (async () => {
    for await (const item of stream) if (item.event.startsWith('snapshot')) return item;
  })();
  await delay(200);
  await write(root, 'app/page.tsx', 'export default function Page() { return process.env.NEW_NAME; }\n');
  const patch = await pending;
  assert.equal(patch.event, 'snapshot-patch');
  assert.deepEqual(patch.data.set.envVariables.map((read) => read.name), ['NEW_NAME']);
  assert.equal('packages' in patch.data.set, false);
  assert.deepEqual({ ...snapshot, ...patch.data.set }, await (await fetch(`${origin}/api/snapshot`)).json());
});

test('the npm package has no repository links', async () => {
  const read = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
  const pkg = JSON.parse(await read('package.json'));
  for (const field of ['repository', 'homepage', 'bugs']) assert.equal(pkg[field], undefined, field);
  for (const file of ['README.md', 'SECURITY.md', 'LICENSE']) assert.doesNotMatch(await read(file), /github\.com|origin\.cursor/i, file);
});
