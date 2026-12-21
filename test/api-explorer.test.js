import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { parseSource } from '../dist/analyzer/sourceFacts.js';
import { startVisualizerServer } from '../dist/server/index.js';
import { nextTryPath, readTryPayload } from '../dist/server/tryProxy.js';
import { buildGetDraft, buildTryDraft, emptyTryValues, fillRoutePath } from '../dist/ui/apiExplorer.js';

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

async function write(root, file, source) {
  const absolute = path.join(root, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, source);
}

async function makeProject() {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-api-'));
  await write(root, 'package.json', JSON.stringify({ name: 'fixture-app', dependencies: { next: '16.0.1' } }));
  await write(
    root,
    'app/api/posts/route.ts',
    [
      '/** Posts route */',
      "import { headers } from 'next/headers';",
      "export const runtime = 'nodejs';",
      'export async function GET(request: Request) {',
      "  const q = request.nextUrl.searchParams.get('q');",
      "  const auth = request.headers.get('authorization');",
      "  const tenant = (await headers()).get('x-tenant');",
      '  return Response.json({ q, auth, tenant });',
      '}',
      'export async function POST(request: Request) {',
      '  const { email } = await request.json();',
      '  return Response.json({ email });',
      '}',
      '',
    ].join('\n'),
  );
  await write(
    root,
    'app/api/posts/[id]/route.ts',
    [
      'export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {',
      '  const { id } = await ctx.params;',
      '  return Response.json({ id });',
      '}',
      '',
    ].join('\n'),
  );
  await write(
    root,
    'app/api/docs/[[...slug]]/route.ts',
    ['export function GET() {', '  return Response.json({ ok: true });', '}', ''].join('\n'),
  );
  await write(root, 'app/api/empty/route.ts', "export const runtime = 'edge';\n");
  await write(root, 'app/api/opaque/route.ts', 'export * from "unknown-handler";');
  await write(
    root,
    'app/api/dynamic/route.ts',
    [
      'export function GET(request: Request) {',
      "  const key = 'q';",
      '  return request.nextUrl.searchParams.get(key);',
      '}',
      '',
    ].join('\n'),
  );
  await write(
    root,
    'app/api/upload/route.ts',
    [
      'export async function POST(request: Request) {',
      '  const form = await request.formData();',
      "  const title = form.get('title');",
      '  return Response.json({ title });',
      '}',
      '',
    ].join('\n'),
  );
  await write(
    root,
    'app/api/session/route.ts',
    [
      "import { cookies } from 'next/headers';",
      'export async function GET() {',
      '  const jar = await cookies();',
      "  return Response.json({ session: jar.get('session') });",
      '}',
      '',
    ].join('\n'),
  );
  await write(
    root,
    'app/api/reexport/route.ts',
    "export { GET } from '../posts/route';\n",
  );
  await write(
    root,
    'pages/api/hello.ts',
    [
      'export default function handler(req, res) {',
      "  if (req.method === 'POST') {",
      '    const name = req.body.name;',
      '    res.json({ name });',
      '    return;',
      '  }',
      "  if (req.method === 'GET') {",
      '    const q = req.query.q;',
      '    res.json({ q });',
      '  }',
      '}',
      '',
    ].join('\n'),
  );
  await write(
    root,
    'pages/api/open.ts',
    ['export default function handler(req, res) {', '  res.json({ ok: true });', '}', ''].join('\n'),
  );
  await write(root, 'pages/api/wrapped/[id].ts', 'export default wrap((req, res) => res.end());');
  await write(root, 'pages/api/forwarded.ts', 'export { default } from "./hello";');
  await write(root, 'pages/api/imported.ts', 'import hello from "./hello"; export default hello;');
  await write(
    root,
    'src/actions.ts',
    [
      "'use server';",
      'export async function save(id: string, formData: FormData) {',
      "  const title = formData.get('title');",
      '  return { id, title };',
      '}',
      '',
    ].join('\n'),
  );
  await write(
    root,
    'app/page.tsx',
    [
      'export default function Page() {',
      '  async function create(formData: FormData) {',
      "    'use server';",
      "    formData.get('sku');",
      '  }',
      '  return null;',
      '}',
      '',
    ].join('\n'),
  );
  await write(
    root,
    'src/components/Widget.tsx',
    [
      "'use client';",
      'export async function notAnAction(id: string) {',
      "  'use server';",
      '  return id;',
      '}',
      '',
    ].join('\n'),
  );
  return root;
}

function findHandler(endpoints, file, method) {
  return endpoints.find((endpoint) => endpoint.file === file && endpoint.methods[0] === method);
}

function input(endpoint, source, name) {
  return endpoint.request.find((item) => item.source === source && item.name === name);
}

test('the scan lists handlers and only the request fields the source proves', async () => {
  const root = await makeProject();
  try {
    const snapshot = await new ProjectIndex(root).coldScan();
    const endpoints = snapshot.apiEndpoints;
    const files = new Set(endpoints.map((endpoint) => endpoint.file));
    assert.equal(files.has('app/api/empty/route.ts'), false);
    const opaque = findHandler(endpoints, 'app/api/opaque/route.ts', undefined);
    assert.equal(opaque.inputsUnknown, true);
    assert.deepEqual(opaque.methods, []);
    assert.equal(endpoints.some((endpoint) => endpoint.action === 'notAnAction'), false);
    assert.equal(endpoints.some((endpoint) => endpoint.status !== undefined || endpoint.timing !== undefined), false);

    const getPosts = findHandler(endpoints, 'app/api/posts/route.ts', 'GET');
    assert.ok(getPosts);
    assert.equal(getPosts.path, '/api/posts');
    assert.equal(getPosts.runtime, 'nodejs');
    assert.equal(getPosts.source, 'app-route');
    assert.deepEqual(getPosts.methods, ['GET']);
    assert.ok(input(getPosts, 'query', 'q'));
    assert.ok(input(getPosts, 'header', 'authorization'));
    assert.ok(input(getPosts, 'header', 'x-tenant'));
    assert.equal(input(getPosts, 'body', 'email'), undefined);
    assert.equal(getPosts.description, 'Posts route');

    const postPosts = findHandler(endpoints, 'app/api/posts/route.ts', 'POST');
    assert.ok(postPosts);
    assert.equal(postPosts.runtime, 'nodejs');
    assert.equal(input(postPosts, 'body', 'email')?.detail, 'json');
    assert.equal(input(postPosts, 'query', 'q'), undefined);

    const byId = findHandler(endpoints, 'app/api/posts/[id]/route.ts', 'GET');
    assert.ok(byId);
    assert.equal(byId.path, '/api/posts/:id');
    assert.equal(byId.runtime, undefined);
    assert.equal(input(byId, 'path', 'id')?.detail, 'string');

    const docs = findHandler(endpoints, 'app/api/docs/[[...slug]]/route.ts', 'GET');
    assert.ok(docs);
    assert.equal(docs.path, '/api/docs/*slug?');
    assert.equal(input(docs, 'path', 'slug')?.detail, 'optional catch-all');

    const dynamic = findHandler(endpoints, 'app/api/dynamic/route.ts', 'GET');
    assert.ok(dynamic);
    assert.equal(dynamic.runtime, undefined);
    assert.equal(dynamic.request.some((item) => item.source === 'query'), false);

    const upload = findHandler(endpoints, 'app/api/upload/route.ts', 'POST');
    assert.equal(input(upload, 'body', 'title')?.detail, 'formData');

    const session = findHandler(endpoints, 'app/api/session/route.ts', 'GET');
    assert.ok(input(session, 'cookie', 'session'));

    const reexport = findHandler(endpoints, 'app/api/reexport/route.ts', 'GET');
    assert.ok(reexport);
    assert.equal(reexport.path, '/api/reexport');
    assert.ok(input(reexport, 'query', 'q'));
    assert.deepEqual(reexport.requestSource, { file: 'app/api/posts/route.ts', line: 4 });

    const postHello = findHandler(endpoints, 'pages/api/hello.ts', 'POST');
    const getHello = findHandler(endpoints, 'pages/api/hello.ts', 'GET');
    assert.equal(postHello.path, '/api/hello');
    assert.ok(input(postHello, 'body', 'name'));
    assert.equal(input(postHello, 'query', 'q'), undefined);
    assert.ok(input(getHello, 'query', 'q'));
    assert.equal(input(getHello, 'body', 'name'), undefined);

    const open = endpoints.find((endpoint) => endpoint.file === 'pages/api/open.ts');
    assert.ok(open);
    assert.equal(open.path, '/api/open');
    assert.deepEqual(open.methods, []);
    assert.equal(endpoints.filter((endpoint) => endpoint.file === 'pages/api/open.ts').length, 1);

    const wrapped = findHandler(endpoints, 'pages/api/wrapped/[id].ts', undefined);
    assert.equal(wrapped.path, '/api/wrapped/:id');
    assert.equal(wrapped.inputsUnknown, true);
    assert.deepEqual(wrapped.methods, []);
    assert.equal(input(wrapped, 'path', 'id').name, 'id');
    const forwarded = findHandler(endpoints, 'pages/api/forwarded.ts', 'POST');
    assert.ok(input(forwarded, 'body', 'name'));
    assert.equal(forwarded.requestSource.file, 'pages/api/hello.ts');
    const imported = findHandler(endpoints, 'pages/api/imported.ts', 'GET');
    assert.ok(input(imported, 'query', 'q'));
    assert.equal(imported.requestSource.file, 'pages/api/hello.ts');

    const save = endpoints.find((endpoint) => endpoint.action === 'save');
    assert.ok(save);
    assert.equal(save.source, 'server-action');
    assert.equal(save.path, '');
    assert.equal(save.runtime, undefined);
    assert.deepEqual(save.methods, []);
    assert.equal(input(save, 'argument', 'id')?.detail, 'string');
    assert.equal(input(save, 'argument', 'formData')?.detail, 'FormData');
    assert.equal(input(save, 'body', 'title')?.detail, 'formData');

    const create = endpoints.find((endpoint) => endpoint.action === 'create');
    assert.ok(create);
    assert.equal(create.file, 'app/page.tsx');
    assert.equal(input(create, 'argument', 'formData')?.detail, 'FormData');
    assert.equal(input(create, 'body', 'sku')?.detail, 'formData');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a pages switch only keeps the method each case proves', () => {
  const facts = parseSource(
    'pages/api/item.ts',
    [
      'export default function handler(req, res) {',
      '  switch (req.method) {',
      "    case 'PUT': {",
      '      const city = req.body.city;',
      '      res.json({ city });',
      '      break;',
      '    }',
      "    case 'PATCH':",
      "      req.headers['x-trace'];",
      '      break;',
      '  }',
      '}',
      '',
    ].join('\n'),
  );
  const put = facts.apiHandlers.find((handler) => handler.kind === 'pages' && handler.name === 'PUT');
  const patch = facts.apiHandlers.find((handler) => handler.kind === 'pages' && handler.name === 'PATCH');
  assert.ok(put);
  assert.ok(patch);
  assert.equal(put.inputs.some((item) => item.source === 'body' && item.name === 'city'), true);
  assert.equal(put.inputs.some((item) => item.name === 'x-trace'), false);
  assert.equal(patch.inputs.some((item) => item.source === 'header' && item.name === 'x-trace'), true);
  assert.equal(patch.inputs.some((item) => item.name === 'city'), false);
  assert.equal(facts.apiHandlers.some((handler) => handler.name === 'GET'), false);
});

test('try drafts use proven fields and do not invent a method', () => {
  assert.equal(fillRoutePath('/api/posts/:id', { id: 'a/b' }), '/api/posts/a%2Fb');
  assert.equal(fillRoutePath('/api/posts/:id', {}), null);
  assert.equal(fillRoutePath('/api/docs/*slug?', {}), '/api/docs');
  assert.equal(fillRoutePath('/api/docs/*slug?', { slug: 'a/b' }), '/api/docs/a/b');
  assert.equal(fillRoutePath('//evil.example', {}), null);

  const get = {
    id: 'get',
    path: '/api/posts/:id',
    file: 'app/api/posts/[id]/route.ts',
    source: 'app-route',
    methods: ['GET'],
    request: [
      { source: 'path', name: 'id' },
      { source: 'query', name: 'q' },
    ],
  };
  assert.equal(buildTryDraft(get, emptyTryValues()), null);
  const draft = buildTryDraft(get, { ...emptyTryValues(), path: { id: '42' }, query: { q: 'red' } });
  assert.deepEqual(draft, { method: 'GET', path: '/api/posts/42?q=red', headers: {} });

  const action = { ...get, source: 'server-action', path: '', methods: [], action: 'save' };
  assert.equal(buildTryDraft(action, emptyTryValues()), null);

  const post = {
    ...get,
    methods: ['POST'],
    request: [{ source: 'body', name: 'email', detail: 'json' }],
    path: '/api/posts',
  };
  const posted = buildTryDraft(post, { ...emptyTryValues(), body: { email: 'a@b.c' } });
  assert.equal(posted.method, 'POST');
  assert.equal(posted.body, '{"email":"a@b.c"}');
  assert.equal(posted.headers['content-type'], 'application/json');
  assert.deepEqual(buildGetDraft(post, emptyTryValues()), { method: 'GET', path: '/api/posts', headers: {} });
  assert.equal(buildGetDraft(action, emptyTryValues()), null);
  assert.equal(buildGetDraft(get, { ...emptyTryValues(), path: { id: '42' } })?.method, 'GET');

  assert.equal(nextTryPath('/api/health'), '/api/health');
  assert.equal(nextTryPath('//evil.example/x'), null);
  assert.equal(nextTryPath('http://evil.example/x'), null);
  assert.equal(readTryPayload({ method: 'GET', path: '/api/health' })?.path, '/api/health');
  assert.equal(readTryPayload({ method: 'GET', path: 'http://evil.example' }), null);
  assert.equal(readTryPayload({ method: 'TRACE', path: '/api/health' }), null);
});

test('try requests are proxied to the Next server and never the dashboard', async () => {
  const hits = [];
  const next = await listen(0, (request, response) => {
    hits.push({ method: request.method, url: request.url });
    if (request.url === '/_next/mcp') {
      response.writeHead(200, { 'content-type': 'application/json', 'x-powered-by': 'Next.js' });
      response.end('{}');
      return;
    }
    if (request.url === '/api/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end('missing');
  });
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-try-'));
  await write(root, 'package.json', JSON.stringify({ name: 'fixture-app', dependencies: { next: '16.0.1' } }));
  await write(root, 'app/page.tsx', 'export default function Page() { return null; }\n');
  const holder = await listen(0, (_request, response) => response.end());
  const port = holder.port;
  await new Promise((resolve, reject) => {
    holder.server.close((error) => (error ? reject(error) : resolve()));
  });
  const server = await startVisualizerServer({
    projectRoot: root,
    port,
    host: '127.0.0.1',
    openBrowser: false,
    targetUrl: `http://127.0.0.1:${next.port}`,
  });
  const dashboard = `http://127.0.0.1:${server.port}`;

  try {
    const sent = await fetch(`${dashboard}/api/try`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '/api/health' }),
    });
    const body = await sent.json();
    assert.equal(sent.status, 200);
    assert.equal(body.status, 200);
    assert.equal(body.body, '{"ok":true}');
    assert.equal(body.url, `http://127.0.0.1:${next.port}/api/health`);
    assert.equal(body.timing, undefined);
    assert.equal(body.url.startsWith(dashboard), false);
    assert.ok(hits.some((hit) => hit.method === 'GET' && hit.url === '/api/health'));

    const rejected = await fetch(`${dashboard}/api/try`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '//evil.example/x' }),
    });
    assert.equal(rejected.status, 400);
    assert.equal(hits.some((hit) => String(hit.url).includes('evil.example')), false);
  } finally {
    await server.close();
    next.server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a try with no dev server does not invent a response', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-try-down-'));
  await write(root, 'package.json', JSON.stringify({ name: 'fixture-app', dependencies: { next: '16.0.1' } }));
  await write(root, 'app/page.tsx', 'export default function Page() { return null; }\n');
  const holder = await listen(0, (_request, response) => response.end());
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
    const target = await fetch(`http://127.0.0.1:${server.port}/api/target`);
    assert.deepEqual(await target.json(), {
      url: 'http://127.0.0.1:9',
      source: 'flag',
      mcpReachable: false,
      reachable: false,
    });
    const response = await fetch(`http://127.0.0.1:${server.port}/api/try`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '/api/health' }),
    });
    const body = await response.json();
    assert.deepEqual(body, { error: 'no-dev-server' });
    assert.equal(body.status, undefined);
    assert.equal(body.timing, undefined);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('the explorer UI does not call the dashboard origin', async () => {
  const panel = await readFile(path.join(repoRoot, 'src/client/panels/ApiPanel.tsx'), 'utf8');
  assert.doesNotMatch(panel, /window\.location/);
  assert.doesNotMatch(panel, /performance\.now/);
  assert.match(panel, /\/api\/try/);
  assert.match(panel, /No dev server is up\./);
  assert.match(panel, /Sends to/);
  assert.match(panel, /Send GET/);
  assert.match(panel, /does not claim the source exports GET/);

  const bundle = await readFile(path.join(repoRoot, 'dist/public/assets/bundle.js'), 'utf8');
  assert.match(bundle, /No dev server is up\./);
  assert.match(bundle, /\/api\/try/);
  assert.match(bundle, /Sends to/);
});
