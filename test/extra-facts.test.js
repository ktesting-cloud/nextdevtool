import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { buildOverview } from '../dist/ui/overview.js';
import { segmentConfigRows } from '../dist/ui/routes.js';
import { visibleCacheColumns } from '../dist/ui/dataFetching.js';

function lineOf(source, snippet) {
  const index = source.indexOf(snippet);
  assert.notEqual(index, -1, snippet);
  return source.slice(0, index).split('\n').length;
}

const privateSource = [
  "import { cacheLife, cacheTag as tag } from 'next/cache';",
  '',
  'export async function privateProduct(id) {',
  "  'use cache: private';",
  "  cacheLife('hours');",
  "  tag('product', id);",
  '  return id;',
  '}',
  '',
  'export async function customOnly() {',
  "  'use cache: custom';",
  '  return 1;',
  '}',
  '',
].join('\n');

const remoteSource = [
  'const scale = 2;',
  '',
  'export async function remoteMenu() {',
  "  'use cache: remote';",
  '  cacheLife({ stale: 1, revalidate: scale, expire: 3 });',
  '  return 1;',
  '}',
  '',
].join('\n');

const plainSource = [
  'export async function plain(profile, tag) {',
  '  cacheLife(profile);',
  '  cacheTag(tag);',
  '  return profile;',
  '}',
  '',
].join('\n');

const moduleSource = [
  "'use cache';",
  '',
  'const tag = "runtime";',
  '',
  'export async function moduleCached() {',
  "  await fetch('/api/cached', { next: { tags: ['menu', tag] } });",
  '  return 1;',
  '}',
  '',
].join('\n');

const layoutSource = [
  'export const maxDuration = 15;',
  'export const dynamicParams = false;',
  'export default function Layout({ children }) {',
  '  return children;',
  '}',
  '',
].join('\n');

const pageSource = [
  'const timeout = 30;',
  '',
  "export const ensureStatic = 'shell';",
  "export const instant = { level: 'warning' };",
  "export const prefetch = 'partial';",
  'export const maxDuration = timeout;',
  'export default function Page() {',
  '  return null;',
  '}',
  '',
].join('\n');

const routeSource = [
  'export const maxDuration = 5;',
  'export function GET() {',
  "  return new Response('ok');",
  '}',
  '',
].join('\n');

const iconSource = [
  "export const contentType = 'image/png';",
  'export const size = { width: 32, height: 32 };',
  "export const alt = 'Mark';",
  'export function generateImageMetadata() {',
  '  return [];',
  '}',
  'export default function Icon() {',
  '  return null;',
  '}',
  '',
].join('\n');

const sitemapSource = [
  'export function generateSitemaps() {',
  '  return [{ id: 0 }];',
  '}',
  'export default function sitemap() {',
  '  return [];',
  '}',
  '',
].join('\n');

const configSource = [
  'const host = process.env.CDN;',
  'const nextConfig = {',
  '  cacheComponents: true,',
  '  partialPrefetching: false,',
  '  images: {',
  '    remotePatterns: [',
  "      { protocol: 'https', hostname: 'cdn.example.com', pathname: '/img/**' },",
  "      { hostname: host, pathname: '/a/**' },",
  "      { port: '443' },",
  '    ],',
  '  },',
  '};',
  'export default nextConfig;',
  '',
].join('\n');

const computedConfig = [
  'const enabled = process.env.CACHE === "1";',
  'const nextConfig = { cacheComponents: enabled, partialPrefetching: enabled };',
  'export default nextConfig;',
  '',
].join('\n');

async function writeProject(root) {
  await mkdir(path.join(root, 'app', 'shop'), { recursive: true });
  await mkdir(path.join(root, 'lib'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'facts-fixture', dependencies: { next: '16.0.1' } }));
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx: 'preserve' } }));
  await writeFile(path.join(root, 'next.config.ts'), configSource);
  await writeFile(path.join(root, 'app', 'layout.tsx'), layoutSource);
  await writeFile(path.join(root, 'app', 'shop', 'page.tsx'), pageSource);
  await writeFile(path.join(root, 'app', 'shop', 'route.ts'), routeSource);
  await writeFile(path.join(root, 'app', 'icon.tsx'), iconSource);
  await writeFile(path.join(root, 'app', 'opengraph-image.alt.txt'), 'Shop photo\n');
  await writeFile(path.join(root, 'app', 'sitemap.ts'), sitemapSource);
  await writeFile(path.join(root, 'app', 'robots.txt'), 'User-agent: *\n');
  await writeFile(path.join(root, 'app', 'shop', 'apple-icon.png'), 'png');
  await writeFile(path.join(root, 'lib', 'private.ts'), privateSource);
  await writeFile(path.join(root, 'lib', 'remote.ts'), remoteSource);
  await writeFile(path.join(root, 'lib', 'plain.ts'), plainSource);
  await writeFile(path.join(root, 'lib', 'module.ts'), moduleSource);
}

test('cache directives, lifetimes, tags, and a fetch-free cached function are literal facts', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-facts-'));
  try {
    await writeProject(root);
    const snapshot = await new ProjectIndex(root).coldScan();
    const rows = snapshot.dataFetching.cacheFunctions;
    const byName = (name) => rows.find((row) => row.name === name);

    const privateRow = byName('privateProduct');
    assert.equal(privateRow.file, 'lib/private.ts');
    assert.equal(privateRow.line, lineOf(privateSource, "'use cache: private'"));
    assert.equal(privateRow.directive, 'use cache: private');
    assert.equal(privateRow.cacheLife, 'hours');
    assert.equal(privateRow.cacheTag, 'product');
    assert.equal(snapshot.dataFetching.calls.some((call) => call.file === 'lib/private.ts'), false);

    const remoteRow = byName('remoteMenu');
    assert.equal(remoteRow.directive, 'use cache: remote');
    assert.equal(remoteRow.cacheLife, 'stale: 1, expire: 3');
    assert.equal(Object.hasOwn(remoteRow, 'cacheTag'), false);

    const moduleRow = byName('moduleCached');
    assert.equal(moduleRow.directive, 'use cache');
    const cachedFetch = snapshot.dataFetching.calls.find((call) => call.url === '/api/cached');
    assert.deepEqual(cachedFetch.tags, ['menu']);
    assert.equal(cachedFetch.cache.includes('use cache'), true);

    assert.equal(rows.some((row) => row.name === 'customOnly' || row.name === 'plain'), false);
    assert.equal(rows.some((row) => row.file === 'lib/plain.ts'), false);
    assert.equal(rows.some((row) => row.directive === 'use cache: custom'), false);

    assert.deepEqual(
      visibleCacheColumns([{ file: 'a.ts', line: 1, directive: 'use cache' }]),
      ['file', 'line', 'directive'],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('overview reads cacheComponents and partialPrefetching only as boolean literals', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-config-'));
  const computed = await mkdtemp(path.join(tmpdir(), 'nextdevtool-config-computed-'));
  try {
    await writeProject(root);
    const snapshot = await new ProjectIndex(root).coldScan();
    assert.equal(snapshot.nextConfig.cacheComponents, true);
    assert.equal(snapshot.nextConfig.partialPrefetching, false);
    const overview = buildOverview(snapshot, null);
    assert.equal(overview.config.find((row) => row.label === 'cacheComponents').value, 'true');
    assert.equal(overview.config.find((row) => row.label === 'partialPrefetching').value, 'false');

    await mkdir(path.join(computed, 'app'), { recursive: true });
    await writeFile(path.join(computed, 'package.json'), JSON.stringify({ name: 'computed-config', dependencies: { next: '16.0.1' } }));
    await writeFile(path.join(computed, 'app', 'page.tsx'), 'export default function Page() { return null; }\n');
    await writeFile(path.join(computed, 'next.config.ts'), computedConfig);
    const computedSnapshot = await new ProjectIndex(computed).coldScan();
    assert.equal(Object.hasOwn(computedSnapshot.nextConfig, 'cacheComponents'), false);
    assert.equal(Object.hasOwn(computedSnapshot.nextConfig, 'partialPrefetching'), false);
    const computedOverview = buildOverview(computedSnapshot, null);
    assert.equal(computedOverview.config.some((row) => row.label === 'cacheComponents' || row.label === 'partialPrefetching'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(computed, { recursive: true, force: true });
  }
});

test('pages and layouts keep literal segment config and route handlers do not', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-segment-'));
  try {
    await writeProject(root);
    const snapshot = await new ProjectIndex(root).coldScan();
    const layout = snapshot.routes.find((route) => route.file === 'app/layout.tsx');
    const page = snapshot.routes.find((route) => route.file === 'app/shop/page.tsx');
    const handler = snapshot.routes.find((route) => route.file === 'app/shop/route.ts');

    assert.deepEqual(layout.segmentConfig, { dynamicParams: false, maxDuration: 15 });
    assert.deepEqual(page.segmentConfig, { ensureStatic: 'shell', instant: { level: 'warning' }, prefetch: 'partial' });
    assert.equal(Object.hasOwn(page.segmentConfig, 'maxDuration'), false);
    assert.equal(Object.hasOwn(handler, 'segmentConfig'), false);
    assert.deepEqual(
      segmentConfigRows(page.segmentConfig).map((row) => `${row.label}=${row.value}`),
      ['ensureStatic=shell', 'instant=level: warning', 'prefetch=partial'],
    );
    assert.deepEqual(segmentConfigRows(undefined), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('app metadata files and literal remotePatterns are listed, and non-literals are omitted', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-meta-'));
  try {
    await writeProject(root);
    const snapshot = await new ProjectIndex(root).coldScan();
    const metadata = snapshot.assets.appMetadata;
    const icon = metadata.find((file) => file.file === 'app/icon.tsx');
    const alt = metadata.find((file) => file.file === 'app/opengraph-image.alt.txt');
    const sitemap = metadata.find((file) => file.file === 'app/sitemap.ts');
    const robots = metadata.find((file) => file.file === 'app/robots.txt');
    const apple = metadata.find((file) => file.file === 'app/shop/apple-icon.png');

    assert.equal(icon.kind, 'icon');
    assert.equal(icon.form, 'code');
    assert.equal(icon.segment, '/');
    assert.equal(icon.contentType, 'image/png');
    assert.deepEqual(icon.size, { width: 32, height: 32 });
    assert.equal(icon.alt, 'Mark');
    assert.equal(icon.generateImageMetadata, true);
    assert.equal(Object.hasOwn(icon, 'generateSitemaps'), false);

    assert.equal(alt.kind, 'opengraph-image');
    assert.equal(alt.form, 'static');
    assert.equal(alt.alt, 'Shop photo');

    assert.equal(sitemap.kind, 'sitemap');
    assert.equal(sitemap.form, 'code');
    assert.equal(sitemap.generateSitemaps, true);

    assert.equal(robots.kind, 'robots');
    assert.equal(robots.form, 'static');
    assert.equal(Object.hasOwn(robots, 'alt'), false);

    assert.equal(apple.kind, 'apple-icon');
    assert.equal(apple.form, 'static');
    assert.equal(apple.segment, '/shop');

    assert.deepEqual(snapshot.assets.remotePatterns, [
      { protocol: 'https', hostname: 'cdn.example.com', pathname: '/img/**' },
      { pathname: '/a/**' },
    ]);
    const overview = buildOverview(snapshot, null);
    assert.match(overview.assets.find((row) => row.label === 'App metadata list').value, /app\/icon\.tsx/);
    assert.match(overview.assets.find((row) => row.label === 'Remote patterns').value, /cdn\.example\.com/);
    assert.doesNotMatch(overview.assets.find((row) => row.label === 'Remote patterns').value, /443/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
