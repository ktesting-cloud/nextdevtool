import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { parseSource } from '../dist/analyzer/sourceFacts.js';
import { buildTryDraft, emptyTryValues } from '../dist/ui/apiExplorer.js';
import { filterComponents, otherNames } from '../dist/ui/componentViews.js';
import { discoverWorkspace, selectWorkspaceApp } from '../dist/analyzer/workspace.js';
import { compareLiveRoutes } from '../dist/ui/liveRoutes.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

const PAGE = 'export default function Page() { return <p>x</p>; }';
const LAYOUT = 'export default function Layout({ children }) { return children; }';
const PARAMS = 'export function generateStaticParams() { return [{ id: "1" }]; }';
const GET = 'export async function GET() { return new Response("x"); }';

async function scan(t, files, next = '16.0.0') {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const all = { 'package.json': JSON.stringify({ name: 'demo', dependencies: { next } }), ...files };
  await Promise.all(Object.entries(all).map(async ([file, value]) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), value);
  }));
  return { root, snapshot: await new ProjectIndex(root, { evaluateConfig: false }).coldScan() };
}

function modes(snapshot) {
  return Object.fromEntries(snapshot.routes
    .filter((route) => route.kind === 'page' || route.kind === 'route')
    .map((route) => [path.posix.dirname(route.file).replace(/^app\/?/, ''), route.dataFetching.renderMode]));
}

// Expected values were read from the route table that `next build` prints for the same files.
const MODE_FILES = {
  'app/page.tsx': PAGE,
  'app/param/[id]/page.tsx': PAGE,
  'app/listed/[id]/page.tsx': `${PARAMS} ${PAGE}`,
  'app/listed-above/[id]/layout.tsx': `${PARAMS} ${LAYOUT}`,
  'app/listed-above/[id]/sub/page.tsx': PAGE,
  'app/listed-above/[id]/[deeper]/page.tsx': PAGE,
  'app/timed/[id]/page.tsx': `export const revalidate = 60; ${PAGE}`,
  'app/pinned/[id]/page.tsx': `export const dynamic = "force-static"; ${PAGE}`,
  'app/cookie-layout/layout.tsx': 'import { cookies } from "next/headers"; export default async function L({ children }) { await cookies(); return children; }',
  'app/cookie-layout/page.tsx': PAGE,
  'app/forced-layout/layout.tsx': `export const dynamic = "force-dynamic"; ${LAYOUT}`,
  'app/forced-layout/page.tsx': `export const dynamic = "force-static"; ${PAGE}`,
  'app/timed-layout/layout.tsx': `export const revalidate = 30; ${LAYOUT}`,
  'app/timed-layout/page.tsx': PAGE,
  'app/search/page.tsx': 'export default async function Page({ searchParams }) { return <p>{(await searchParams).q}</p>; }',
  'app/search-props/page.tsx': 'export default async function Page(props) { return <p>{(await props.searchParams).q}</p>; }',
  'app/connection/page.tsx': 'import { connection } from "next/server"; export default async function Page() { await connection(); return null; }',
  'app/get/route.ts': GET,
  'app/get-pinned/route.ts': `export const dynamic = "force-static"; ${GET}`,
  'app/get-timed/route.ts': `export const revalidate = 60; ${GET}`,
  'app/get-listed/[id]/route.ts': `${PARAMS} ${GET}`,
  'app/get-and-post/route.ts': `export const dynamic = "force-static"; ${GET} ${GET.replace('GET', 'POST')}`,
  'app/post/route.ts': GET.replace('GET', 'POST'),
};

test('render modes match the route table from next build', async (t) => {
  const expected = {
    '': 'static',
    'param/[id]': 'dynamic',
    'listed/[id]': 'static',
    'listed-above/[id]/sub': 'static',
    'listed-above/[id]/[deeper]': 'dynamic',
    'timed/[id]': 'dynamic',
    'pinned/[id]': 'static',
    'cookie-layout': 'dynamic',
    'forced-layout': 'dynamic',
    'timed-layout': 'isr',
    search: 'dynamic',
    'search-props': 'dynamic',
    connection: 'dynamic',
    get: 'dynamic',
    'get-pinned': 'static',
    'get-timed': 'isr',
    'get-listed/[id]': 'static',
    'get-and-post': 'dynamic',
    post: 'dynamic',
  };
  const { snapshot } = await scan(t, MODE_FILES);
  assert.deepEqual(modes(snapshot), expected);
  const param = snapshot.pages.find((page) => page.overview.file === 'app/param/[id]/page.tsx');
  assert.match(param.explanations.join(' '), /no generateStaticParams/);

  // GET handlers were cached by default before Next.js 15.
  const older = await scan(t, MODE_FILES, '14.2.0');
  assert.deepEqual(modes(older.snapshot), { ...expected, get: 'static' });
});

test('basePath is read from source and prefixes try requests', async (t) => {
  const { snapshot } = await scan(t, {
    'next.config.mjs': 'export default { basePath: "/shop" };',
    'app/api/items/route.ts': GET,
  });
  assert.equal(snapshot.nextConfig.basePath, '/shop');
  const draft = buildTryDraft(snapshot.apiEndpoints[0], emptyTryValues(), snapshot.nextConfig.basePath);
  assert.equal(draft.path, '/shop/api/items');
  assert.equal(buildTryDraft(snapshot.apiEndpoints[0], emptyTryValues()).path, '/api/items');
});

test('live comparison confirms intercepting routes, %5F segments, and metadata files', async (t) => {
  const { snapshot } = await scan(t, {
    'app/%5Funder/page.tsx': PAGE,
    'app/photo/[id]/page.tsx': PAGE,
    'app/robots.ts': 'export default function robots() { return { rules: [] }; }',
    'app/sitemap.ts': 'export default function sitemap() { return []; }',
    'app/@modal/(.)photo/[id]/page.tsx': PAGE,
  });
  const rows = compareLiveRoutes(snapshot, { appRouter: ['/_under', '/photo/[id]', '/(.)photo/[id]', '/robots.txt', '/sitemap.xml'], pagesRouter: [] });
  assert.deepEqual(rows.map((row) => [row.path, row.status]), [['/_under', 'confirmed'], ['/photo/:id', 'confirmed'], ['/robots.txt', 'confirmed'], ['/sitemap.xml', 'confirmed']]);
});

test('hooks inside memo and forwardRef keep the component name', () => {
  const facts = parseSource('card.tsx', `
    import { forwardRef, memo, useRef, useState } from 'react';
    export const Card = memo(forwardRef((props, ref) => { useRef(null); return <p />; }));
    export const Row = memo(function (props) { useState(0); return <p />; });
  `);
  assert.deepEqual(facts.hookCalls.map((call) => [call.name, call.component]), [['useRef', 'Card'], ['useState', 'Row']]);
});

test('cli mistakes print one message, exit 1, and do not hang', async (t) => {
  const { root } = await scan(t, { 'app/page.tsx': PAGE, 'broken.json': 'nope' });
  const run = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [cli, ...args], { timeout: 10_000, env: { ...process.env, NEXTDEVTOOL_DEBUG: '' } }, (error, stdout, stderr) => {
      resolve({ code: error?.code, killed: error?.killed, stderr });
    });
  });
  const cases = [
    [[path.join(root, 'missing')], /Folder not found/],
    [[path.join(root, 'app')], /No package\.json found[^]*Run nextdevtool there/],
    [[root, '--app', 'nope'], /No Next\.js app matches nope/],
    [[root, '--target', 'ftp://x'], /must use http or https/],
    [[root, '--diff', path.join(root, 'none.json')], /Snapshot file not found/],
    [[root, '--diff', path.join(root, 'broken.json')], /not valid JSON/],
  ];
  await Promise.all(cases.map(async ([args, message]) => {
    const result = await run(...args);
    assert.equal(result.killed, false, args.join(' '));
    assert.equal(result.code, 1);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  }));
});

test('a request API behind helpers makes the pages under a layout dynamic', async (t) => {
  const { snapshot } = await scan(t, {
    'app/(app)/layout.tsx': 'import { getUser } from "../../lib"; export default async function Layout({ children }) { await getUser(); return children; }',
    'app/(app)/home/page.tsx': PAGE,
    // Importing a server action does not run it while rendering.
    'app/form/page.tsx': 'import { save } from "../../lib/session"; export default function Page() { return <form action={save} />; }',
    'app/nav/page.tsx': 'import { Nav } from "../../ui/nav"; export default function Page() { return <Nav />; }',
    'app/client/page.tsx': 'import { Menu } from "../../ui/menu"; export default function Page() { return <Menu />; }',
    'lib/index.ts': 'export * from "./session";',
    'lib/session.ts': `
      import { cache } from 'react';
      import { cookies } from 'next/headers';
      const read = async () => (await cookies()).get('sid');
      export const getUser = cache(async () => read());
      export async function save() { 'use server'; await read(); }
    `,
    'ui/nav.tsx': 'import * as session from "../lib/session"; export async function Nav() { const user = await session.getUser(); return <p>{user}</p>; }',
    'ui/menu.tsx': '"use client"; import { save } from "../lib/session"; export function Menu() { save(); return <p />; }',
  });
  assert.deepEqual(modes(snapshot), { '(app)/home': 'dynamic', form: 'static', nav: 'dynamic', client: 'static' });
  const home = snapshot.routes.find((route) => route.file === 'app/(app)/home/page.tsx');
  assert.equal(home.dataFetching.reason, 'The layout app/(app)/layout.tsx reaches cookies() in lib/session.ts, so it renders on each request.');
});

async function selectIn(t, pkg, files = {}, folder = '') {
  const { root } = await scan(t, { ...files, 'package.json': JSON.stringify(pkg) });
  const directory = path.join(root, folder);
  return selectWorkspaceApp(await discoverWorkspace(directory), directory);
}

test('projects that are not Next.js are rejected with a clear message', async (t) => {
  const page = { 'app/page.tsx': PAGE };
  const rejected = [
    [{ name: 'remix', dependencies: { '@remix-run/react': '2' } }, page, /looks like a Remix project/],
    [{ name: 'nuxt', dependencies: { nuxt: '3' } }, { 'pages/index.vue': '' }, /looks like a Nuxt project/],
    [{ name: 'expo', dependencies: { expo: '52' }, scripts: { start: 'expo start' } }, page, /looks like an Expo project/],
    [{ name: 'vite', devDependencies: { vite: '7' } }, {}, /looks like a Vite project/],
    [{ name: 'api', dependencies: { express: '5' } }, {}, /No Next\.js app found.*\n.*only works with Next\.js projects/],
    // A library that supports Next.js and publishes a prerelease is not an app.
    [{ name: 'lib', devDependencies: { next: '16' }, peerDependencies: { next: '16' }, scripts: { release: 'npm publish --tag next' } }, {}, /No Next\.js app found/],
    [{ name: 'mono', workspaces: ['packages/*'] }, { 'packages/a/package.json': '{"name":"a"}' }, /or its 1 workspace package\./],
  ];
  for (const [pkg, files, message] of rejected) await assert.rejects(selectIn(t, pkg, files), message, pkg.name);

  const accepted = [
    [{ dependencies: { next: '16' } }, {}],
    [{ devDependencies: { next: '16' } }, page],
    [{ scripts: { dev: 'PORT=3001 next dev --turbo' } }, {}],
    [{}, { 'next.config.ts': 'export default {};' }],
  ];
  for (const [pkg, files] of accepted) assert.equal((await selectIn(t, pkg, files)).isNextApp, true);
  // Dependencies kept in the folder above.
  assert.equal((await selectIn(t, { dependencies: { next: '16' } }, { 'web/package.json': '{"name":"web"}', 'web/app/page.tsx': PAGE }, 'web')).name, 'web');
});

test('components are listed by their exported names', async (t) => {
  const { snapshot } = await scan(t, {
    'components/user-card.tsx': 'export function CardTitle() { return <h1 />; } export function UserCard() { return <p />; } export const SIZE_MAP = { a: 1 };',
    'components/nav.tsx': 'import { memo } from "react"; function MainNav() { return <nav />; } export default memo(MainNav);',
    'components/dialog.tsx': 'import * as D from "@radix-ui/react-dialog"; const Dialog = D.Root; const DialogContent = React.forwardRef((p, r) => <D.Content ref={r} />); export { Dialog, DialogContent };',
    'components/anonymous.tsx': 'export default () => <p />;',
    'components/theme.tsx': 'export const ThemeContext = createContext(null); export function ThemeToggle() { return <button />; }',
    'components/index.ts': 'export * from "./nav";',
    'components/constants.ts': 'export const LIMIT = 3;',
    'app/page.tsx': PAGE,
  });
  const listed = Object.fromEntries(snapshot.components.map((item) => [path.posix.basename(item.file), item.names ?? item.exportedName]));
  assert.deepEqual(listed, {
    'anonymous.tsx': 'anonymous',
    'dialog.tsx': ['Dialog', 'DialogContent'],
    'nav.tsx': 'MainNav',
    'theme.tsx': 'ThemeToggle',
    'user-card.tsx': ['UserCard', 'CardTitle'],
  });
  assert.equal(filterComponents(snapshot.components, 'all', 'cardtitle').length, 1);
  assert.equal(otherNames({ names: ['A', 'B', 'C', 'D', 'E'] }), 'B, C, D +1 more');
  assert.equal(otherNames({}), '');
});

test('--evaluate-config without an installed Next.js still reads literals', async (t) => {
  const { root } = await scan(t, { 'app/page.tsx': PAGE, 'next.config.mjs': 'export default { basePath: "/docs" };' });
  const snapshot = await new ProjectIndex(root, { evaluateConfig: true }).coldScan();
  assert.equal(snapshot.nextConfig.evaluation, 'unavailable');
  assert.equal(snapshot.nextConfig.basePath, '/docs');
});
