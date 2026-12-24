import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { describeBoundary, middlewareSequences } from '../dist/ui/middleware.js';
import { buildOverview } from '../dist/ui/overview.js';
import { buildPackageInventory, defaultPackageFilters, filterPackageInventory } from '../dist/ui/packageInventory.js';
import { buildPackageGraph, packageNameFromSpecifier, packageNote } from '../dist/ui/packages.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('package notes name Next.js and known framework packages only', () => {
  assert.equal(packageNote('next'), 'Next.js');
  assert.equal(packageNote('react'), 'React');
  assert.equal(packageNote('react-dom'), 'React DOM');
  assert.equal(packageNote('eslint-config-next'), 'Next.js ESLint config');
  assert.equal(packageNote('@next/bundle-analyzer'), 'Next.js bundle analyzer');
  assert.equal(packageNote('@next/swc-linux-x64-gnu'), 'Next.js package');
  assert.equal(packageNote('left-pad'), undefined);
  assert.equal(packageNote('typescript'), undefined);
  assert.equal(packageNote('zod', true), 'Optional peer.');
  assert.equal(packageNote('react', true), 'React. Optional peer.');
  assert.doesNotMatch(JSON.stringify(packageNote('next') ?? ''), /vulnerab|CVE/i);
});

test('proxy runtime is nodejs and middleware defaults to edge', () => {
  const proxy = describeBoundary({
    kind: 'proxy',
    file: 'proxy.ts',
    hasMatchers: true,
    exportNames: ['proxy'],
    parsed: true,
  });
  assert.equal(proxy.runtime, 'nodejs');
  assert.match(proxy.notes.join(' '), /Replaces middleware/);
  assert.equal(proxy.notes.some((note) => note.includes('rejects a runtime')), false);

  const configured = describeBoundary({
    kind: 'proxy',
    file: 'proxy.ts',
    configuredRuntime: 'nodejs',
    hasMatchers: true,
    exportNames: ['proxy'],
    parsed: true,
  });
  assert.equal(configured.runtime, 'nodejs');
  assert.match(configured.notes.join(' '), /rejects a runtime setting on proxy/);

  const misplaced = describeBoundary({
    kind: 'proxy',
    file: 'app/proxy.ts',
    hasMatchers: false,
    exportNames: ['default'],
    parsed: true,
  });
  assert.match(misplaced.notes.join(' '), /project root or in src/);
  assert.match(misplaced.notes.join(' '), /every request/);

  const edge = describeBoundary({
    kind: 'middleware',
    file: 'src/middleware.ts',
    hasMatchers: true,
    exportNames: ['middleware'],
    parsed: true,
  });
  assert.equal(edge.runtime, 'edge');
  assert.match(edge.notes.join(' '), /replaces it with proxy/);

  const nodeMiddleware = describeBoundary({
    kind: 'middleware',
    file: 'middleware.ts',
    configuredRuntime: 'nodejs',
    hasMatchers: true,
    exportNames: ['middleware'],
    parsed: true,
  });
  assert.equal(nodeMiddleware.runtime, 'nodejs');

  const legacyEdge = describeBoundary({
    kind: 'middleware',
    file: 'middleware.ts',
    configuredRuntime: 'experimental-edge',
    hasMatchers: true,
    exportNames: ['default'],
    parsed: true,
  });
  assert.equal(legacyEdge.runtime, 'edge');

  const unread = describeBoundary({
    kind: 'proxy',
    file: 'proxy.ts',
    hasMatchers: false,
    exportNames: [],
    parsed: false,
  });
  assert.equal(unread.notes.some((note) => note.includes('Missing a proxy')), false);
});

test('middleware sequences keep matcher source order', () => {
  const sequences = middlewareSequences([
    {
      id: 'middleware:src/middleware.ts',
      file: 'src/middleware.ts',
      kind: 'middleware',
      scope: 'global',
      directory: 'src',
      hasConfig: false,
      runtime: 'edge',
      matches: [],
      uses: [],
      notes: ['No matcher. Runs on every request.'],
    },
    {
      id: 'proxy:proxy.ts',
      file: 'proxy.ts',
      kind: 'proxy',
      scope: 'global',
      directory: '',
      hasConfig: true,
      config: { matchers: ['/z-first', '/a-second'] },
      runtime: 'nodejs',
      matches: [
        { matcher: '/z-first', path: '/z-first' },
        {
          matcher: '/a-second · locale false · has header Authorization=Bearer Token',
          path: '/a-second',
        },
      ],
      uses: ['redirect'],
      notes: ['Next.js 16 proxy. Replaces middleware.'],
    },
  ]);

  assert.deepEqual(
    sequences.map((item) => item.file),
    ['proxy.ts', 'src/middleware.ts'],
  );
  const proxy = sequences[0];
  assert.equal(proxy.kind, 'proxy');
  assert.equal(proxy.runtime, 'nodejs');
  assert.deepEqual(
    proxy.rules.map((rule) => rule.path),
    ['/z-first', '/a-second'],
  );
  assert.equal(proxy.rules[0].order, 1);
  assert.equal(proxy.rules[1].order, 2);
  assert.match(proxy.rules[1].matcher, /locale false/);
  assert.match(proxy.note, /Replaces middleware/);
  const middleware = sequences[1];
  assert.equal(middleware.runtime, 'edge');
  assert.deepEqual(middleware.rules, [{ order: 1, matcher: '', path: 'Every request' }]);
});

test('the package graph links the project to declared packages and does not invent edges', () => {
  assert.equal(packageNameFromSpecifier('next/server'), 'next');
  assert.equal(packageNameFromSpecifier('@next/env/loader'), '@next/env');
  assert.equal(packageNameFromSpecifier('./local'), null);
  assert.equal(packageNameFromSpecifier('node:fs'), null);

  const graph = buildPackageGraph(
    'fixture-app',
    [
      { name: 'next', version: '16.0.1', kind: 'dependency', note: 'Next.js' },
      { name: 'react', version: '^19.0.0', kind: 'dependency', note: 'React' },
      { name: 'react', version: '^19.0.0', kind: 'peer', note: 'React' },
      { name: 'left-pad', version: '1.3.0', kind: 'dependency' },
    ],
    [
      { file: 'app/page.tsx', specifier: 'next/font' },
      { file: 'proxy.ts', specifier: 'next/server' },
      { file: 'app/page.tsx', specifier: 'react' },
      { file: 'app/page.tsx', specifier: './Button' },
    ],
  );

  const project = graph.nodes.find((node) => node.role === 'project');
  assert.equal(project.name, 'fixture-app');
  const next = graph.nodes.find((node) => node.name === 'next');
  assert.equal(next.version, '16.0.1');
  assert.equal(next.kind, 'dependency');
  assert.equal(next.note, 'Next.js');
  assert.deepEqual(
    next.importedBy.map((use) => use.specifier),
    ['next/font', 'next/server'],
  );
  assert.equal(graph.nodes.find((node) => node.name === 'left-pad').importedBy.length, 0);
  assert.equal(
    graph.edges.some((edge) => edge.source === 'project' && edge.target === 'pkg:dependency:next' && edge.relation === 'dependency'),
    true,
  );
  assert.equal(graph.edges.filter((edge) => edge.relation === 'same-name').length, 1);
  assert.equal(
    graph.edges.some((edge) => edge.source.includes('next') && edge.target.includes('react')),
    false,
  );
  assert.equal(graph.nodes.some((node) => node.name === 'Button'), false);
});

test('a scan classifies package.json fields and reads proxy matchers from one file', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-pkg-'));
  try {
    await mkdir(path.join(root, 'app'), { recursive: true });
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'fixture-app',
        dependencies: {
          next: '16.0.1',
          react: '^19.0.0',
          'react-dom': '^19.0.0',
          'left-pad': '1.3.0',
        },
        devDependencies: {
          typescript: '^5.9.3',
          'eslint-config-next': '16.0.1',
          '@next/bundle-analyzer': '16.0.1',
        },
        peerDependencies: {
          react: '^19.0.0',
          zod: '^3.0.0',
        },
        peerDependenciesMeta: {
          zod: { optional: true },
        },
      }),
    );
    await writeFile(path.join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }\n');
    await writeFile(
      path.join(root, 'middleware.ts'),
      [
        "import { NextResponse } from 'next/server';",
        'const hidden = "/secret";',
        "export const runtime = 'nodejs';",
        'export const config = {',
        '  matcher: [',
        '    hidden,',
        "    '/about',",
        '    {',
        "      source: '/api/:path*',",
        '      locale: false,',
        "      has: [{ type: 'header', key: 'Authorization', value: 'Bearer Token' }],",
        "      missing: [{ type: 'cookie', key: 'session' }],",
        '    },',
        '  ],',
        '};',
        'export function middleware() {',
        "  return NextResponse.rewrite(new URL('/home', 'http://localhost'));",
        '}',
        '',
      ].join('\n'),
    );
    await writeFile(
      path.join(root, 'proxy.ts'),
      [
        "import { NextResponse } from 'next/server';",
        'export const config = {',
        "  runtime: 'nodejs',",
        "  matcher: '/dashboard/:path*',",
        '};',
        'export function proxy(request) {',
        "  return NextResponse.redirect(new URL('/login', request.url));",
        '}',
        '',
      ].join('\n'),
    );
    await writeFile(
      path.join(root, 'app', 'proxy.ts'),
      'export default function proxy() { return null; }\n',
    );

    const snapshot = await new ProjectIndex(root).coldScan();
    assert.equal(snapshot.nextVersion, '16.0.1');
    assert.deepEqual(snapshot.packageSummary, {
      dependencies: 4,
      devDependencies: 3,
      peerDependencies: 2,
    });

    const byName = (name, kind) => snapshot.packages.find((pkg) => pkg.name === name && pkg.kind === kind);
    assert.equal(byName('next', 'dependency').note, 'Next.js');
    assert.equal(byName('next', 'dependency').version, '16.0.1');
    assert.equal(byName('react', 'dependency').note, 'React');
    assert.equal(byName('react', 'peer').note, 'React');
    assert.equal(byName('react-dom', 'dependency').note, 'React DOM');
    assert.equal(byName('eslint-config-next', 'devDependency').note, 'Next.js ESLint config');
    assert.equal(byName('@next/bundle-analyzer', 'devDependency').note, 'Next.js bundle analyzer');
    assert.equal(byName('zod', 'peer').note, 'Optional peer.');
    assert.equal(byName('zod', 'peer').version, '^3.0.0');
    assert.equal(byName('left-pad', 'dependency').note, undefined);
    assert.equal(byName('typescript', 'devDependency').kind, 'devDependency');
    assert.equal(byName('typescript', 'devDependency').note, undefined);
    assert.equal(
      snapshot.packages.some((pkg) => /vulnerab|CVE/i.test(`${pkg.note ?? ''} ${pkg.version}`)),
      false,
    );

    const middleware = snapshot.middleware.items.find((item) => item.file === 'middleware.ts');
    assert.equal(middleware.kind, 'middleware');
    assert.equal(middleware.runtime, 'nodejs');
    assert.deepEqual(
      middleware.matches.map((match) => match.path),
      ['/about', '/api/:path*'],
    );
    assert.equal(middleware.matches[1].matcher.includes('locale false'), true);
    assert.equal(middleware.matches[1].matcher.includes('header Authorization=Bearer Token'), true);
    assert.equal(middleware.matches[1].matcher.includes('cookie session'), true);
    assert.equal(middleware.matches.some((match) => match.path === '/secret'), false);
    assert.deepEqual(middleware.config.matchers, ['/about', '/api/:path*']);
    assert.equal(middleware.config.runtime, undefined);

    const proxy = snapshot.middleware.items.find((item) => item.file === 'proxy.ts');
    assert.equal(proxy.kind, 'proxy');
    assert.equal(proxy.runtime, 'nodejs');
    assert.equal(proxy.config.runtime, 'nodejs');
    assert.deepEqual(proxy.matches, [{ matcher: '/dashboard/:path*', path: '/dashboard/:path*' }]);
    assert.match(proxy.notes.join(' '), /rejects a runtime setting on proxy/);

    const nested = snapshot.middleware.items.find((item) => item.file === 'app/proxy.ts');
    assert.equal(nested.runtime, 'nodejs');
    assert.deepEqual(nested.matches, []);
    assert.match(nested.notes.join(' '), /project root or in src/);
    assert.match(nested.notes.join(' '), /every request/);

    const sequences = middlewareSequences(snapshot.middleware.items);
    assert.deepEqual(
      sequences.map((item) => item.file),
      ['proxy.ts', 'app/proxy.ts', 'middleware.ts'],
    );
    const proxySequence = sequences.find((item) => item.file === 'proxy.ts');
    assert.equal(proxySequence.kind, 'proxy');
    assert.equal(proxySequence.runtime, 'nodejs');
    assert.deepEqual(proxySequence.rules, [{ order: 1, matcher: '/dashboard/:path*', path: '/dashboard/:path*' }]);
    const nestedSequence = sequences.find((item) => item.file === 'app/proxy.ts');
    assert.deepEqual(nestedSequence.rules, [{ order: 1, matcher: '', path: 'Every request' }]);
    const middlewareSequence = sequences.find((item) => item.file === 'middleware.ts');
    assert.deepEqual(
      middlewareSequence.rules.map((rule) => rule.path),
      ['/about', '/api/:path*'],
    );

    const nextNode = snapshot.packageGraph.nodes.find((node) => node.name === 'next' && node.kind === 'dependency');
    assert.equal(nextNode.version, '16.0.1');
    assert.ok(nextNode.importedBy.some((use) => use.file === 'middleware.ts' && use.specifier === 'next/server'));
    assert.ok(nextNode.importedBy.some((use) => use.file === 'proxy.ts' && use.specifier === 'next/server'));
    assert.equal(snapshot.packageGraph.nodes.find((node) => node.name === 'left-pad').importedBy.length, 0);
    assert.equal(snapshot.packageGraph.edges.filter((edge) => edge.relation === 'same-name').length, 1);
    assert.equal(
      snapshot.packageGraph.edges.some((edge) => String(edge.source).includes('next') && String(edge.target).includes('react')),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('overview counts peers without changing a snapshot that has none', () => {
  const withPeers = buildOverview(
    {
      generatedAt: '2026-12-14T11:00:00.000Z',
      projectName: 'fixture',
      projectRoot: '/work/fixture',
      hasAppDir: false,
      hasPagesDir: false,
      routes: [],
      components: [],
      hooks: [],
      apiEndpoints: [],
      componentGraph: { nodes: [] },
      componentRuntimeSummary: { client: 0, server: 0 },
      packages: [
        { name: 'next', version: '16.0.1', kind: 'peer', note: 'Next.js' },
      ],
      packageSummary: { dependencies: 0, devDependencies: 0, peerDependencies: 1 },
      envVariables: [],
      dataFetching: { entries: [] },
      assets: { files: [], summary: { totalFiles: 0, totalSize: 0, categories: [], metadataFiles: [] } },
      middleware: { items: [], summary: { total: 0, global: 0, routeScoped: 0, withMatchers: 0 } },
      pages: [],
      directives: [],
      network: { calls: [], runtime: 'unavailable' },
    },
    null,
  );
  assert.equal(withPeers.packages.find((row) => row.label === 'Peer').value, '1');
  assert.equal(withPeers.inventory.find((row) => row.section === 'packages').detail, '0 runtime · 0 dev · 1 peer');
});

test('package inventory combines declaration types, workspace packages, and source-file references', () => {
  const packages = [
    { name: 'react', version: '^19.0.0', kind: 'dependency' },
    { name: 'react', version: '>=18', kind: 'peer' },
    { name: 'vitest', version: '^4.0.0', kind: 'devDependency' },
    { name: '@demo/theme', version: 'workspace:*', kind: 'dependency' },
  ];
  const packageGraph = buildPackageGraph('app', packages, [
    { file: 'app/page.tsx', specifier: 'react' },
    { file: 'app/page.tsx', specifier: 'react/jsx-runtime' },
    { file: 'app/layout.tsx', specifier: 'react' },
  ]);
  const workspace = {
    root: '/demo', app: 'apps/web', sharedPackages: ['@demo/ui'],
    packageUses: { '@demo/ui': [{ file: 'app/page.tsx', specifier: '@demo/ui/button' }] },
  };
  const rows = buildPackageInventory({ packages, packageGraph, workspace });
  const names = (filters) => filterPackageInventory(rows, { ...defaultPackageFilters(), ...filters }).map((pkg) => pkg.name);
  assert.deepEqual(rows.map((pkg) => pkg.name), ['@demo/theme', '@demo/ui', 'react', 'vitest']);
  assert.deepEqual(rows.find((pkg) => pkg.name === 'react').declarations.map((entry) => entry.version), ['^19.0.0', '>=18']);
  assert.deepEqual(rows.find((pkg) => pkg.name === 'react').files, [
    { file: 'app/layout.tsx', specifiers: ['react'] },
    { file: 'app/page.tsx', specifiers: ['react', 'react/jsx-runtime'] },
  ]);
  assert.deepEqual(names({ query: 'REACT page.tsx', type: 'peer', usage: 'imported' }), ['react']);
  assert.deepEqual(names({ query: '>=18' }), ['react']);
  assert.deepEqual(names({ query: 'jsx-runtime', type: 'devDependency' }), []);
  assert.deepEqual(names({ type: 'workspace', usage: 'imported' }), ['@demo/ui']);
  assert.deepEqual(names({ type: 'workspace', usage: 'unreferenced' }), ['@demo/theme']);
  assert.deepEqual(names({ usage: 'unreferenced' }), ['@demo/theme', 'vitest']);
  assert.deepEqual(names({ query: '@demo/ui/button' }), ['@demo/ui']);
  assert.deepEqual(names({ usage: 'imported', sort: 'references' }), ['react', '@demo/ui']);
  const legacy = buildPackageInventory({ packages, packageGraph, workspace: { ...workspace, packageUses: undefined } });
  assert.equal(legacy.find((pkg) => pkg.name === '@demo/ui').imported, true);
});

test('package and middleware panels expose a package table and matcher sequence', async () => {
  const pkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '2.0.0');

  const packages = await readFile(path.join(repoRoot, 'src/client/panels/PackagesPanel.tsx'), 'utf8');
  assert.match(packages, /<table aria-label="Package inventory"/);
  assert.match(packages, /Dependency type/);
  assert.match(packages, /Source usage/);
  assert.doesNotMatch(packages, /cytoscape|vulnerab|CVE/);

  const middleware = await readFile(path.join(repoRoot, 'src/client/panels/MiddlewarePanel.tsx'), 'utf8');
  assert.match(middleware, /<ol/);
  assert.match(middleware, /middlewareSequences/);
  assert.match(middleware, /\{item\.file\}/);
  assert.match(middleware, /\{item\.kind\}/);
  assert.match(middleware, /\{item\.runtime\}/);
  assert.match(middleware, /rule\.path/);
  assert.doesNotMatch(middleware, /<table|StatGrid|text-2xl|text-xl|rounded-xl/);

  const overview = await readFile(path.join(repoRoot, 'src/client/panels/OverviewPanel.tsx'), 'utf8');
  assert.match(overview, /<table/);
  const network = await readFile(path.join(repoRoot, 'src/client/panels/NetworkPanel.tsx'), 'utf8');
  assert.match(network, /Unavailable/);
});
