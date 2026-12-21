import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { parseSource } from '../dist/analyzer/sourceFacts.js';
import { discoverWorkspace } from '../dist/analyzer/workspace.js';
import { buildOverview } from '../dist/ui/overview.js';
import { DASHBOARD_SECTIONS, sectionCount } from '../dist/ui/sections.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

async function writeTree(root, files) {
  await Promise.all(
    Object.entries(files).map(async ([file, value]) => {
      const absolute = path.join(root, file);
      await mkdir(path.dirname(absolute), { recursive: true });
      await writeFile(absolute, typeof value === 'string' ? value : JSON.stringify(value));
    }),
  );
}

async function fixture(t, prefix, files) {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeTree(root, files);
  return root;
}

test('shared libraries that only list next as a dev or peer dependency are not apps', async (t) => {
  const root = await fixture(t, 'nextdevtool-libs-', {
    'package.json': { name: 'mono', workspaces: ['apps/*', 'packages/*'] },
    'apps/web/package.json': { name: 'web', dependencies: { next: '16', '@mono/ui': 'workspace:*' } },
    'apps/web/app/page.tsx': 'import { Button } from "@mono/ui"; export default function Home() { return <Button />; }',
    // Built with tsup: exports point at dist/, which does not exist in a fresh checkout.
    'packages/ui/package.json': {
      name: '@mono/ui',
      devDependencies: { next: '16' },
      peerDependencies: { next: '16' },
      exports: { '.': { import: './dist/index.mjs', require: './dist/index.js' } },
    },
    'packages/ui/src/index.ts': 'export { Button } from "./button";',
    'packages/ui/src/button.tsx': '"use client"; export function Button() { return <button />; }',
    'packages/docs/package.json': { name: 'docs', devDependencies: { next: '16' } },
    'packages/docs/app/page.tsx': 'export default function Docs() { return null; }',
  });

  const workspace = await discoverWorkspace(root);
  assert.deepEqual(workspace.apps.map((app) => app.relativePath), ['apps/web', 'packages/docs']);

  const snapshot = await new ProjectIndex(path.join(root, 'apps/web'), { workspace }).coldScan();
  assert.deepEqual(snapshot.workspace.sharedPackages, ['@mono/ui']);
  const button = snapshot.components.find((component) => component.file.endsWith('packages/ui/src/button.tsx'));
  assert.ok(button, 'button from the shared ui source is listed');
  assert.equal(button.renderKind, 'client');
});

test('components outside components/ folders are found, helpers and hooks are not listed', async (t) => {
  const root = await fixture(t, 'nextdevtool-components-', {
    'package.json': { name: 'app', dependencies: { next: '16' } },
    'app/page.tsx': [
      'import { Card } from "../ui/card";',
      'import Hero from "../features/hero";',
      'export default function Home() { return <><Card /><Hero /></>; }',
    ].join('\n'),
    'app/dashboard/page-client.tsx': '"use client"; export function DashboardClient() { return <div />; }',
    'app/dashboard/page.tsx': 'import { DashboardClient } from "./page-client"; export default function Page() { return <DashboardClient />; }',
    'ui/card.tsx': [
      '"use client";',
      'import { useToggle } from "../lib/use-toggle";',
      'import { cn } from "../lib/cn";',
      'export function Card() { const [on] = useToggle(); return <div className={cn(on)} />; }',
    ].join('\n'),
    'features/hero.jsx': 'export default function Hero() { return <section />; }',
    'lib/cn.ts': 'export function cn(...values) { return values.join(" "); }',
    'lib/use-toggle.ts': 'import { useState } from "react"; export function useToggle() { return useState(false); }',
    'lib/render.tsx': 'export function renderToString() { return <p />; }',
  });

  const snapshot = await new ProjectIndex(root).coldScan();
  assert.deepEqual(
    snapshot.components.map((component) => component.file).sort(),
    ['app/dashboard/page-client.tsx', 'features/hero.jsx', 'ui/card.tsx'],
  );
  assert.deepEqual(snapshot.componentRuntimeSummary, { client: 2, server: 1 });
  const kinds = Object.fromEntries(snapshot.componentGraph.nodes.map((node) => [node.file, node.kind]));
  assert.equal(kinds['lib/use-toggle.ts'], 'hook');
  assert.equal(kinds['lib/cn.ts'], 'utility');
});

test('query params read from new URL(request.url) are detected', () => {
  const source = [
    'export async function GET(request: Request) {',
    "  const name = new URL(request.url).searchParams.get('name');",
    '  const params = new URL(request.url).searchParams;',
    "  params.get('page');",
    '  const { searchParams } = new URL(request.url);',
    "  searchParams.getAll('tag');",
    "  new URL('https://example.com').searchParams.get('outbound');",
    '  return Response.json({ name });',
    '}',
  ].join('\n');
  const [handler] = parseSource('/project/app/api/search/route.ts', source).apiHandlers;
  assert.deepEqual(
    handler.inputs.map((input) => `${input.source}:${input.name}`),
    ['query:name', 'query:page', 'query:tag'],
  );
});

test('type-only code is ignored and runtime facts inside TypeScript expressions are kept', () => {
  const source = [
    "type Env = { url: typeof process.env.TYPE_ONLY };",
    'interface Props { logo: "/type-logo.png" }',
    'const config = { key: process.env.REAL_KEY } satisfies Record<string, unknown>;',
    'export const value = (process.env.CAST_KEY as string)!;',
  ].join('\n');
  const facts = parseSource('/project/lib/env.ts', source);
  assert.deepEqual(facts.envReads.map((read) => read.name), ['REAL_KEY', 'CAST_KEY']);
  assert.equal(facts.hasJsx, false);
});

test('sidebar and overview counts come from one place', async (t) => {
  const root = await fixture(t, 'nextdevtool-counts-', {
    'package.json': { name: 'app', dependencies: { next: '16' } },
    'app/layout.tsx': 'export default function Layout({ children }) { return children; }',
    'app/page.tsx': 'export default function Home() { return null; }',
    'app/api/ping/route.ts': 'export function GET() { return Response.json({}); }',
    'app/icon.png': 'png',
    'public/logo.svg': '<svg />',
  });
  const snapshot = await new ProjectIndex(root).coldScan();
  assert.equal(sectionCount(snapshot, 'pages'), snapshot.pages.length);
  assert.notEqual(snapshot.pages.length, snapshot.routes.length);
  assert.equal(sectionCount(snapshot, 'assets'), 2);

  const overview = buildOverview(snapshot, null);
  for (const row of overview.inventory) {
    if (!row.section) continue;
    assert.equal(row.count, String(sectionCount(snapshot, row.section) ?? 0), row.section);
  }
  assert.ok(DASHBOARD_SECTIONS.length > 0);
});

test('the dashboard caps component route lists while JSON keeps every route', async (t) => {
  const files = {
    'package.json': { name: 'app', dependencies: { next: '16' } },
    'components/Button.tsx': 'export function Button() { return <button />; }',
  };
  for (let index = 0; index < 25; index += 1) {
    files[`app/p${index}/page.tsx`] = 'import { Button } from "../../components/Button"; export default function P() { return <Button />; }';
  }
  const root = await fixture(t, 'nextdevtool-cap-', files);
  const buttonIn = (snapshot) => snapshot.componentGraph.nodes.find((node) => node.file === 'components/Button.tsx');

  const full = buttonIn(await new ProjectIndex(root).coldScan());
  assert.equal(full.renderedBy.length, 25);
  assert.equal(Object.hasOwn(full, 'renderedByTotal'), false);

  const capped = buttonIn(await new ProjectIndex(root, { renderedByLimit: 10 }).coldScan());
  assert.equal(capped.renderedBy.length, 10);
  assert.equal(capped.renderedByTotal, 25);
  assert.deepEqual(capped.renderedBy, full.renderedBy.slice(0, 10));

  const { stdout } = await exec(process.execPath, [cli, root, '--json']);
  assert.equal(buttonIn(JSON.parse(stdout)).renderedBy.length, 25);
});
