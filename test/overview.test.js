import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildOverview } from '../dist/ui/overview.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function row(rows, label) {
  const found = rows.find((entry) => entry.label === label);
  assert.ok(found, `missing row ${label}`);
  return found;
}

function emptySnapshot(overrides = {}) {
  return {
    generatedAt: '2026-12-14T11:00:00.000Z',
    projectName: 'fixture',
    projectRoot: '/work/fixture',
    hasAppDir: true,
    hasPagesDir: false,
    routes: [],
    components: [],
    hooks: [],
    apiEndpoints: [],
    componentGraph: { nodes: [] },
    componentRuntimeSummary: { client: 0, server: 0 },
    packages: [],
    packageSummary: { dependencies: 0, devDependencies: 0 },
    envVariables: [],
    dataFetching: { entries: [] },
    assets: {
      files: [],
      summary: { totalFiles: 0, totalSize: 0, categories: [], metadataFiles: [] },
    },
    middleware: {
      items: [],
      summary: { total: 0, global: 0, routeScoped: 0, withMatchers: 0 },
    },
    pages: [],
    directives: [],
    network: { calls: [], runtime: 'unavailable' },
    ...overrides,
  };
}

test('overview tables summarize the snapshot and omit live status until it exists', () => {
  const overview = buildOverview(emptySnapshot(), null);
  assert.equal(row(overview.project, 'Name').value, 'fixture');
  assert.equal(row(overview.project, 'Root').value, '/work/fixture');
  assert.equal(row(overview.project, 'Generated').value, '2026-12-14T11:00:00.000Z');
  assert.equal(row(overview.project, 'App router').value, 'Detected');
  assert.equal(row(overview.project, 'Pages router').value, 'Not found');
  assert.equal(overview.project.some((entry) => entry.label === 'Next.js'), false);
  assert.equal(row(overview.config, 'Config file').value, 'Not found');
  assert.equal(overview.config.some((entry) => entry.label === 'basePath'), false);
  assert.equal(overview.routes.length, 0);
  assert.equal(overview.components.length, 0);
  assert.equal(overview.packages.length, 0);
  assert.equal(overview.env.length, 0);
  assert.equal(overview.middleware.length, 0);
  assert.equal(overview.assets.length, 0);
  assert.equal(overview.inventory.find((entry) => entry.section === 'env').count, '0');
  assert.equal(overview.inventory.find((entry) => entry.section === 'middleware').count, '0');
  assert.equal(row(overview.network, 'Calls').value, '0');
  assert.equal(row(overview.network, 'Runtime').value, 'Unavailable');
  assert.equal(overview.network.some((entry) => entry.label === 'Status' || entry.label === 'Timing'), false);
  assert.equal(overview.live, null);
  assert.equal(overview.pages.length, 0);
  assert.equal(overview.api.length, 0);
  assert.equal(overview.dataFetching.length, 0);
  assert.equal(
    overview.inventory.some((entry) => entry.section === 'live'),
    false,
  );
  assert.deepEqual(
    overview.inventory.map((entry) => entry.section),
    [
      'routes',
      'pages',
      'layout',
      'components',
      'component-graph',
      'hooks',
      'data-fetching',
      'network',
      'api',
      'middleware',
      'packages',
      'env',
      'assets',
      null,
    ],
  );
});

test('overview tables keep env values out and include live status when a feed is present', () => {
  const snapshot = emptySnapshot({
    nextVersion: '15.1.0',
    routes: [
      { segmentType: 'app', kind: 'page', dataFetching: { renderMode: 'static' }, renderKind: 'server' },
      { segmentType: 'app', kind: 'layout', renderKind: 'server' },
      { segmentType: 'pages', kind: 'api', dataFetching: { renderMode: 'ssr' }, renderKind: 'client' },
    ],
    components: [{}, {}, {}],
    hooks: [{ renderKind: 'client' }],
    componentRuntimeSummary: { client: 1, server: 2 },
    componentGraph: { nodes: [{ dependencies: ['a', 'b'], dependents: [] }] },
    directives: [{ file: 'app/ui.tsx', useClient: true, useServer: false, useCache: true }],
    packages: [
      { name: 'left-pad', version: '1.0.0', kind: 'dependency' },
      { name: 'typescript', version: '5.0.0', kind: 'devDependency' },
    ],
    packageSummary: { dependencies: 4, devDependencies: 1 },
    envVariables: [
      { name: 'NEXT_PUBLIC_SITE', value: 'super-public', source: '.env', file: 'app/page.tsx', line: 2, side: 'client', exposed: true },
      { name: 'SECRET_TOKEN', value: 'super-secret', source: '.env', file: 'lib/db.ts', line: 4, side: 'server', exposed: false },
      { name: 'OTHER', value: 'also-secret', source: '.env.local', file: 'pages/index.tsx', line: 8, side: 'client', exposed: true },
    ],
    middleware: {
      summary: { total: 2, global: 1, routeScoped: 1, withMatchers: 1 },
      items: [
        {
          id: 'mw',
          file: 'middleware.ts',
          kind: 'middleware',
          scope: 'global',
          directory: '.',
          hasConfig: true,
          config: { matchers: ['/admin/:path*'], runtime: 'nodejs' },
          uses: ['rewrite'],
          notes: [],
        },
        {
          id: 'proxy',
          file: 'app/proxy.ts',
          kind: 'proxy',
          scope: 'route',
          directory: 'app',
          hasConfig: false,
          uses: [],
          notes: [],
        },
      ],
    },
    network: {
      runtime: 'unavailable',
      calls: [
        {
          id: 'n1',
          file: 'app/page.tsx',
          line: 4,
          protocol: 'rest',
          library: 'fetch',
          url: '/api/posts',
          method: 'GET',
          status: 'unavailable',
          timing: 'unavailable',
        },
      ],
    },
    apiEndpoints: [{ id: 'api', path: '/api/posts', file: 'app/api/posts/route.ts', source: 'app-route', methods: ['GET', 'POST'] }],
    dataFetching: {
      entries: [
        {
          target: { type: 'route', id: 'page', name: '/blog', file: 'app/blog/page.tsx', segmentType: 'app' },
          serverSources: ['fetch'],
          clientSources: [],
          fetchCalls: [{ id: 'f1', kind: 'fetch', scope: 'server', label: 'GET', order: 0 }],
        },
      ],
    },
    assets: {
      files: [],
      summary: {
        totalFiles: 2,
        totalSize: 1536,
        categories: [{ category: 'image', count: 2, size: 1536 }],
        favicon: '/favicon.ico',
        metadataFiles: [],
      },
    },
    pages: [
      {
        overview: { classification: 'static' },
        rendering: {
          isServerSideRendered: false,
          isStaticGenerated: true,
          isIncrementalStaticRegeneration: false,
          usesClientComponents: true,
          usesStreaming: true,
          usesDeferred: 'unknown',
          dynamicFlag: 'force-static',
        },
        cache: { isCacheable: true },
      },
    ],
    appLayoutTree: {
      id: 'root',
      segment: '',
      type: 'root',
      label: '/',
      routePath: '/',
      files: [],
      children: [
        {
          id: 'blog',
          segment: 'blog',
          type: 'segment',
          label: 'blog',
          routePath: '/blog',
          files: [],
          children: [],
          slots: [],
        },
      ],
      slots: [],
    },
    nextConfig: {
      hasConfigFile: true,
      configFileName: 'next.config.ts',
      basePath: '/docs',
      reactStrictMode: true,
      experimentalFeatures: ['ppr'],
      i18n: { locales: ['en', 'fr'], defaultLocale: 'en' },
    },
  });
  const live = {
    updatedAt: '2026-12-14T11:05:00.000Z',
    targetUrl: 'http://127.0.0.1:3000',
    routes: { appRouter: ['/'], pagesRouter: [] },
    errors: [{ source: 'mcp', message: 'boom' }],
    notice: 'compiled',
    logFilePath: '/tmp/next.log',
  };

  const overview = buildOverview(snapshot, live);
  assert.equal(row(overview.project, 'Next.js').value, '15.1.0');
  assert.equal(row(overview.routes, 'App router').value, '2');
  assert.equal(row(overview.routes, 'Pages router').value, '1');
  assert.equal(row(overview.routes, 'Page').value, '1');
  assert.equal(row(overview.routes, 'API').value, '1');
  assert.equal(row(overview.routes, 'Static').value, '1');
  assert.equal(row(overview.routes, 'SSR').value, '1');
  assert.equal(row(overview.routes, 'Unknown render').value, '1');
  assert.equal(row(overview.components, 'Client').value, '1');
  assert.equal(row(overview.components, 'Server').value, '2');
  assert.equal(row(overview.components, 'Links').value, '2');
  assert.equal(row(overview.components, "Files with 'use client', routes included").value, '1');
  assert.equal(row(overview.components, "Files with 'use cache'").value, '1');
  assert.equal(row(overview.packages, 'In package.json').value, '2');
  assert.equal(row(overview.packages, 'Runtime').value, '4');
  assert.equal(row(overview.packages, 'Dev').value, '1');
  assert.equal(row(overview.env, 'Total').value, '3');
  assert.equal(row(overview.env, 'Exposed').value, '2');
  assert.equal(row(overview.env, 'Server').value, '1');
  assert.equal(overview.env.some((entry) => entry.label === 'Public'), false);
  assert.equal(overview.env.some((entry) => entry.label === '.env'), false);
  assert.equal(row(overview.middleware, 'Total').value, '2');
  assert.equal(row(overview.middleware, 'Global').value, '1');
  assert.equal(row(overview.middleware, 'Route-scoped').value, '1');
  assert.equal(row(overview.middleware, 'Files with matchers').value, '1');
  assert.equal(row(overview.middleware, 'Rewrites').value, '1');
  assert.equal(row(overview.middleware, 'Matchers').value, '/admin/:path*');
  assert.equal(row(overview.network, 'Runtime').value, 'Unavailable');
  assert.equal(row(overview.network, 'REST').value, '1');
  assert.equal(row(overview.network, 'With URL').value, '1');
  assert.equal(row(overview.assets, 'Public files').value, '2');
  assert.equal(row(overview.assets, 'Public size').value, '1.5 KB');
  assert.equal(row(overview.assets, 'Images').value, '2 · 1.5 KB');
  assert.equal(row(overview.pages, 'Static').value, '1');
  assert.equal(row(overview.pages, 'Static generated').value, '1');
  assert.equal(row(overview.pages, 'Dynamic force-static').value, '1');
  assert.equal(row(overview.api, 'Endpoints').value, '1');
  assert.equal(row(overview.api, 'Pages API').value, '0');
  assert.equal(row(overview.api, 'GET').value, '1');
  assert.equal(row(overview.api, 'POST').value, '1');
  assert.equal(overview.api.some((entry) => entry.label === 'PUT'), false);
  assert.equal(row(overview.dataFetching, 'Fetch calls').value, '1');
  assert.equal(row(overview.dataFetching, 'Server calls').value, '1');
  assert.equal(row(overview.dataFetching, 'Client calls').value, '0');
  assert.equal(row(overview.config, 'basePath').value, '/docs');
  assert.equal(row(overview.config, 'React strict mode').value, 'Enabled');
  assert.equal(row(overview.config, 'Locales').value, 'en, fr (default en)');
  assert.equal(row(overview.config, 'Experimental').value, 'ppr');
  assert.equal(overview.config.some((entry) => entry.label === 'trailingSlash'), false);
  assert.equal(row(overview.live, 'Target').value, 'http://127.0.0.1:3000');
  assert.equal(row(overview.live, 'Updated').value, '2026-12-14T11:05:00.000Z');
  assert.equal(row(overview.live, 'App routes').value, '1');
  assert.equal(row(overview.live, 'Pages routes').value, '0');
  assert.equal(row(overview.live, 'Browser errors').value, '1');
  assert.equal(row(overview.live, 'Notice').value, 'compiled');
  assert.equal(row(overview.live, 'Log file').value, '/tmp/next.log');

  const routes = overview.inventory.find((entry) => entry.section === 'routes');
  const env = overview.inventory.find((entry) => entry.section === 'env');
  const packages = overview.inventory.find((entry) => entry.section === 'packages');
  const middleware = overview.inventory.find((entry) => entry.section === 'middleware');
  const components = overview.inventory.find((entry) => entry.section === 'components');
  const liveRow = overview.inventory.find((entry) => entry.section === 'live');
  assert.equal(routes.detail, '2 app · 1 pages');
  assert.equal(components.detail, '1 client · 2 server');
  assert.equal(packages.detail, '4 runtime · 1 dev');
  assert.equal(env.detail, '2 exposed · 1 server');
  assert.equal(middleware.detail, '1 global · 1 route · 1 matcher');
  assert.equal(liveRow.count, '1');
  assert.equal(liveRow.detail, '1 browser errors · 0 log errors · 0 compilation issues');

  const encoded = JSON.stringify(overview);
  assert.doesNotMatch(encoded, /SECRET_TOKEN/);
  assert.doesNotMatch(encoded, /NEXT_PUBLIC_SITE/);
  assert.doesNotMatch(encoded, /super-secret/);
  assert.doesNotMatch(encoded, /super-public/);
  assert.doesNotMatch(encoded, /also-secret/);
  assert.doesNotMatch(encoded, /\/api\/posts/);
  assert.equal(overview.inventory.some((entry) => entry.label === 'Lighthouse'), false);
});

test('the overview panel renders compact tables and leaves the published version alone', async () => {
  const pkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '2.1.0');

  const panel = await readFile(path.join(repoRoot, 'src/client/panels/OverviewPanel.tsx'), 'utf8');
  assert.match(panel, /<table/);
  assert.match(panel, /buildOverview/);
  assert.match(panel, /Live status/);
  assert.match(panel, /live: LiveMcpSnapshot \| null/);
  assert.doesNotMatch(panel, /text-2xl/);
  assert.doesNotMatch(panel, /MetaGrid/);

  const app = await readFile(path.join(repoRoot, 'src/client/App.tsx'), 'utf8');
  assert.match(app, /<OverviewPanel snapshot=\{current\(\)\} live=\{live\(\)\} logs=\{logs\(\)\} onOpen=\{setSection\} \/>/);

  const ui = await readFile(path.join(repoRoot, 'src/client/components/ui.tsx'), 'utf8');
  assert.doesNotMatch(ui, /function MetaGrid/);
});
