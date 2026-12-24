import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { dataCallName, formatDataUrl, visibleDataColumns } from '../dist/ui/dataFetching.js';
import { visibleHookColumns } from '../dist/ui/hooks.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function lineOf(source, snippet) {
  const index = source.indexOf(snippet);
  assert.notEqual(index, -1, snippet);
  return source.slice(0, index).split('\n').length;
}

const pageSource = [
  "import { cookies, headers } from 'next/headers';",
  "import { useCart } from '../lib/useCart';",
  '',
  'export async function Shop() {',
  "  'use cache';",
  '  cookies();',
  '  headers();',
  "  await fetch('/api/products', { cache: 'force-cache', next: { revalidate: 60 } });",
  '  await fetch(endpoint, { method: \'POST\' });',
  '  return null;',
  '}',
  '',
  'export default function Page() {',
  '  useCart();',
  '  return null;',
  '}',
  '',
].join('\n');

const useCartSource = [
  "'use client';",
  "import { useState } from 'react';",
  '',
  'export function useCart() {',
  '  const [count, setCount] = useState(0);',
  '  useState(1);',
  '  return count;',
  '}',
  '',
].join('\n');

const searchSource = [
  "'use client';",
  "import useSWR from 'swr';",
  '',
  'export function Search(props) {',
  "  useSWR('/api/search');",
  '  useSWR(props.query);',
  '  return null;',
  '}',
  '',
].join('\n');

const cartViewSource = [
  'export function CartView(promise) {',
  '  return use(promise);',
  '}',
  '',
].join('\n');

const anonSource = [
  "import { useEffect } from 'react';",
  '',
  'export default function () {',
  '  useEffect(() => {}, []);',
  '  return null;',
  '}',
  '',
].join('\n');

const priceSource = [
  'export async function Price() {',
  "  await fetch('/api/price', { cache: 'no-store' });",
  '  return null;',
  '}',
  '',
].join('\n');

const cachedSource = [
  "'use cache';",
  '',
  'export async function loadMenu() {',
  "  await fetch('/api/menu');",
  '  return null;',
  '}',
  '',
].join('\n');

const nestedSource = [
  'export async function outer() {',
  "  'use cache';",
  '  async function inner() {',
  "    await fetch('/api/inner');",
  '  }',
  "  await fetch('/api/outer');",
  '  return null;',
  '}',
  '',
].join('\n');

async function makeProject() {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-hooks-'));
  await mkdir(path.join(root, 'app'), { recursive: true });
  await mkdir(path.join(root, 'components'), { recursive: true });
  await mkdir(path.join(root, 'lib'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'hooks-fixture', dependencies: { next: '16.0.1' } }));
  await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx: 'preserve' } }));
  await writeFile(path.join(root, 'app', 'page.tsx'), pageSource);
  await writeFile(path.join(root, 'lib', 'useCart.ts'), useCartSource);
  await writeFile(path.join(root, 'lib', 'cached.ts'), cachedSource);
  await writeFile(path.join(root, 'lib', 'nested.ts'), nestedSource);
  await writeFile(path.join(root, 'components', 'Search.tsx'), searchSource);
  await writeFile(path.join(root, 'components', 'CartView.tsx'), cartViewSource);
  await writeFile(path.join(root, 'components', 'Anon.tsx'), anonSource);
  await writeFile(path.join(root, 'components', 'Price.tsx'), priceSource);
  return root;
}

test('hook and data tables omit columns that would be empty', () => {
  assert.equal(dataCallName('fetch GET'), 'fetch');
  assert.equal(dataCallName('axios POST'), 'axios');
  assert.equal(dataCallName('useSWR'), 'useSWR');
  assert.equal(dataCallName('cookies()'), 'cookies()');
  assert.equal(formatDataUrl('/api/products'), '/api/products');
  assert.equal(formatDataUrl(null), 'Dynamic');

  assert.deepEqual(
    visibleHookColumns([
      { name: 'useState', file: 'a.tsx', line: 1 },
      { name: 'useCart', file: 'b.tsx', line: 2 },
    ]),
    ['name', 'file', 'line'],
  );
  assert.deepEqual(
    visibleHookColumns([{ name: 'useState', file: 'a.tsx', line: 1, component: 'Page' }]),
    ['name', 'file', 'line', 'component'],
  );
  assert.deepEqual(
    visibleDataColumns([{ call: 'cookies()', file: 'a.tsx', line: 1 }]),
    ['call', 'file', 'line'],
  );
  assert.deepEqual(
    visibleDataColumns([
      { call: 'cookies()', file: 'a.tsx', line: 1 },
      { call: 'fetch', file: 'a.tsx', line: 2, method: 'GET', url: '/api/products', cache: 'cache: "no-store"' },
    ]),
    ['call', 'file', 'line', 'method', 'url', 'cache'],
  );
  assert.deepEqual(
    visibleDataColumns([{ call: 'fetch', file: 'a.tsx', line: 2, method: 'GET', url: null }]),
    ['call', 'file', 'line', 'method', 'url'],
  );
});

test('hooks and data fetching tables use only call sites the oxc scan can name', async () => {
  const root = await makeProject();
  try {
    const snapshot = await new ProjectIndex(root).coldScan();
    const hooks = snapshot.hooks;
    const calls = snapshot.dataFetching.calls;

    assert.deepEqual(
      hooks.map((hook) => [hook.file, hook.line, hook.name, hook.component ?? null]),
      [
        ['app/page.tsx', lineOf(pageSource, 'useCart();'), 'useCart', 'Page'],
        ['components/Anon.tsx', lineOf(anonSource, 'useEffect('), 'useEffect', null],
        ['components/CartView.tsx', lineOf(cartViewSource, 'use(promise)'), 'use', 'CartView'],
        ['components/Search.tsx', lineOf(searchSource, "useSWR('/api/search')"), 'useSWR', 'Search'],
        ['components/Search.tsx', lineOf(searchSource, 'useSWR(props.query)'), 'useSWR', 'Search'],
        ['lib/useCart.ts', lineOf(useCartSource, 'useState(0)'), 'useState', 'useCart'],
        ['lib/useCart.ts', lineOf(useCartSource, 'useState(1)'), 'useState', 'useCart'],
      ],
    );
    assert.equal(Object.hasOwn(hooks.find((hook) => hook.name === 'useEffect'), 'component'), false);
    assert.ok(hooks.some((hook) => hook.name === 'useCart'));
    assert.ok(hooks.some((hook) => hook.name === 'useState' && hook.component === 'useCart'));

    const cookies = calls.find((call) => call.call === 'cookies()');
    const headers = calls.find((call) => call.call === 'headers()');
    const products = calls.find((call) => call.url === '/api/products');
    const posted = calls.find((call) => call.file === 'app/page.tsx' && call.method === 'POST');
    const price = calls.find((call) => call.url === '/api/price');
    const menu = calls.find((call) => call.url === '/api/menu');
    const inner = calls.find((call) => call.url === '/api/inner');
    const outer = calls.find((call) => call.url === '/api/outer');
    const search = calls.filter((call) => call.call === 'useSWR');

    assert.equal(cookies.file, 'app/page.tsx');
    assert.equal(cookies.line, lineOf(pageSource, 'cookies();'));
    assert.equal(Object.hasOwn(cookies, 'url'), false);
    assert.equal(Object.hasOwn(cookies, 'method'), false);
    assert.equal(cookies.cache, 'use cache');
    assert.equal(Object.hasOwn(cookies, 'status'), false);
    assert.equal(Object.hasOwn(cookies, 'timing'), false);

    assert.equal(headers.line, lineOf(pageSource, 'headers();'));
    assert.equal(Object.hasOwn(headers, 'url'), false);
    assert.equal(headers.cache, 'use cache');

    assert.equal(products.call, 'fetch');
    assert.equal(products.method, 'GET');
    assert.equal(products.line, lineOf(pageSource, "fetch('/api/products'"));
    assert.equal(products.cache, 'use cache, cache: "force-cache", revalidate: 60');

    assert.equal(posted.call, 'fetch');
    assert.equal(posted.url, null);
    assert.equal(posted.cache, 'use cache');

    assert.equal(price.method, 'GET');
    assert.equal(price.cache, 'cache: "no-store"');
    assert.equal(price.cache.includes('use cache'), false);

    assert.equal(menu.cache, 'use cache');
    assert.equal(outer.cache, 'use cache');
    assert.equal(Object.hasOwn(inner, 'cache'), false);

    assert.deepEqual(
      search.map((call) => call.url),
      ['/api/search', null],
    );
    assert.ok(search.every((call) => Object.hasOwn(call, 'method') === false));
    assert.ok(calls.every((call) => Object.hasOwn(call, 'status') === false && Object.hasOwn(call, 'timing') === false));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('hooks and data fetching panels are compact tables', async () => {
  const hooksPanel = await readFile(path.join(repoRoot, 'src/client/panels/HooksPanel.tsx'), 'utf8');
  const dataPanel = await readFile(path.join(repoRoot, 'src/client/panels/DataFetchingPanel.tsx'), 'utf8');
  assert.match(hooksPanel, /<table/);
  assert.match(hooksPanel, /visibleHookColumns/);
  assert.match(hooksPanel, /Custom hooks are in the same list/);
  assert.doesNotMatch(hooksPanel, /Status|Timing|Unavailable/);
  assert.match(dataPanel, /<table/);
  assert.match(dataPanel, /visibleDataColumns/);
  assert.match(dataPanel, /Dynamic means the source builds the URL/);
  assert.doesNotMatch(dataPanel, /Status|Timing|Unavailable/);

  const pkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '2.1.0');
});
