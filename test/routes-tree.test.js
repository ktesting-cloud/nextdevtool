import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import {
  classifyAppSegment,
  firstRouteFile,
  interceptedRoutePath,
  layoutsAbove,
  routeBoundary,
  routePathFromAppFile,
  routePathFromPagesFile,
  routeTrees,
} from '../dist/ui/routes.js';

const serverDirectives = { useClient: false, useServer: false, useCache: false };
const clientDirectives = { useClient: true, useServer: false, useCache: false };
const cacheDirectives = { useClient: false, useServer: false, useCache: true };

function route(fields) {
  return {
    path: '/',
    segmentType: 'app',
    renderKind: 'server',
    directives: serverDirectives,
    ...fields,
  };
}

function layoutNode(fields) {
  return {
    files: [],
    children: [],
    slots: [],
    ...fields,
  };
}

function childSegments(node) {
  return node.children.map((child) => child.segment);
}

function findFile(node, file) {
  for (const item of node.files) {
    if (item.file === file) return { node, file: item };
  }
  for (const child of [...node.children, ...node.slots]) {
    const found = findFile(child, file);
    if (found) return found;
  }
  return null;
}

test('app file paths drop groups and slots and follow interception markers', () => {
  assert.equal(routePathFromAppFile('app/page.tsx'), '/');
  assert.equal(routePathFromAppFile('app/(marketing)/about/page.tsx'), '/about');
  assert.equal(routePathFromAppFile('src/app/(shop)/cart/page.tsx'), '/cart');
  assert.equal(routePathFromAppFile('app/blog/[slug]/page.tsx'), '/blog/:slug');
  assert.equal(routePathFromAppFile('app/blog/[...slug]/page.tsx'), '/blog/*slug');
  assert.equal(routePathFromAppFile('app/docs/[[...slug]]/page.tsx'), '/docs/*slug?');
  assert.equal(routePathFromAppFile('app/@modal/(.)photo/page.tsx'), '/photo');
  assert.equal(routePathFromAppFile('app/feed/@modal/(.)photo/[id]/page.tsx'), '/feed/photo/:id');
  assert.equal(routePathFromAppFile('app/feed/(..)photo/page.tsx'), '/photo');
  assert.equal(routePathFromAppFile('app/a/b/(..)(..)photo/page.tsx'), '/photo');
  assert.equal(routePathFromAppFile('app/feed/(...)photo/page.tsx'), '/photo');
  assert.equal(interceptedRoutePath('/', '(..)photo'), null);
  assert.equal(routePathFromAppFile('app/(..)photo/page.tsx'), '/(..)photo');

  assert.equal(routePathFromPagesFile('pages/index.tsx'), '/');
  assert.equal(routePathFromPagesFile('pages/blog/index.tsx'), '/blog');
  assert.equal(routePathFromPagesFile('src/pages/blog/[id].tsx'), '/blog/:id');

  assert.equal(classifyAppSegment('(.)photo')?.type, 'intercept');
  assert.equal(classifyAppSegment('(marketing.v2)')?.type, 'group');
  assert.equal(classifyAppSegment('@modal')?.type, 'slot');
  assert.equal(classifyAppSegment('[slug]')?.pathSegment, ':slug');
  assert.equal(classifyAppSegment('[[...slug]]')?.pathSegment, '*slug?');
});

test('route boundaries come only from the snapshot', () => {
  assert.equal(routeBoundary(undefined), null);
  assert.equal(routeBoundary(route({ renderKind: undefined, directives: serverDirectives })), null);
  assert.equal(routeBoundary(route({ renderKind: 'server', directives: serverDirectives })), 'server');
  assert.equal(routeBoundary(route({ renderKind: 'server', directives: cacheDirectives })), 'use cache');
  assert.equal(routeBoundary(route({ renderKind: 'server', directives: { ...cacheDirectives, useClient: true } })), 'client');
  assert.equal(routeBoundary(route({ renderKind: 'client', directives: clientDirectives })), 'client');
});

test('sibling segments follow Next match order and keep groups, slots, and intercepts nested', () => {
  const layout = layoutNode({
    id: 'root',
    type: 'root',
    segment: '',
    label: '/',
    routePath: '/',
    files: [
      { kind: 'page', file: 'app/page.tsx' },
      { kind: 'layout', file: 'app/layout.tsx' },
    ],
    children: [
      layoutNode({
        id: 'zeta',
        type: 'segment',
        segment: 'zeta',
        label: 'zeta',
        routePath: '/zeta',
        files: [{ kind: 'page', file: 'app/zeta/page.tsx' }],
      }),
      layoutNode({
        id: 'slug',
        type: 'segment',
        segment: '[slug]',
        label: '[slug]',
        routePath: '/:slug',
        files: [{ kind: 'page', file: 'app/[slug]/page.tsx' }],
      }),
      layoutNode({
        id: 'catch',
        type: 'segment',
        segment: '[...slug]',
        label: '[...slug]',
        routePath: '/*slug',
        files: [{ kind: 'page', file: 'app/[...slug]/page.tsx' }],
      }),
      layoutNode({
        id: 'optional',
        type: 'segment',
        segment: '[[...slug]]',
        label: '[[...slug]]',
        routePath: '/*slug?',
        files: [{ kind: 'page', file: 'app/[[...slug]]/page.tsx' }],
      }),
      layoutNode({
        id: 'alpha',
        type: 'segment',
        segment: 'alpha',
        label: 'alpha',
        routePath: '/alpha',
        files: [{ kind: 'page', file: 'app/alpha/page.tsx' }],
      }),
      layoutNode({
        id: 'shop',
        type: 'group',
        segment: '(shop)',
        label: 'Group shop',
        routePath: '/',
        children: [
          layoutNode({
            id: 'cart',
            type: 'segment',
            segment: 'cart',
            label: 'cart',
            routePath: '/cart',
            files: [{ kind: 'page', file: 'app/(shop)/cart/page.tsx' }],
          }),
        ],
      }),
      layoutNode({
        id: 'home-group',
        type: 'group',
        segment: '(marketing)',
        label: 'Group marketing',
        routePath: '/',
        files: [{ kind: 'page', file: 'app/(marketing)/page.tsx' }],
      }),
      layoutNode({
        id: 'same',
        type: 'intercept',
        segment: '(.)b',
        label: '(.)b',
        routePath: '/b',
        files: [{ kind: 'page', file: 'app/(.)b/page.tsx' }],
      }),
      layoutNode({
        id: 'root-intercept',
        type: 'intercept',
        segment: '(...)a',
        label: '(...)a',
        routePath: '/a',
        files: [{ kind: 'page', file: 'app/(...)a/page.tsx' }],
      }),
      layoutNode({
        id: 'same-a',
        type: 'intercept',
        segment: '(.)a',
        label: '(.)a',
        routePath: '/a',
        files: [{ kind: 'page', file: 'app/(.)a/page.tsx' }],
      }),
    ],
    slots: [
      layoutNode({
        id: 'modal',
        type: 'slot',
        segment: '@modal',
        label: '@modal',
        routePath: '/',
        files: [{ kind: 'default', file: 'app/@modal/default.tsx' }],
        children: [
          layoutNode({
            id: 'photo',
            type: 'intercept',
            segment: '(.)photo',
            label: '(.)photo',
            routePath: '/photo',
            files: [{ kind: 'page', file: 'app/@modal/(.)photo/page.tsx' }],
          }),
        ],
      }),
      layoutNode({
        id: 'auth',
        type: 'slot',
        segment: '@auth',
        label: '@auth',
        routePath: '/',
        files: [{ kind: 'default', file: 'app/@auth/default.tsx' }],
      }),
    ],
  });

  const routes = [
    route({ id: 'layout', file: 'app/layout.tsx', kind: 'layout', path: '/' }),
    route({ id: 'page', file: 'app/page.tsx', kind: 'page', path: '/', renderKind: 'client', directives: clientDirectives }),
    route({
      id: 'slug',
      file: 'app/[slug]/page.tsx',
      kind: 'page',
      path: '/:slug',
      directives: cacheDirectives,
    }),
    route({ id: 'missing-boundary', file: 'app/zeta/page.tsx', kind: 'page', path: '/zeta', renderKind: undefined, directives: serverDirectives }),
  ];

  const [tree] = routeTrees(layout, routes);
  assert.deepEqual(tree.files.map((file) => file.kind), ['layout', 'page']);
  assert.deepEqual(childSegments(tree), [
    '(marketing)',
    'alpha',
    '(shop)',
    'zeta',
    '[slug]',
    '[...slug]',
    '[[...slug]]',
    '(.)a',
    '(.)b',
    '(...)a',
  ]);
  assert.deepEqual(tree.slots.map((slot) => slot.segment), ['@auth', '@modal']);
  assert.equal(tree.slots[1].children[0].type, 'intercept');
  assert.equal(tree.slots[1].children[0].segment, '(.)photo');
  assert.equal(tree.children.some((child) => child.type === 'slot'), false);

  const page = findFile(tree, 'app/page.tsx');
  assert.equal(page.file.boundary, 'client');
  assert.deepEqual(layoutsAbove(tree, 'app/page.tsx').map((file) => file.file), ['app/layout.tsx']);
  assert.deepEqual(layoutsAbove(tree, 'app/layout.tsx'), []);
  assert.equal(findFile(tree, 'app/[slug]/page.tsx').file.boundary, 'use cache');
  assert.equal(findFile(tree, 'app/zeta/page.tsx').file.boundary, null);
  assert.equal(findFile(tree, 'app/@modal/default.tsx').file.boundary, null);
  assert.equal(firstRouteFile(routeTrees(layout, routes))?.file, 'app/page.tsx');

  const pagesOnly = routeTrees(undefined, [
    route({ id: 'zeta', file: 'pages/zeta.tsx', kind: 'page', segmentType: 'pages', path: '/zeta' }),
    route({ id: 'optional', file: 'pages/[[...slug]].tsx', kind: 'page', segmentType: 'pages', path: '/*slug?' }),
    route({ id: 'index', file: 'pages/index.tsx', kind: 'page', segmentType: 'pages', path: '/' }),
    route({ id: 'catch', file: 'pages/[...slug].tsx', kind: 'page', segmentType: 'pages', path: '/*slug' }),
    route({ id: 'about', file: 'pages/about.tsx', kind: 'page', segmentType: 'pages', path: '/about', renderKind: 'client', directives: clientDirectives }),
    route({ id: 'slug', file: 'pages/[slug].tsx', kind: 'page', segmentType: 'pages', path: '/:slug' }),
    route({ id: 'blog', file: 'pages/blog/index.tsx', kind: 'page', segmentType: 'pages', path: '/blog' }),
    route({ id: 'id', file: 'pages/blog/[id].tsx', kind: 'page', segmentType: 'pages', path: '/blog/:id', directives: cacheDirectives }),
  ]);
  assert.equal(pagesOnly.length, 1);
  const pages = pagesOnly[0];
  assert.equal(pages.type, 'pages');
  assert.deepEqual(pages.files.map((file) => file.file), ['pages/index.tsx']);
  assert.deepEqual(childSegments(pages), ['about', 'blog', 'zeta', '[slug]', '[...slug]', '[[...slug]]']);
  const blog = pages.children.find((child) => child.segment === 'blog');
  assert.equal(blog.routePath, '/blog');
  assert.deepEqual(blog.files.map((file) => file.file), ['pages/blog/index.tsx']);
  assert.equal(blog.children[0].segment, '[id]');
  assert.equal(blog.children[0].routePath, '/blog/:id');
  assert.equal(blog.children[0].files[0].boundary, 'use cache');
  assert.equal(pages.children[0].files[0].boundary, 'client');
});

test('a scanned app nests groups, slots, and intercepts in match order', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-routes-'));
  const files = {
    'package.json': JSON.stringify({ name: 'fixture-app', dependencies: { next: '16.0.1' } }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.' } }),
    'app/layout.tsx': 'export default function Layout({ children }) { return children; }\n',
    'app/page.tsx': "'use client';\nexport default function Page() { return null; }\n",
    'app/(marketing)/layout.tsx': 'export default function Layout({ children }) { return children; }\n',
    'app/(marketing)/about/page.tsx': 'export default function Page() { return null; }\n',
    'app/alpha/page.tsx': 'export default function Page() { return null; }\n',
    'app/api/hello/route.ts': 'export function GET() { return Response.json({ ok: true }); }\n',
    'app/_private/page.tsx': 'export default function Private() { return null; }\n',
    'app/blog/layout.tsx': 'export default function Layout({ children }) { return children; }\n',
    'app/blog/template.tsx': 'export default function Template({ children }) { return children; }\n',
    'app/blog/error.tsx': 'export default function Error() { return null; }\n',
    'app/blog/loading.tsx': 'export default function Loading() { return null; }\n',
    'app/blog/[slug]/page.tsx': "'use cache';\nexport default function Page() { return null; }\n",
    'app/match/(shop)/cart/page.tsx': 'export default function Page() { return null; }\n',
    'app/match/zeta/page.tsx': 'export default function Page() { return null; }\n',
    'app/match/[slug]/page.tsx': 'export default function Page() { return null; }\n',
    'app/match/[...slug]/page.tsx': 'export default function Page() { return null; }\n',
    'app/match/[[...slug]]/page.tsx': 'export default function Page() { return null; }\n',
    'app/feed/photo/page.tsx': 'export default function Page() { return null; }\n',
    'app/feed/(.)photo/[id]/page.tsx': 'export default function Page() { return null; }\n',
    'app/@modal/default.tsx': 'export default function Default() { return null; }\n',
    'app/@modal/(.)photo/page.tsx': "'use client';\nexport default function Page() { return null; }\n",
    'pages/index.tsx': 'export default function Page() { return null; }\n',
    'pages/zeta.tsx': 'export default function Page() { return null; }\n',
    'pages/about.tsx': "'use client';\nexport default function Page() { return null; }\n",
    'pages/[slug].tsx': 'export default function Page() { return null; }\n',
    'pages/blog/index.tsx': 'export default function Page() { return null; }\n',
    'pages/blog/[id].tsx': "'use cache';\nexport default function Page() { return null; }\n",
    'pages/api/index/status.ts': 'export default function Status() {}\n',
  };

  try {
    for (const [file, source] of Object.entries(files)) {
      const absolute = path.join(root, file);
      await mkdir(path.dirname(absolute), { recursive: true });
      await writeFile(absolute, source);
    }

    const snapshot = await new ProjectIndex(root).coldScan();
    const byFile = (file) => snapshot.routes.find((item) => item.file === file);
    assert.equal(byFile('app/(marketing)/about/page.tsx').path, '/about');
    assert.equal(byFile('app/blog/[slug]/page.tsx').path, '/blog/:slug');
    assert.equal(byFile('app/match/[[...slug]]/page.tsx').path, '/match/*slug?');
    assert.equal(byFile('app/feed/(.)photo/[id]/page.tsx').path, '/feed/photo/:id');
    assert.equal(byFile('app/@modal/(.)photo/page.tsx').path, '/photo');
    assert.equal(byFile('pages/blog/index.tsx').path, '/blog');
    assert.equal(byFile('pages/blog/[id].tsx').path, '/blog/:id');
    assert.equal(byFile('app/_private/page.tsx'), undefined);
    assert.equal(snapshot.apiEndpoints.find((endpoint) => endpoint.file === 'pages/api/index/status.ts').path, '/api/index/status');
    assert.deepEqual(snapshot.pages.find((page) => page.overview.file === 'app/alpha/page.tsx').overview.matchedSegments.map((entry) => entry.file), ['app/layout.tsx']);
    assert.deepEqual(snapshot.pages.find((page) => page.overview.file === 'app/(marketing)/about/page.tsx').overview.matchedSegments.map((entry) => entry.file), ['app/layout.tsx', 'app/(marketing)/layout.tsx']);

    const intercepts = [];
    const walkLayout = (node) => {
      if (node.type === 'intercept') intercepts.push(node);
      for (const child of [...node.children, ...node.slots]) walkLayout(child);
    };
    walkLayout(snapshot.appLayoutTree);
    assert.deepEqual(
      intercepts.map((node) => node.routePath).sort(),
      ['/feed/photo', '/photo'],
    );

    const trees = routeTrees(snapshot.appLayoutTree, snapshot.routes);
    assert.equal(trees.length, 2);
    const app = trees[0];
    const pages = trees[1];
    assert.deepEqual(childSegments(app), ['(marketing)', 'alpha', 'api', 'blog', 'feed', 'match']);
    assert.deepEqual(app.slots.map((slot) => slot.segment), ['@modal']);
    assert.equal(app.slots[0].children[0].type, 'intercept');
    assert.equal(app.slots[0].children[0].routePath, '/photo');

    const marketing = app.children[0];
    assert.equal(marketing.type, 'group');
    assert.deepEqual(childSegments(marketing), ['about']);
    assert.equal(marketing.children[0].routePath, '/about');

    const blog = app.children.find((child) => child.segment === 'blog');
    assert.deepEqual(blog.files.map((file) => file.kind), ['layout', 'template', 'error', 'loading']);
    assert.deepEqual(childSegments(blog), ['[slug]']);
    assert.equal(findFile(app, 'app/blog/[slug]/page.tsx').file.boundary, 'use cache');
    assert.equal(findFile(app, 'app/blog/error.tsx').file.boundary, null);
    assert.equal(findFile(app, 'app/blog/loading.tsx').file.boundary, null);
    assert.equal(findFile(app, 'app/page.tsx').file.boundary, 'client');
    assert.equal(findFile(app, 'app/layout.tsx').file.boundary, 'server');
    assert.equal(findFile(app, 'app/api/hello/route.ts').file.kind, 'route');
    assert.equal(findFile(app, 'app/@modal/default.tsx').file.boundary, null);
    assert.equal(findFile(app, 'app/@modal/(.)photo/page.tsx').file.boundary, 'client');

    const feed = app.children.find((child) => child.segment === 'feed');
    assert.deepEqual(childSegments(feed), ['photo', '(.)photo']);
    assert.equal(findFile(app, 'app/feed/(.)photo/[id]/page.tsx').node.routePath, '/feed/photo/:id');

    const match = app.children.find((child) => child.segment === 'match');
    assert.deepEqual(childSegments(match), ['(shop)', 'zeta', '[slug]', '[...slug]', '[[...slug]]']);
    assert.equal(match.children.at(-1).routePath, '/match/*slug?');

    assert.deepEqual(layoutsAbove(app, 'app/(marketing)/about/page.tsx').map((file) => file.file), [
      'app/layout.tsx',
      'app/(marketing)/layout.tsx',
    ]);
    assert.deepEqual(layoutsAbove(app, 'app/blog/[slug]/page.tsx').map((file) => file.file), [
      'app/layout.tsx',
      'app/blog/layout.tsx',
    ]);
    assert.deepEqual(layoutsAbove(app, 'app/@modal/(.)photo/page.tsx').map((file) => file.file), ['app/layout.tsx']);
    assert.deepEqual(layoutsAbove(app, 'app/layout.tsx'), []);

    assert.equal(pages.type, 'pages');
    assert.deepEqual(pages.files.map((file) => file.file), ['pages/index.tsx']);
    assert.deepEqual(childSegments(pages), ['about', 'blog', 'zeta', '[slug]']);
    const pagesBlog = pages.children.find((child) => child.segment === 'blog');
    assert.equal(pagesBlog.children[0].routePath, '/blog/:id');
    assert.equal(pagesBlog.children[0].files[0].boundary, 'use cache');
    assert.equal(findFile(pages, 'pages/about.tsx').file.boundary, 'client');
    assert.equal(firstRouteFile(trees)?.file, 'app/page.tsx');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
