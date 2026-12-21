import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';
import { parseSource } from '../dist/analyzer/sourceFacts.js';
import { SnapshotWatcher } from '../dist/watcher/snapshotWatcher.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function makeProject() {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-scan-'));
  await mkdir(path.join(root, 'src', 'components'), { recursive: true });
  await mkdir(path.join(root, 'src', 'ui'), { recursive: true });
  await mkdir(path.join(root, 'app', 'cached'), { recursive: true });
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify(
      {
        name: 'fixture-app',
        dependencies: { next: '16.0.1' },
        exports: { './icon': './src/components/Icon.tsx' },
      },
      null,
      2,
    ),
  );
  await writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          baseUrl: '.',
          paths: { '@/*': ['./src/*'] },
        },
      },
      null,
      2,
    ),
  );
  await writeFile(
    path.join(root, 'src', 'ui', 'Button.tsx'),
    'export default function Button() { return null; }\n',
  );
  await writeFile(
    path.join(root, 'src', 'components', 'Icon.tsx'),
    'export function Icon() { return null; }\n',
  );
  await writeFile(
    path.join(root, 'src', 'components', 'Card.tsx'),
    [
      "import Button from '@/ui/Button';",
      "import { Icon } from 'fixture-app/icon';",
      'export function Card() {',
      '  return <Button />;',
      '}',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'src', 'components', 'actions.ts'),
    "'use server';\nexport async function save() { return 1; }\n",
  );
  await writeFile(
    path.join(root, 'src', 'components', 'Cached.tsx'),
    "export function Cached() {\n  'use cache';\n  return null;\n}\n",
  );
  await writeFile(
    path.join(root, 'app', 'page.tsx'),
    "// client boundary\n'use client';\nexport default function Page() { return null; }\n",
  );
  await writeFile(
    path.join(root, 'app', 'cached', 'page.tsx'),
    "'use cache';\nexport default function Page() { return null; }\n",
  );
  await writeFile(
    path.join(root, 'proxy.ts'),
    [
      "import { NextResponse } from 'next/server';",
      'export const config = {',
      "  matcher: ['/dashboard/:path*', '/api/:path*'],",
      "  runtime: 'nodejs',",
      '};',
      'export function proxy(request) {',
      "  return NextResponse.redirect(new URL('/login', request.url));",
      '}',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(root, 'src', 'proxy.ts'),
    [
      "import { NextResponse } from 'next/server';",
      'export function proxy() {',
      '  return NextResponse.next();',
      '}',
      '',
    ].join('\n'),
  );
  return root;
}

function byFile(items, file) {
  return items.find((item) => item.file === file);
}

test('oxc scan resolves aliases and exports and reads directives', async () => {
  const root = await makeProject();
  try {
    const index = new ProjectIndex(root);
    const snapshot = await index.coldScan();
    assert.ok(index.parsedFiles.includes('src/components/Card.tsx'));
    assert.ok(index.parsedFiles.includes('proxy.ts'));
    assert.equal(new Set(index.parsedFiles).size, index.parsedFiles.length);

    const card = byFile(snapshot.componentGraph.nodes, 'src/components/Card.tsx');
    assert.ok(card);
    assert.ok(card.dependencies.includes('component:src/ui/Button.tsx'));
    assert.ok(card.dependencies.includes('component:src/components/Icon.tsx'));
    assert.ok(byFile(snapshot.componentGraph.nodes, 'src/ui/Button.tsx'));
    assert.equal(card.renderKind, 'server');

    const page = byFile(snapshot.routes, 'app/page.tsx');
    assert.equal(page.renderKind, 'client');
    assert.equal(page.directives.useClient, true);
    assert.equal(page.directives.useServer, false);

    const cachedRoute = byFile(snapshot.routes, 'app/cached/page.tsx');
    assert.equal(cachedRoute.directives.useCache, true);
    assert.ok(cachedRoute.dataFetching.sources.includes("'use cache'"));
    const cachedPage = snapshot.pages.find((item) => item.routeId === cachedRoute.id);
    assert.match(cachedPage.cache.reason, /use cache/);

    const actions = byFile(snapshot.directives, 'src/components/actions.ts');
    assert.equal(actions.useServer, true);
    assert.equal(actions.useClient, false);
    assert.equal(actions.useCache, false);
    const cachedComponent = byFile(snapshot.directives, 'src/components/Cached.tsx');
    assert.equal(cachedComponent.useCache, true);
    assert.equal(byFile(snapshot.directives, 'app/page.tsx').useClient, true);

    const proxies = snapshot.middleware.items.filter((item) => item.kind === 'proxy');
    assert.equal(proxies.length, 2);
    const rootProxy = byFile(proxies, 'proxy.ts');
    assert.equal(rootProxy.scope, 'global');
    assert.deepEqual(rootProxy.config.matchers, ['/dashboard/:path*', '/api/:path*']);
    assert.equal(rootProxy.config.runtime, 'nodejs');
    assert.ok(rootProxy.uses.includes('redirect'));
    const srcProxy = byFile(proxies, 'src/proxy.ts');
    assert.equal(srcProxy.scope, 'global');
    assert.ok(srcProxy.uses.includes('next'));

    const before = index.parsedFiles.length;
    const cardPath = path.join(root, 'src', 'components', 'Card.tsx');
    await writeFile(
      cardPath,
      "'use client';\nimport Button from '@/ui/Button';\nimport { Icon } from 'fixture-app/icon';\nexport function Card() { return null; }\n",
    );
    const updated = await index.applyChange('change', cardPath);
    assert.equal(index.parsedFiles.length, before + 1);
    assert.equal(index.parsedFiles.at(-1), 'src/components/Card.tsx');
    const updatedCard = byFile(updated.componentGraph.nodes, 'src/components/Card.tsx');
    assert.equal(updatedCard.renderKind, 'client');
    assert.equal(updatedCard.directives.useClient, true);
    assert.ok(updatedCard.dependencies.includes('component:src/ui/Button.tsx'));
    assert.equal(byFile(updated.componentGraph.nodes, 'src/ui/Button.tsx').renderKind, 'server');

    const parsedBeforeExports = index.parsedFiles.length;
    const pkgPath = path.join(root, 'package.json');
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
    pkg.exports = { './icon': './src/missing.tsx' };
    await writeFile(pkgPath, JSON.stringify(pkg));
    const relinked = await index.applyChange('change', pkgPath);
    assert.equal(index.parsedFiles.length, parsedBeforeExports);
    const relinkedCard = byFile(relinked.componentGraph.nodes, 'src/components/Card.tsx');
    assert.equal(relinkedCard.dependencies.includes('component:src/components/Icon.tsx'), false);
    assert.ok(relinkedCard.dependencies.includes('component:src/ui/Button.tsx'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a save parses only the changed file', async () => {
  const root = await makeProject();
  const watcher = new SnapshotWatcher(root);
  try {
    await watcher.start();
    const before = watcher.filesParsed.length;
    assert.ok(before > 1);

    let seen = 0;
    const updated = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('snapshot did not update')), 5000);
      const stop = watcher.onSnapshot((snapshot) => {
        seen += 1;
        if (seen === 1) return;
        clearTimeout(timer);
        stop();
        resolve(snapshot);
      });
      writeFile(
        path.join(root, 'src', 'ui', 'Button.tsx'),
        "'use client';\nexport default function Button() { return null; }\n",
      ).catch(reject);
    });

    const added = watcher.filesParsed.slice(before);
    assert.ok(added.length >= 1);
    assert.ok(added.every((file) => file === 'src/ui/Button.tsx'));
    assert.equal(updated.scan.kind, 'update');
    assert.equal(updated.scan.parsedFiles, 1);
    assert.equal(byFile(updated.componentGraph.nodes, 'src/ui/Button.tsx').renderKind, 'client');
    assert.equal(byFile(updated.componentGraph.nodes, 'src/components/Card.tsx').renderKind, 'server');
  } finally {
    await watcher.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('a batch links new imports and publishes one scan result for all changes', async () => {
  const root = await makeProject();
  try {
    const index = new ProjectIndex(root);
    await writeFile(path.join(root, 'src/components/Consumer.tsx'), "import { Added } from './Added'; export const Consumer = Added;");
    const before = await index.coldScan();
    assert.deepEqual(byFile(before.componentGraph.nodes, 'src/components/Consumer.tsx').dependencies, []);

    await writeFile(path.join(root, 'src/components/Added.tsx'), 'export function Added() { return null; }');
    await writeFile(path.join(root, 'app/page.tsx'), 'export default function Home() { return null; }');
    const after = await index.applyChanges([
      { kind: 'change', filePath: 'app/page.tsx' },
      { kind: 'add', filePath: 'src/components/Added.tsx' },
    ]);

    assert.equal(after.scan.parsedFiles, 2);
    assert.equal(after.scan.indexedFiles, before.scan.indexedFiles + 1);
    assert.deepEqual(byFile(after.componentGraph.nodes, 'src/components/Consumer.tsx').dependencies, ['component:src/components/Added.tsx']);
    assert.equal(after.appLayoutTree, before.appLayoutTree);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the scanner uses oxc and does not reference tsserver', async () => {
  const facts = await readFile(path.join(repoRoot, 'dist', 'analyzer', 'sourceFacts.js'), 'utf8');
  const resolver = await readFile(path.join(repoRoot, 'dist', 'analyzer', 'importResolver.js'), 'utf8');
  const index = await readFile(path.join(repoRoot, 'dist', 'analyzer', 'projectIndex.js'), 'utf8');
  assert.match(facts, /oxc-parser/);
  assert.match(facts, /parseSync/);
  assert.match(resolver, /oxc-resolver/);
  assert.match(index, /parseSource\(/);
  const bundled = `${facts}\n${resolver}\n${index}`;
  assert.doesNotMatch(bundled, /from ['"]typescript['"]/);
  assert.doesNotMatch(bundled, /typescript\/lib\/tsserver|createLanguageService/);
});

test('source facts use Oxc line offsets after Unicode and CRLF', () => {
  const facts = parseSource('route.ts', [
    '// 🎉 café',
    'export async function POST() {',
    '  const name = process.env.SERVER_NAME;',
    '  return fetch("/example.json");',
    '}',
  ].join('\r\n'));
  assert.equal(facts.apiHandlers.find((handler) => handler.name === 'POST').line, 2);
  assert.equal(facts.envReads.find((read) => read.name === 'SERVER_NAME').line, 3);
  assert.equal(facts.assetLiterals.find((literal) => literal.value === '/example.json').line, 4);
});
