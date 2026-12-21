import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { formatDataCall } from '../dist/ui/boundary.js';
import { componentPage, componentRelationships, filterComponents } from '../dist/ui/componentViews.js';

test('large component lists and relationship results stay readable through paged views', () => {
  const components = Array.from({ length: 316 }, (_, index) => ({
    id: `node-${index}`,
    exportedName: `Component${String(index).padStart(3, '0')}`,
    file: `components/${index}.tsx`,
    boundary: index % 2 ? 'client' : 'server',
  }));
  const byId = new Map(components.map((node) => [node.id, node]));
  const focus = {
    id: 'focus',
    dependencies: ['node-0', 'node-0', 'missing', 'focus'],
    dependents: components.map((node) => node.id),
  };
  const rows = componentRelationships(focus, byId);
  assert.equal(rows.length, 317);
  assert.deepEqual(rows.slice(0, 2).map(({ direction, node }) => [direction, node.id]), [
    ['imports', 'node-0'], ['importers', 'node-0'],
  ]);
  assert.equal(componentPage(rows, 1, 20).items.length, 20);
  assert.equal(componentPage(rows, 100, 20).items.at(-1).node.id, 'node-315');
  assert.equal(componentPage(components, 1, 40).items.length, 40);
  assert.deepEqual(filterComponents(components, 'client', 'components/315.tsx').map((node) => node.id), ['node-315']);
});

async function makeProject() {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-graph-'));
  await mkdir(path.join(root, 'src', 'components'), { recursive: true });
  await mkdir(path.join(root, 'src', 'lib'), { recursive: true });
  await mkdir(path.join(root, 'app', 'shop', '[id]'), { recursive: true });
  await mkdir(path.join(root, 'pages'), { recursive: true });
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'graph-fixture', dependencies: { next: '16.0.1' } }, null, 2),
  );
  await writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { jsx: 'preserve' } }, null, 2),
  );
  await writeFile(
    path.join(root, 'src', 'components', 'SiteHeader.tsx'),
    [
      "'use client';",
      "import { useMemo, useState } from 'react';",
      "import useSWR from 'swr';",
      'export function SiteHeader(props) {',
      '  const [open, setOpen] = useState(false);',
      '  const label = useMemo(() => String(open), [open]);',
      "  useSWR('/api/search');",
      '  useSWR(props.query);',
      '  return label;',
      '}',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'src', 'components', 'Price.tsx'),
    ["export async function Price() {", "  'use cache';", '  return null;', '}', ''].join('\n'),
  );
  await writeFile(
    path.join(root, 'src', 'components', 'ProductCard.tsx'),
    [
      "import { Price } from './Price';",
      'export async function ProductCard(props) {',
      "  const endpoint = '/api/products/' + props.id;",
      "  await fetch('/api/products');",
      '  await fetch(endpoint);',
      '  await fetch(`${props.base}/items`);',
      '  return <Price />;',
      '}',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'src', 'components', 'Catalog.tsx'),
    [
      "'use client';",
      'export function Catalog(props) {',
      "  useQuery({ queryKey: ['/api/catalog', props.id] });",
      "  useQuery({ queryKey: ['/api/catalog'] });",
      '  useQuery({ queryFn: async () => [] });',
      '  return null;',
      '}',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'src', 'components', 'LegacyBanner.tsx'),
    [
      "import { headers } from 'next/headers';",
      'export function LegacyBanner() {',
      '  headers();',
      '  return null;',
      '}',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'src', 'components', 'Quiet.tsx'),
    'export function Quiet() { return null; }\n',
  );
  await writeFile(
    path.join(root, 'src', 'components', 'Mixed.tsx'),
    ["'use client';", 'export function Mixed() {', "  'use cache';", '  return null;', '}', ''].join('\n'),
  );
  await writeFile(
    path.join(root, 'src', 'lib', 'preview.tsx'),
    ["import { Quiet } from '../components/Quiet';", 'export function preview() { return <Quiet />; }', ''].join('\n'),
  );
  await writeFile(
    path.join(root, 'app', 'layout.tsx'),
    [
      "import { SiteHeader } from '../src/components/SiteHeader';",
      'export default function RootLayout({ children }) {',
      '  return <html><body>{children}<SiteHeader query="" /></body></html>;',
      '}',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'app', 'shop', 'page.tsx'),
    [
      "import { ProductCard } from '../../src/components/ProductCard';",
      'export default function Page() { return <ProductCard id="1" />; }',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'app', 'shop', '[id]', 'page.tsx'),
    [
      "import { ProductCard } from '../../../src/components/ProductCard';",
      'export default function Page() { return <ProductCard id="1" />; }',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'pages', 'legacy.tsx'),
    [
      "import { LegacyBanner } from '../src/components/LegacyBanner';",
      'export default function Legacy() { return <LegacyBanner />; }',
      '',
    ].join('\n'),
  );
  return root;
}

function byFile(items, file) {
  return items.find((item) => item.file === file);
}

test('dynamic data-call urls stay Dynamic and missing urls are omitted', () => {
  assert.equal(formatDataCall({ label: 'fetch GET', line: 4, url: '/api/products' }), 'fetch GET /api/products');
  assert.equal(formatDataCall({ label: 'fetch GET', line: 5, url: null }), 'fetch GET Dynamic');
  assert.equal(formatDataCall({ label: 'headers()', line: 2 }), 'headers()');
  assert.equal(formatDataCall({ label: 'headers()', line: 2 }).includes('Dynamic'), false);
});

test('component graph records boundary, imports, hooks, data calls, and rendering routes', async () => {
  const root = await makeProject();
  try {
    const snapshot = await new ProjectIndex(root).coldScan();
    const nodes = snapshot.componentGraph.nodes;
    const header = byFile(nodes, 'src/components/SiteHeader.tsx');
    const price = byFile(nodes, 'src/components/Price.tsx');
    const card = byFile(nodes, 'src/components/ProductCard.tsx');
    const catalog = byFile(nodes, 'src/components/Catalog.tsx');
    const banner = byFile(nodes, 'src/components/LegacyBanner.tsx');
    const quiet = byFile(nodes, 'src/components/Quiet.tsx');
    const mixed = byFile(nodes, 'src/components/Mixed.tsx');

    assert.equal(header.boundary, 'client');
    assert.equal(header.renderKind, 'client');
    assert.deepEqual(
      header.hooksCalled.map((hook) => hook.name),
      ['useMemo', 'useState', 'useSWR'],
    );
    assert.ok(header.hooksCalled.every((hook) => hook.line > 0));
    assert.deepEqual(
      header.dataCalls.map((call) => ({ label: call.label, url: call.url })),
      [
        { label: 'useSWR', url: '/api/search' },
        { label: 'useSWR', url: null },
      ],
    );
    assert.deepEqual(header.importedBy.map((importer) => importer.file), ['app/layout.tsx']);
    assert.deepEqual(header.renderedBy, [{ path: '/', file: 'app/layout.tsx', kind: 'layout' }]);
    assert.equal(Object.hasOwn(header, 'props'), false);
    assert.equal(Object.hasOwn(header, 'status'), false);

    assert.equal(price.boundary, 'use cache');
    assert.equal(price.renderKind, 'server');
    assert.equal(price.directives.useCache, true);
    assert.deepEqual(price.hooksCalled, []);
    assert.deepEqual(price.dataCalls, []);
    assert.deepEqual(price.importedBy.map((importer) => importer.file), ['src/components/ProductCard.tsx']);
    assert.deepEqual(
      price.renderedBy.map((route) => route.path),
      ['/shop', '/shop/:id'],
    );
    assert.ok(price.renderedBy.every((route) => route.kind === 'page'));

    assert.equal(card.boundary, 'server');
    assert.ok(card.dependencies.includes('component:src/components/Price.tsx'));
    assert.deepEqual(
      card.dataCalls.map((call) => call.url),
      ['/api/products', null, null],
    );
    assert.ok(card.dataCalls.every((call) => call.label === 'fetch GET'));
    assert.deepEqual(
      card.importedBy.map((importer) => importer.file),
      ['app/shop/[id]/page.tsx', 'app/shop/page.tsx'],
    );
    assert.deepEqual(
      card.renderedBy.map((route) => `${route.path} ${route.kind}`),
      ['/shop page', '/shop/:id page'],
    );

    assert.equal(catalog.boundary, 'client');
    assert.deepEqual(catalog.hooksCalled.map((hook) => hook.name), ['useQuery']);
    assert.equal(catalog.dataCalls.length, 3);
    assert.equal(catalog.dataCalls[0].url, null);
    assert.equal(catalog.dataCalls[1].url, '/api/catalog');
    assert.equal(Object.hasOwn(catalog.dataCalls[2], 'url'), false);
    assert.deepEqual(catalog.dataCalls.map((call) => call.label), ['useQuery', 'useQuery', 'useQuery']);
    assert.deepEqual(catalog.renderedBy, []);

    assert.deepEqual(banner.dataCalls.map((call) => call.label), ['headers()']);
    assert.equal(Object.hasOwn(banner.dataCalls[0], 'url'), false);
    assert.deepEqual(banner.hooksCalled, []);
    assert.deepEqual(banner.renderedBy, [{ path: '/legacy', file: 'pages/legacy.tsx', kind: 'page' }]);

    assert.equal(quiet.boundary, 'server');
    assert.deepEqual(quiet.hooksCalled, []);
    assert.deepEqual(quiet.dataCalls, []);
    assert.deepEqual(quiet.importedBy, [{ file: 'src/lib/preview.tsx' }]);
    assert.deepEqual(quiet.renderedBy, []);

    assert.equal(mixed.boundary, 'client');
    assert.equal(mixed.directives.useCache, true);
    assert.equal(mixed.directives.useClient, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
