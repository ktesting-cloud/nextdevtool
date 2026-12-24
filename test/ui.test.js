import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { publishEnvVariables, redactSnapshotEnv } from '../dist/ui/env.js';
import { formatBytes, humanize, summarizeLayout } from '../dist/ui/format.js';
import { DASHBOARD_SECTIONS } from '../dist/ui/sections.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('env rows keep names and read sites and drop values', () => {
  const published = publishEnvVariables([
    { name: 'SECRET', value: 'super-secret', source: '.env', file: 'lib/db.ts', line: 3, side: 'server' },
    { name: '', value: 'also-secret', file: 'lib/db.ts', line: 4, side: 'server' },
    { name: 'BLANK', file: '   ', line: 1, side: 'client' },
    { name: 'NO_LINE', file: 'app/page.tsx', line: 0, side: 'server' },
    { name: 'SECRET', file: 'lib/db.ts', line: 3, side: 'server', exposed: true },
    { name: 'NEXT_PUBLIC_SITE', value: 'https://example.com', file: 'app/badge.tsx', line: 2, side: 'client', exposed: false },
  ]);
  assert.deepEqual(published, [
    { name: 'NEXT_PUBLIC_SITE', file: 'app/badge.tsx', line: 2, side: 'client', exposed: true },
    { name: 'SECRET', file: 'lib/db.ts', line: 3, side: 'server', exposed: false },
  ]);
  assert.equal(Object.hasOwn(published[0], 'value'), false);
  assert.equal(Object.hasOwn(published[1], 'value'), false);

  const redacted = redactSnapshotEnv({
    projectName: 'fixture',
    envVariables: [
      { name: 'SECRET', value: 'super-secret', source: '.env', file: 'lib/db.ts', line: 3, side: 'server' },
      { name: 'EMPTY', value: '', file: '', line: 1, side: 'server' },
      { name: 'NEXT_PUBLIC_SITE', value: 'https://example.com', file: 'app/badge.tsx', line: 2, side: 'client' },
    ],
  });
  assert.equal(redacted.envVariables.length, 2);
  assert.equal(redacted.envVariables[1].name, 'SECRET');
  assert.equal(redacted.envVariables[1].exposed, false);
  assert.equal(redacted.envVariables[0].exposed, true);
  assert.equal(redacted.projectName, 'fixture');
  const encoded = JSON.stringify(redacted);
  assert.doesNotMatch(encoded, /super-secret/);
  assert.doesNotMatch(encoded, /example\.com/);
  assert.doesNotMatch(encoded, /"value"/);
});

test('formatting helpers keep route and asset labels stable', () => {
  assert.equal(formatBytes(12), '12 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(10 * 1024 * 1024), '10 MB');
  assert.equal(humanize('client-routed'), 'Client Routed');
  assert.equal(
    summarizeLayout({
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
          slots: [{ id: 'slot', segment: '@modal', type: 'slot', label: '@modal', routePath: '', files: [], children: [], slots: [] }],
        },
      ],
      slots: [],
    }).total,
    2,
  );
});

test('the vite client is a Solid dashboard covering every panel', async () => {
  const pkg = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '2.1.0');
  assert.equal(pkg.dependencies.react, undefined);
  assert.equal(pkg.dependencies['react-dom'], undefined);
  assert.equal(pkg.devDependencies['solid-js'] !== undefined, true);
  assert.equal(pkg.devDependencies.cytoscape, undefined);
  assert.equal(pkg.devDependencies.vite !== undefined, true);
  assert.equal(pkg.devDependencies.tailwindcss !== undefined, true);
  assert.deepEqual(
    DASHBOARD_SECTIONS.map((section) => section.id),
    [
      'overview',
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
      'live',
    ],
  );
  assert.equal(DASHBOARD_SECTIONS.find((section) => section.id === 'api').label, 'API explorer');

  const html = await readFile(path.join(repoRoot, 'dist/public/index.html'), 'utf8');
  assert.match(html, /src="\/assets\/bundle\.js"/);
  assert.match(html, /\/assets\/bundle\.css/);

  const bundle = await readFile(path.join(repoRoot, 'dist/public/assets/bundle.js'), 'utf8');
  for (const section of DASHBOARD_SECTIONS) {
    assert.ok(bundle.includes(section.label), `bundle is missing the ${section.label} panel`);
  }
  assert.doesNotMatch(bundle, /cytoscape/);
  assert.match(bundle, /Exposed/);
  assert.doesNotMatch(bundle, /••••••••/);
  assert.doesNotMatch(bundle, /react-dom/);
  assert.doesNotMatch(bundle, /super-secret/);

  const app = await readFile(path.join(repoRoot, 'src/client/App.tsx'), 'utf8');
  assert.match(app, /<aside|Sidebar/);
  assert.doesNotMatch(app, /tablist/);
  const networkPanel = await readFile(path.join(repoRoot, 'src/client/panels/NetworkPanel.tsx'), 'utf8');
  assert.match(networkPanel, /Unavailable/);
  assert.match(networkPanel, /Method or protocol/);
  assert.match(bundle, /Unavailable/);
  assert.match(bundle, /Dashboard sections/);

  const envPanel = await readFile(path.join(repoRoot, 'src/client/panels/EnvPanel.tsx'), 'utf8');
  assert.match(envPanel, /publishEnvVariables/);
  assert.match(envPanel, /row\.file/);
  assert.match(envPanel, /row\.line/);
  assert.match(envPanel, /row\.exposed/);
  assert.match(envPanel, /Exposed/);
  assert.doesNotMatch(envPanel, /maskEnvValue/);
  assert.doesNotMatch(envPanel, /maskedValue/);
  const relationships = await readFile(path.join(repoRoot, 'src/client/panels/ComponentRelationshipsPanel.tsx'), 'utf8');
  assert.match(relationships, /<table aria-label="Component relationships"/);
  assert.match(relationships, /Relationship direction/);
  assert.match(relationships, /formatDataCall/);
  assert.match(relationships, /hooksCalled/);
  assert.match(relationships, /importedBy/);
  assert.match(relationships, /renderedBy/);
  assert.match(relationships, /dataCalls/);
  const snapshot = await readFile(path.join(repoRoot, 'src/client/snapshot.ts'), 'utf8');
  assert.match(snapshot, /redactSnapshotEnv/);
  assert.match(snapshot, /\/api\/events/);
  assert.match(snapshot, /addEventListener\('mcp'/);
  assert.match(snapshot, /addEventListener\('log'/);
  assert.match(bundle, /Route comparison/);
  assert.match(bundle, /Browser errors/);
  assert.match(bundle, /Live logs/);

  const routesPanel = await readFile(path.join(repoRoot, 'src/client/panels/RoutesPanel.tsx'), 'utf8');
  const pagesPanel = await readFile(path.join(repoRoot, 'src/client/panels/PagesPanel.tsx'), 'utf8');
  const routeTree = await readFile(path.join(repoRoot, 'src/client/components/RouteTree.tsx'), 'utf8');
  assert.match(routesPanel, /<RouteTree/);
  assert.match(pagesPanel, /<RouteTree/);
  assert.doesNotMatch(routesPanel, /<table/);
  assert.doesNotMatch(pagesPanel, /<table/);
  assert.doesNotMatch(routeTree, /<table/);
  assert.match(routeTree, /Layouts above/);
  assert.match(bundle, /Layouts above/);
  assert.match(bundle, /use cache/);
});
