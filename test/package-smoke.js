// Packs the release, installs it in an empty Next.js project and scans that project
// through the installed command, so the shipped files and the bin link are checked too.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
// The space in the folder name is deliberate: it breaks unquoted paths.
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'nextdevtool package-')));
const run = (command, cwd) => execSync(command, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

try {
  run(`npm pack --ignore-scripts --pack-destination "${root}"`, repoRoot);
  await mkdir(path.join(root, 'app', 'shop'), { recursive: true });
  await mkdir(path.join(root, 'components'));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'smoke-app', dependencies: { next: '16.0.1' } }));
  await writeFile(path.join(root, 'app', 'shop', 'page.tsx'), "import { Menu } from '../../components/Menu';\nexport default function Page() { return <Menu />; }\n");
  await writeFile(path.join(root, 'components', 'Menu.tsx'), "'use client';\nimport { Item } from './Item';\nexport function Menu() { return <Item />; }\n");
  await writeFile(path.join(root, 'components', 'Item.tsx'), 'export function Item() { return <li>{process.env.NEXT_PUBLIC_NAME}</li>; }\n');
  run(`npm install --no-save --no-audit --no-fund --omit=peer "./nextdevtool-${version}.tgz"`, root);

  assert.equal(run('npx --no-install nextdevtool --version', root).trim(), version);
  const snapshot = JSON.parse(run('npx --no-install nextdevtool --json', root));
  assert.deepEqual(snapshot.routes.map((route) => [route.path, route.file]), [['/shop', 'app/shop/page.tsx']]);
  assert.deepEqual(
    snapshot.components.map((component) => [component.file, component.renderKind]),
    [['components/Item.tsx', 'client'], ['components/Menu.tsx', 'client']],
  );
  assert.deepEqual(snapshot.envVariables.map((read) => [read.file, read.side]), [['components/Item.tsx', 'client']]);
  console.log(`nextdevtool ${version} installed and scanned a project on ${process.platform}`);
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
