import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CodeTools, chooseDisplayRoot } from '../dist/mcp/codeTools.js';
import { maskSecrets } from '../dist/mcp/secrets.js';
import { fitRoute, readRequestPath } from '../dist/search/urls.js';

async function write(root, file, content) {
  const absolute = path.join(root, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

const FILES = {
  'package.json': JSON.stringify({ name: 'shop', dependencies: { next: '16.0.1' } }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./*'] } } }),
  'app/layout.tsx': "import { Shell } from '@/components/shell';\nexport default function RootLayout({ children }) { return <Shell>{children}</Shell>; }",
  'app/dashboard/page.tsx': [
    "import dynamic from 'next/dynamic';",
    "import { Card as Tile } from '@/components';",
    "import type { User } from '@/lib/types';",
    "const Chart = dynamic(() => import('@/components/chart').then((mod) => mod.Chart));",
    'export default function DashboardPage({ user }: { user: User }) {',
    '  return <main><h1>Your team&apos;s\n    numbers</h1><Tile user={user} /><Chart /></main>;',
    '}',
  ].join('\n'),
  'app/users/page.tsx': "import * as UI from '@/components';\nexport default function UsersPage() { return <UI.Card user={null} />; }",
  'app/api/users/route.ts': 'export async function GET() { return Response.json([]); }\nexport async function POST() { return Response.json({}); }',
  'app/api/users/[id]/route.ts': 'export async function GET() { return Response.json(process.env.API_SECRET); }',
  'components/index.ts': "export { default as Card } from './user-card';\nexport * from './save-button';",
  'components/shell.tsx': "export function Shell({ children }) { return <div title=\"Main area\">{children}</div>; }",
  'components/chart.tsx': "'use client';\nexport function Chart() { return <svg />; }",
  'components/user-card.tsx': [
    "'use client';",
    "import { memo, useEffect, useState } from 'react';",
    "import type { User } from '../lib/types';",
    '/** Shows one person. */',
    'function UserCard({ user }: { user: User }) {',
    '  const [name, setName] = useState(user.name);',
    '  useEffect(() => {',
    '    fetch(`/api/users/${user.id}?full=1`).then((res) => res.json()).then((data) => setName(data.name));',
    '  }, [user.id]);',
    "  const remove = async () => { await fetch(`/api/users/${user.id}`, { method: 'DELETE' }); };",
    '  return <button onClick={remove}>{name}</button>;',
    '}',
    'export default memo(UserCard);',
  ].join('\n'),
  'components/save-button.tsx': [
    "'use client';",
    "import useSWR from 'swr';",
    "import { useTranslations } from 'next-intl';",
    'export function SaveButton({ query }) {',
    "  const t = useTranslations('settings');",
    '  const { data } = useSWR(query ? `/api/users${query}` : null);',
    "  return <button placeholder=\"Pick a user\">{t('save')}{data ? 'All done' : null}</button>;",
    '}',
  ].join('\n'),
  // A different Card, which must not be mixed up with the one above.
  'components/other/card.tsx': 'export function Card() { return <i>Other card</i>; }\nexport const Pair = () => <Card />;',
  // No directive, and a server page imports this file for its constant.
  'lib/use-orders.ts': "import useSWR from 'swr';\nexport const PAGE_SIZE = 20;\nexport function useOrders() { return useSWR('/api/orders'); }",
  'app/orders/page.tsx': "import { PAGE_SIZE } from '@/lib/use-orders';\nexport default function OrdersPage() { return <p>{PAGE_SIZE}</p>; }",
  'lib/types.ts': 'export interface User { id: string; name: string }',
  'lib/server.ts': [
    'export const api = { async loadUsers() { return fetch("https://api.example.com/v1/users"); } };',
    'export function shadow(api: string) { return api; }',
    "export const total = [1, 2].reduce((sum, item) => sum + item, 0);",
  ].join('\n'),
  'messages/en.json': JSON.stringify({ settings: { save: 'Save changes' }, profile: { save: 'Store profile' } }),
};

async function setup(t, extra = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'nextdevtool-search-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all(Object.entries({ ...FILES, ...extra }).map(([file, content]) => write(root, file, content)));
  const tools = new CodeTools({ directory: root, displayRoot: root });
  /** Result lines that start with a file and line. */
  const places = (text) => text.split('\n').filter((line) => /^\S+:\d+ {2}/.test(line));
  return { root, call: (name, args = {}) => tools.call(name, args), places };
}

test('search_code puts the definition first and labels every match by role', async (t) => {
  const { call, places } = await setup(t);
  const result = await call('search_code', { query: 'UserCard' });
  assert.match(places(result)[0], /^components\/user-card\.tsx:5 {2}component UserCard · client · on \/dashboard, \/users$/);
  assert.match(result, /components\/user-card\.tsx:13 {2}usage UserCard/);

  assert.match(places(await call('search_code', { query: 'usr crd' }))[0], /component UserCard/);
  assert.match(places(await call('search_code', { query: 'user card' }))[0], /component UserCard/);
  assert.match(places(await call('search_code', { query: 'User', kind: 'type' }))[0], /^lib\/types\.ts:1 {2}type User/);
  assert.match(await call('search_code', { query: 'one person', kind: 'comment' }), /user-card\.tsx:4/);
  assert.match(places(await call('search_code', { query: 'total', kind: 'definition' }))[0], /variable total/);
  assert.match(await call('search_code', { query: 'zzqqxx' }), /^No matches/);
});

test('search_code finds screen text, also when JSX splits it or a translation file holds it', async (t) => {
  const { call, places } = await setup(t);
  assert.match(places(await call('search_code', { query: "team's numbers", kind: 'text' }))[0], /^app\/dashboard\/page\.tsx:6 .*in DashboardPage.*on \/dashboard/);
  assert.match(await call('search_code', { query: 'pick a user', kind: 'text' }), /save-button\.tsx:7 {2}text \(placeholder prop\)/);
  assert.match(await call('search_code', { query: 'all done', kind: 'text' }), /save-button\.tsx:7/);

  const saved = await call('search_code', { query: 'save changes' });
  assert.match(places(saved)[0], /^components\/save-button\.tsx:7 {2}text through t\('save'\) · in SaveButton/);
  assert.match(saved, /"Save changes" is settings\.save in messages\/en\.json/);
  // The same last key in another namespace is a different message.
  assert.doesNotMatch(await call('search_code', { query: 'Store profile' }), /save-button/);
});

test('search_code filters combine: kind, url, side, route and the code around a match', async (t) => {
  const { call, places } = await setup(t);
  const inEffect = places(await call('search_code', { kind: 'fetch', inside: 'useEffect' }));
  assert.equal(inEffect.length, 1);
  assert.match(inEffect[0], /user-card\.tsx:8 {2}request fetch GET \/api\/users\/\{user\.id\}\?full=1 · in UserCard > useEffect · client/);

  const client = await call('search_code', { kind: 'fetch', url: '/api/users', in: 'client' });
  assert.deepEqual(places(client).map((line) => line.split(' ')[0]).sort(), ['components/save-button.tsx:6', 'components/user-card.tsx:10', 'components/user-card.tsx:8']);
  // The part after `users` can only be a query string, so the list handler answers.
  assert.match(client, /save-button\.tsx:6 .*\n.*\n {4}→ app\/api\/users\/route\.ts:1\n/);
  assert.match(client, /has no DELETE handler/);

  assert.match(await call('search_code', { kind: 'fetch', url: '/api/orders', in: 'client' }), /use-orders\.ts:3/);
  assert.match(places(await call('search_code', { kind: 'fetch', url: 'api.example.com' }))[0], /^lib\/server\.ts:1 .*in loadUsers · server/);
  assert.match(await call('search_code', { kind: 'hook', query: 'useEffect', route: '/dashboard' }), /user-card\.tsx:7/);
  assert.match(await call('search_code', { kind: 'component', query: 'Shell', route: '/dashboard' }), /shell\.tsx:1/);
  assert.match(await call('search_code', { kind: 'component', query: 'Chart', route: '/dashboard' }), /chart\.tsx:2/);
  // The barrel lists SaveButton too, but no page uses it.
  assert.match(await call('search_code', { kind: 'component', query: 'SaveButton', route: '/dashboard' }), /^No matches/);
  assert.match(await call('search_code', { kind: 'env' }), /env API_SECRET/);
  assert.match(places(await call('search_code', { query: '/api/users', kind: 'handler' }))[0], /handler GET \/api\/users$/);
  assert.match(places(await call('search_code', { query: 'res.json()' }))[0], /user-card\.tsx:8 {2}code · in UserCard/);
  assert.match(await call('search_code', { query: 'Card', kind: 'definition', path: 'components/other/**' }), /^1 match /);
});

test('search_code pages through results', async (t) => {
  const { call, places } = await setup(t);
  const all = places(await call('search_code', { query: 'user', limit: 100 }));
  const first = await call('search_code', { query: 'user', limit: 3 });
  const second = await call('search_code', { query: 'user', limit: 3, offset: 3 });
  assert.match(first, /Showing 1 to 3\. Pass offset 3 for more/);
  assert.deepEqual([...places(first), ...places(second)], all.slice(0, 6));
});

test('find_references follows renames, barrels, namespaces and next/dynamic', async (t) => {
  const { call, places } = await setup(t);
  const card = await call('find_references', { name: 'UserCard' });
  assert.deepEqual(places(card).map((line) => line.split(' · ')[0]), [
    'app/dashboard/page.tsx:7  <Tile>',
    'app/users/page.tsx:2  <Card>',
    'components/user-card.tsx:13  UserCard',
  ]);
  assert.match(await call('find_references', { name: 'Chart' }), /app\/dashboard\/page\.tsx:7 {2}<Chart>/);
  const other = await call('find_references', { name: 'Card', file: 'components/other/card.tsx' });
  assert.deepEqual(places(other).map((line) => line.split(' ')[0]), ['components/other/card.tsx:2']);
  // The parameter `api` hides the exported `api`.
  assert.match(await call('find_references', { name: 'api', file: 'lib/server.ts' }), /No uses found/);
  assert.match(await call('find_references', { name: 'User' }), /lib\/types\.ts:1/);
  const effect = await call('find_references', { name: 'useEffect' });
  assert.match(effect, /^useEffect comes from react\.\n1 use in 1 file/);
  await assert.rejects(call('find_references', { name: 'Nope' }), /Nothing in the scanned files declares or imports Nope/);
});

test('trace_api joins handlers and callers', async (t) => {
  const { call, places } = await setup(t);
  const result = await call('trace_api', { url: '/api/users/[id]' });
  assert.match(result, /^Handlers\napp\/api\/users\/\[id\]\/route\.ts:1 {2}GET \/api\/users\/:id/);
  assert.match(result, /Callers: 2/);
  assert.match(result, /user-card\.tsx:10 [^\n]*\n[^\n]*\n {4}! no DELETE handler at this path/);
  assert.equal(await call('trace_api', { url: '/api/users/42' }), result);
  assert.equal(places(await call('trace_api', { url: '/api/users' })).length, 3);
  assert.match(await call('trace_api', { url: '/api/missing' }), /No handler in this app answers/);
});

test('read_symbol returns one function, by name or by a line inside it', async (t) => {
  const { call } = await setup(t);
  const byName = await call('read_symbol', { name: 'UserCard' });
  assert.match(byName, /^components\/user-card\.tsx {2}component UserCard/);
  assert.match(byName, /\n5\tfunction UserCard/);
  assert.match(byName, /\n12\t}$/);
  assert.equal(await call('read_symbol', { file: 'components/user-card.tsx', line: 8 }), byName);
  assert.match(await call('read_symbol', { file: 'components/user-card.tsx', line: 10 }), /function remove/);
  assert.match(await call('read_symbol', { name: 'Card' }), /component Card/);
  await assert.rejects(call('read_symbol', { file: '../../etc/passwd', line: 1 }), /No scanned file/);
  await assert.rejects(call('read_symbol', { file: 'lib/types.ts', line: 99 }), /has 1 line\./);
});

test('files that change on disk are read on the next call', async (t) => {
  const { root, call } = await setup(t);
  await call('search_code', { query: 'UserCard' });
  await write(root, 'components/badge.tsx', 'export function Badge() { return <b>New badge</b>; }');
  assert.match(await call('search_code', { query: 'Badge' }), /badge\.tsx:1 {2}component Badge/);
  await write(root, 'components/badge.tsx', '\nexport function Medal() { return <b>New medal</b>; }');
  assert.match(await call('search_code', { query: 'Medal' }), /badge\.tsx:2 {2}component Medal/);
  assert.match(await call('search_code', { query: 'Badge', kind: 'definition' }), /^No matches/);
  await rm(path.join(root, 'components/badge.tsx'));
  assert.match(await call('search_code', { query: 'Medal' }), /^No matches/);
});

test('bad arguments and unknown routes give a message the agent can act on', async (t) => {
  const { call } = await setup(t);
  await assert.rejects(call('search_code', {}), /Pass a query/);
  await assert.rejects(call('search_code', { query: 'x', kind: 'nope' }), /"kind" must be one of definition/);
  await assert.rejects(call('search_code', { query: 'x', limit: 0 }), /whole number from 1 to 100/);
  await assert.rejects(call('search_code', { q: 'x' }), /Unknown argument "q"/);
  await assert.rejects(call('search_code', { query: 'x', route: '/dashbord/users' }), /No route matches \/dashbord\/users\. Similar routes:\n {2}\/users/);
  await assert.rejects(call('find_references', {}), /"name" is required/);
});

test('requests through an API client reach their handlers', async (t) => {
  const { call, places } = await setup(t, {
    'lib/config.ts': "export const API_BASE = process.env.NEXT_PUBLIC_API ?? '/api';",
    'lib/request.ts': [
      "import { API_BASE } from './config';",
      'export async function request(path, options = {}) { const url = `${API_BASE}${path}`; return fetch(url, options); }',
      "export const rest = { get: (path) => request(path), users: { remove: (path) => request(path, { method: 'DELETE' }) } };",
      'export const getUser = (id) => request(`/users/${id}`);',
    ].join('\n'),
    'lib/client.ts': [
      "class Base { base = ''; async send(method, path) { return fetch(this.base + '/api' + path, { method }); } }",
      "class Client extends Base { get(path) { return this.send('GET', path); } }",
      'export const client = new Client();',
    ].join('\n'),
    'lib/http.ts': "import axios from 'axios';\nconst http = axios.create({ baseURL: '/api' });\nexport default http;",
    'lib/hook.ts': [
      "import { useCallback } from 'react';",
      'export function useApi() { const send = useCallback(async ({ url, method }) => fetch(url, { method }), []); return { send }; }',
      'export const make = (base) => (path) => fetch(base + path);',
    ].join('\n'),
    'app/clients/page.tsx': [
      "import { rest as api, getUser, request } from '@/lib/request';",
      "import { client } from '@/lib/client';",
      "import http from '@/lib/http';",
      "import { useApi, make } from '@/lib/hook';",
      "const other = make('/api');",
      'export default function ClientsPage({ id }) {',
      '  const { send: go } = useApi();',
      "  api.get('/users');",
      '  api.users.remove(`/users/${id}`);',
      '  client.get(`/users/${id}`);',
      '  http.delete(`/users/${id}`);',
      "  go({ url: '/api/users', method: 'POST' });",
      "  request('/users', { method: 'POST' });",
      "  getUser('abc');",
      "  other('/users');",
      "  id.get('/users');",
      '}',
    ].join('\n'),
  });
  const found = await call('search_code', { kind: 'fetch', path: 'app/clients', limit: 50 });
  // getUser takes an id, other() has no name to follow, and `id` is a parameter: none of them is listed.
  assert.deepEqual(places(found).map((line) => line.replace(/^\S+:(\d+) {2}request (.*?) · .*$/, '$1 $2')), [
    '8 api.get() GET /api/users',
    '9 api.users.remove() DELETE /api/users/{id}',
    '10 client.get() GET {this.base}/api/users/{id}',
    '11 http.delete() DELETE /api/users/{id}',
    '12 go() POST /api/users',
    '13 request() POST /api/users',
  ]);
  const traced = await call('trace_api', { url: '/api/users/[id]' });
  assert.match(traced, /lib\/request\.ts:4 {2}request request\(\) GET \/api\/users\/\{id\}/);
  assert.match(traced, /app\/clients\/page\.tsx:10/);
});

test('a constant in another file completes a URL, and follows its edits', async (t) => {
  const { root, call } = await setup(t, {
    'lib/base.ts': "export const BASE = '/api';",
    'lib/list.ts': "import { BASE } from './base';\nexport const list = () => fetch(`${BASE}/users`);",
  });
  assert.match(await call('trace_api', { url: '/api/users' }), /lib\/list\.ts:2/);
  await write(root, 'lib/base.ts', "export const BASE = '/other/api';");
  assert.doesNotMatch(await call('trace_api', { url: '/api/users' }), /lib\/list\.ts/);
});

test('route_context lists what a page uses, apart from its layouts', async (t) => {
  const { call } = await setup(t, {
    'lib/many.ts': 'export const used = () => fetch("/api/users");\nexport const unused = () => fetch("/api/never");',
    'app/actions.ts': "'use server';\nexport async function save() { return process.env.ACTION_KEY; }",
    'app/report/page.tsx': [
      "import { Card } from '@/components';",
      "import { used } from '@/lib/many';",
      "import { save } from '../actions';",
      'export default async function ReportPage() { await used(); return <form action={save}>{process.env.REPORT_KEY}<Card user={null} /></form>; }',
    ].join('\n'),
  });
  const page = await call('route_context', { route: '/report' });
  assert.match(page, /^app\/report\/page\.tsx {2}page \/report · renders /);
  assert.match(page, /Files around it, outermost first: 1\napp\/layout\.tsx {2}layout/);
  assert.match(page, /Components, nearest first: 1\ncomponents\/user-card\.tsx:5 {2}UserCard · client/);
  assert.match(page, /Requests: 3\nlib\/many\.ts:1 {2}fetch GET \/api\/users · in used → app\/api\/users\/route\.ts:1/);
  assert.match(page, /Server actions: 1\napp\/actions\.ts:2 {2}save/);
  // The action runs in its own request, and nothing here calls the other function in lib/many.ts.
  assert.match(page, /Env variables: 1\nREPORT_KEY\n/);
  assert.doesNotMatch(page, /never|ACTION_KEY|SaveButton/);
  assert.match(page, /Used only by the files around it\nComponents \(1\): Shell/);
  assert.match(await call('route_context', { route: '/api/users/[id]' }), /handler GET \/api\/users\/:id[^]*Env variables: 1\nAPI_SECRET/);
  await assert.rejects(call('route_context', { route: '/nope' }), /No route matches/);
});

test('change_impact follows uses to pages, layouts, API routes and tests', async (t) => {
  const { call } = await setup(t, {
    'lib/format.ts': 'export const money = (value) => value.toFixed(2);\nexport const lonely = () => 1;',
    'lib/price.ts': "import { money } from './format';\nexport function price(item) { return money(item.cost); }\nexport const other = 1;",
    'components/nav.tsx': "import { price } from '@/lib/price';\nexport function Nav() { return <nav>{price({ cost: 1 })}</nav>; }",
    'app/shop/layout.tsx': "import { Nav } from '@/components/nav';\nexport default function ShopLayout({ children }) { return <><Nav />{children}</>; }",
    'app/shop/page.tsx': 'export default function ShopPage() { return <p>Shop</p>; }',
    'app/shop/view.tsx': "import { money } from '@/lib/format';\nexport default function View() { return <b>{money(2)}</b>; }",
    'app/shop/again/page.tsx': "export { default } from '../view';",
    'app/plain/page.tsx': "import { other } from '@/lib/price';\nexport default function PlainPage() { return <p>{other}</p>; }",
    'app/api/total/route.ts': "import { money } from '@/lib/format';\nexport async function GET() { return Response.json(money(1)); }",
    'components/total.tsx': "'use client';\nexport function Total() { fetch('/api/total'); return null; }",
    'lib/format.test.ts': "import { money } from './format';\ntest('money', () => { money(1); });",
  });
  const result = await call('change_impact', { name: 'money' });
  assert.match(result, /^function money is declared at lib\/format\.ts:1\.\nA change can affect 1 page, 1 layout, 1 API route, 2 components, 1 other declaration, 1 test file\. 1 more page sits below that layout\./);
  assert.match(result, /Pages: 1\napp\/shop\/view\.tsx:2 {2}\/shop\/again\n/);
  assert.match(result, /app\/shop\/layout\.tsx:2 {2}layout \/shop · 2 pages below it · through Nav > price\n/);
  assert.match(result, /app\/api\/total\/route\.ts:2 {2}\/api\/total · requested from 1 place\n/);
  assert.match(result, /components\/nav\.tsx:2 {2}Nav · through price\n/);
  assert.match(result, /Tests: 1\nlib\/format\.test\.ts$/);
  // This page imports the same file, but not the code that changes.
  assert.doesNotMatch(result, /\/plain/);

  assert.match(await call('change_impact', { file: 'lib/price.ts' }), /lib\/price\.ts declares price, other\.[^]*app\/plain\/page\.tsx:2 {2}\/plain/);
  assert.match(await call('change_impact', { name: 'lonely' }), /Nothing else in the scanned files uses it/);
  assert.match(await call('change_impact', { name: 'Card' }), /^component Card|declarations are named Card/);
  assert.match(await call('change_impact', { name: 'User', file: 'lib/types.ts' }), /\/dashboard/);
  await assert.rejects(call('change_impact', { name: 'nope' }), /Nothing in the scanned files declares nope/);
});

test('check_edit warns about what an edit broke, and only that', async (t) => {
  const { root, call } = await setup(t, {
    'app/api/tags/count/route.ts': 'export async function GET() { return Response.json(1); }',
    'app/api/tags/[id]/route.ts': 'export async function DELETE() { return Response.json(1); }',
    'lib/tags.ts': "import useSWR from 'swr';\nexport const useTagCount = () => useSWR('/api/tags/count');",
    'app/old/page.tsx': 'export default function OldPage() { return <p>Old</p>; }',
    'app/news/page.tsx': 'export default function NewsPage() { return <p>News</p>; }',
    'components/legacy.tsx': "'use client';\nexport function Legacy() { fetch('/api/missing'); return <p>{process.env.LEGACY_KEY}</p>; }",
  });
  assert.match(await call('check_edit'), /^No scanned source file differs/);

  await write(root, 'app/news/page.tsx', [
    "import { cookies } from 'next/headers';",
    "import { Card } from '@/components';",
    'export default async function NewsPage() {',
    '  await cookies();',
    "  const on = <Card user={process.env.FLAG_KEY === '1'} />;",
    '  return <div>{on}<Card user={process.env.STRIPE_KEY} />{process.env.NEXT_PUBLIC_NAME}{process.env.MODE_KEY ? <i /> : null}</div>;',
    '}',
  ].join('\n'));
  await write(root, 'components/shell.tsx', "'use client';\nexport function Shell({ children }) { return <div data-key={process.env.SHELL_KEY}>{children}</div>; }");
  await write(root, 'app/api/users/route.ts', 'export async function GET() { return Response.json([]); }');
  await write(root, 'components/broken.tsx', 'export function Broken() { return <p>; }');
  await write(root, 'app/added/page.tsx', "export default function AddedPage() { return <p>{'new'}</p>; }");
  await rm(path.join(root, 'app/old'), { recursive: true });
  await rm(path.join(root, 'app/api/tags/count'), { recursive: true });

  const result = await call('check_edit', { checkpoint: true });
  assert.match(result, /Changed: .*app\/news\/page\.tsx/);
  assert.match(result, /Removed: .*app\/old\/page\.tsx/);
  assert.match(result, /app\/old\/page\.tsx {2}page \/old is gone/);
  assert.match(result, /app\/news\/page\.tsx {2}page \/news was static and now renders on each request/);
  assert.match(result, /app\/news\/page\.tsx:6 {2}STRIPE_KEY is written into <Card>/);
  assert.match(result, /components\/shell\.tsx:2 {2}SHELL_KEY is read in browser code/);
  assert.match(result, /API route \/api\/users no longer handles POST/);
  assert.match(result, /API route \/api\/tags\/count is gone\n {4}still requested from lib\/tags\.ts:2\n/);
  assert.match(result, /components\/broken\.tsx:1 {2}syntax error/);
  assert.match(result, /new page \/added, static/);
  assert.match(result, /components\/shell\.tsx now runs in the browser/);
  // Compared, tested or public values are fine, and older problems are only counted.
  assert.doesNotMatch(result, /FLAG_KEY|MODE_KEY|NEXT_PUBLIC_NAME|LEGACY_KEY|\/api\/missing/);
  assert.match(result, /\d similar problems were there before/);

  assert.match(await call('check_edit'), /^No scanned source file differs/);
  await assert.rejects(call('check_edit', { checkpoint: 'yes' }), /must be true or false/);
});

test('check_edit compares with git, so earlier edits and a restart do not hide anything', async (t) => {
  const { root, call } = await setup(t, {
    '.gitignore': 'generated/\n',
    'app/news/page.tsx': 'export default function NewsPage() { return <p>News</p>; }\n',
    'components/legacy.tsx': "'use client';\nexport function Legacy() { return <p>{process.env.LEGACY_KEY}</p>; }",
  });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'pipe' });
  assert.match(await call('check_edit'), /because git has no commit to compare with here/);
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'first');
  await write(root, 'app/news/page.tsx', "import { cookies } from 'next/headers';\nexport default async function NewsPage() { await cookies(); return <p>News</p>; }\n");
  await write(root, 'generated/client.tsx', "'use client';\nexport function Made() { return <p>{process.env.MADE_KEY}</p>; }");
  await write(root, 'components/fresh.tsx', 'export function Fresh() { return <p />; }');
  const status = git('status', '--porcelain').toString();

  // A server that starts now has never seen the page as it was.
  const restarted = new CodeTools({ directory: root, displayRoot: root });
  const result = await restarted.call('check_edit', {});
  assert.match(result, /^Compared with the last commit \([0-9a-f]{7}\)\.\nChanged: app\/news\/page\.tsx\nAdded: components\/fresh\.tsx\n/);
  assert.match(result, /page \/news was static and now renders on each request/);
  assert.doesNotMatch(result, /MADE_KEY|generated/);
  // Files outside the scan are named, and git itself is left as it was.
  await write(root, 'notes.css', 'a {}');
  assert.match(await call('change_impact'), /Not followed, because the scan does not cover them: notes\.css/);
  await rm(path.join(root, 'notes.css'));
  assert.equal(git('status', '--porcelain').toString(), status);

  await restarted.call('check_edit', { checkpoint: true });
  assert.match(await restarted.call('check_edit', {}), /^No scanned source file differs from the checkpoint/);
  assert.match(await restarted.call('check_edit', { against: 'HEAD' }), /Warnings: 1\n/);
  await assert.rejects(call('check_edit', { against: '--all' }), /Git finds no commit named "--all"/);
});

test('check_edit says so when the process that scans a commit cannot start', async (t) => {
  const { root, call } = await setup(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'first');
  await call('list_routes');
  const { execPath } = process;
  t.after(() => { process.execPath = execPath; });
  process.execPath = path.join(root, 'no-such-node');
  await assert.rejects(call('check_edit'), /The project could not be scanned as it was in HEAD: the separate process for it could not start: .*ENOENT/);
  // The failure is not kept.
  process.execPath = execPath;
  assert.match(await call('check_edit'), /^No scanned source file differs from the last commit/);
});

test('long answers can be paged and are capped', async (t) => {
  const { call } = await setup(t, {
    'lib/shared.ts': 'export const shared = () => 1;',
    ...Object.fromEntries(Array.from({ length: 30 }, (_, at) => [`app/p${String(at).padStart(2, '0')}/page.tsx`, "import { shared } from '@/lib/shared';\nexport default function Page() { return <p>{shared()}</p>; }"])),
    'lib/minified.ts': `export function packed() { return "${'ab '.repeat(5000)}"; }`,
    'lib/long.ts': `export function long() {\n${Array.from({ length: 150 }, () => `  "${'x y '.repeat(120)}";`).join('\n')}\n}`,
  });
  assert.match(await call('change_impact', { name: 'shared' }), /5 more\. Pass list "pages" with offset 25\./);
  const page = await call('change_impact', { name: 'shared', list: 'pages', offset: 25 });
  assert.match(page, /Pages: 30\. Showing 26 to 30\n/);
  assert.equal(page.match(/page\.tsx:2/g).length, 5);
  await assert.rejects(call('change_impact', { name: 'shared', offset: 5 }), /Pass list together with/);
  const packed = await call('read_symbol', { name: 'packed' });
  assert.ok(packed.length < 700);
  assert.match(packed, /… \d+ more characters/);
  const long = await call('read_symbol', { name: 'long' });
  assert.ok(long.length < 30_300);
  assert.match(long, /The answer was cut at 30,000 of/);
});

test('credentials written in the source are masked, and ordinary code is not', async (t) => {
  const key = ['sk', 'proj', 'a1B2c3D4e5F6g7H8i9J0'].join('-');
  const { call } = await setup(t, { 'lib/ai.ts': `export function client() { return connect(process.env.AI_KEY ?? "${key}"); }` });
  for (const result of [await call('read_symbol', { name: 'client' }), await call('search_code', { query: 'AI_KEY' }), await call('search_code', { query: 'sk-proj' })]) {
    assert.doesNotMatch(result, /a1B2c3/);
  }
  assert.match(await call('read_symbol', { name: 'client' }), /process\.env\.AI_KEY \?\? "sk-proj-\[masked\]"/);

  assert.equal(maskSecrets("process.env.DB_PASSWORD || 'hunter2hunter2'"), "process.env.DB_PASSWORD || '[masked]'");
  assert.equal(maskSecrets('process.env.TOKEN_SECRET || "default-secret-change-me"'), 'process.env.TOKEN_SECRET || "[masked]"');
  assert.equal(maskSecrets('process.env.TOKEN_URL || "https://example.com/token"'), 'process.env.TOKEN_URL || "https://example.com/token"');
  assert.equal(maskSecrets('postgres://app:s3cretpw@db/main'), 'postgres://app:[masked]@db/main');
  assert.equal(maskSecrets(`a\n-----BEGIN PRIVATE KEY-----\n${'Q'.repeat(64)}\n-----END PRIVATE KEY-----`), 'a\n-----BEGIN PRIVATE KEY-----\n[masked]\n-----END PRIVATE KEY-----');
  for (const plain of ["tokenUrl: 'https://auth.example.com/oauth2/token'", "token: 'refresh_token_grant'", "apiKey = `${prefix}_v1_key_2`", "passwordPath: '/reset/v2/password'", 'const token = tokens[index1].value;', 'sk-loading-container']) {
    assert.equal(maskSecrets(plain), plain);
  }
});

test('a mistyped route that only fits a parameter comes with a warning', async (t) => {
  const { call } = await setup(t, { 'app/[user]/page.tsx': "import { useState } from 'react';\nexport default function UserPage() { useState(); return <p>User</p>; }" });
  const typo = /^! No route is written as \/dashbord\. It only matches \/:user through a parameter\. Did you mean \/dashboard\?$/m;
  assert.match(await call('route_context', { route: '/dashbord' }), typo);
  assert.match(await call('search_code', { kind: 'hook', route: '/dashbord' }), typo);
  for (const route of ['/dashboard', '/[user]', '/:user', '/[name]']) assert.doesNotMatch(await call('route_context', { route }), /^!/);
});

test('trace_api keeps the callers of other paths under a catch-all apart', async (t) => {
  const { call } = await setup(t, {
    'app/api/apps/[...args]/route.ts': 'export async function POST() { return Response.json({}); }',
    'lib/apps.ts': [
      "export const one = () => fetch('/api/apps/zoom/add', { method: 'POST' });",
      "export const two = () => fetch('/api/apps/giphy/add', { method: 'POST' });",
      "export const any = (type) => fetch(`/api/apps/${type}/add`, { method: 'POST' });",
      "export const rest = (path) => fetch(`/api/apps/${path}`, { method: 'POST' });",
    ].join('\n'),
  });
  const zoom = await call('trace_api', { url: '/api/apps/zoom/add' });
  assert.match(zoom, /Callers: 3\n/);
  assert.doesNotMatch(zoom, /giphy/);
  assert.match(zoom, /1 more request goes to the same handler under another path\. Pass the route itself, \/api\/apps\/\*args, to list all/);
  assert.match(await call('trace_api', { url: '/api/apps/[...args]' }), /Callers: 4\n/);
});

test('names from packages win over test mocks, and tRPC calls show their procedure', async (t) => {
  const { call } = await setup(t, {
    'components/go.tsx': "'use client';\nimport { useRouter } from 'next/navigation';\nimport { trpc } from '@trpc/react';\nexport function Go() { useRouter(); trpc.viewer.bookings.get.useQuery({ id: 1 }); return null; }",
    'components/go.test.tsx': "vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {} }) }));",
  });
  const router = await call('find_references', { name: 'useRouter' });
  assert.match(router, /^useRouter comes from next\/navigation\.\n1 use in 1 file/);
  assert.match(router, /also declared in tests, mocks or inside other code: components\/go\.test\.tsx/);
  assert.match(await call('search_code', { kind: 'fetch', path: 'components/go.tsx' }), /request trpc\.viewer\.bookings\.get\.useQuery/);
});

test('check_edit does not guess about routes from a file that does not parse', async (t) => {
  const { root, call } = await setup(t, {
    'app/live/page.tsx': "import { cookies } from 'next/headers';\nexport default async function LivePage() { await cookies(); return <p>Live</p>; }",
  });
  await call('check_edit');
  await write(root, 'app/live/page.tsx', "import { cookies } from 'next/headers';\nexport default async function LivePage() { await cookies(); return <p>Live</p>;");
  await write(root, 'app/api/users/route.ts', 'export async function GET() { return Response.json([]);');
  const result = await call('check_edit');
  assert.match(result, /Warnings: 2\n[^]*syntax error[^]*syntax error/);
  assert.doesNotMatch(result, /is now static|no longer handles|is gone|now runs/);
});

test('list_routes maps every page and API route', async (t) => {
  const { call } = await setup(t, { 'app/[user]/page.tsx': 'export default function UserPage() { return <p>User</p>; }' });
  const all = await call('list_routes');
  assert.match(all, /^\d+ pages, \d+ API routes\n\nPages\n\/:user {2}\S+ · app\/\[user\]\/page\.tsx\n/);
  assert.match(all, /\nAPI routes\n[^]*\/api\/users {2}GET, POST · app\/api\/users\/route\.ts/);
  const pages = await call('list_routes', { kind: 'page', limit: 1 });
  assert.match(pages, /Showing 1 to 1\. Pass offset 1 for more/);
  assert.doesNotMatch(pages, /API route/);
  const users = await call('list_routes', { under: '/api/users' });
  assert.match(users, /\/api\/users\/:id/);
  assert.doesNotMatch(users, /\/:user |\/dashboard/);
  assert.equal(await call('list_routes', { under: '/nowhere' }), 'No route is at or below /nowhere.');
});

test('change_impact without a name covers what changed', async (t) => {
  const { root, call } = await setup(t, {
    'lib/price.ts': "import { round } from './round';\n// Prices\nexport function price() { return round(1); }\nexport function other() { return 2; }\nexport function old() { return 3; }",
    'lib/round.ts': 'export const round = (value: number) => value;',
    'lib/floor.ts': 'export const round = (value: number) => Math.floor(value);',
    'app/price/page.tsx': "import { price } from '@/lib/price';\nexport default function PricePage() { return <p>{price()}</p>; }",
    'app/other/page.tsx': "import { other } from '@/lib/price';\nexport default function OtherPage() { return <p>{other()}</p>; }",
  });
  assert.match(await call('change_impact'), /^No code differs/);
  const text = await readFile(path.join(root, 'lib/price.ts'), 'utf8');
  await write(root, 'lib/price.ts', text.replace('// Prices', '// All prices'));
  assert.match(await call('change_impact'), /^No code differs/);

  // Only the import differs, which changes what price() does.
  await write(root, 'lib/price.ts', text.replace('./round', './floor').replace(/\nexport function old.*/, ''));
  const result = await call('change_impact');
  assert.match(result, /Changed: lib\/price\.ts\nDeclarations removed: old \(lib\/price\.ts\)/);
  assert.match(result, /1 declaration changed or new: price\./);
  assert.match(result, /Pages: 1\napp\/price\/page\.tsx:2 {2}\/price\n?/);
  assert.doesNotMatch(result, /\/other/);

  // A directive changes the whole file.
  await write(root, 'lib/price.ts', `'use client';\n${text}`);
  const whole = await call('change_impact', { list: 'pages' });
  assert.match(whole, /3 declarations changed or new/);
  assert.match(whole, /Pages: 2\n.*\/other · uses changed other\n.*\/price · uses changed price/);
  await assert.rejects(call('change_impact', { name: 'price', against: 'HEAD' }), /leave out name and file/);
});

test('request paths match routes in the order Next.js picks them', () => {
  const fit = (route, url) => fitRoute(route, readRequestPath(url).segments);
  assert.ok(fit('/api/users/me', '/api/users/me') > fit('/api/users/:id', '/api/users/me'));
  assert.ok(fit('/api/users/:id', '/api/users/me') > fit('/api/*rest', '/api/users/me'));
  assert.equal(fit('/api/users/me', '/api/users/{id}'), undefined);
  assert.notEqual(fit('/api/docs/*slug?', '/api/docs'), undefined);
  assert.equal(fit('/api/docs/*slug', '/api/docs'), undefined);
  assert.deepEqual(readRequestPath('{origin}/api/users?x=1'), { segments: ['api', 'users'] });
  assert.equal(readRequestPath('https://api.example.com/v1').host, 'api.example.com');
  assert.deepEqual(readRequestPath('/base/api/users', '/base').segments, ['api', 'users']);
});

test('result paths start where the agent works', () => {
  const root = path.resolve('/work/repo');
  assert.equal(chooseDisplayRoot(root, path.join(root, 'apps/web')), root);
  assert.equal(chooseDisplayRoot(path.join(root, 'apps/web'), root), path.join(root, 'apps/web'));
  assert.equal(chooseDisplayRoot(path.resolve('/elsewhere'), root), root);
});
