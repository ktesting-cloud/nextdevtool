import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { discoverWorkspace } from '../dist/analyzer/workspace.js';
import { SnapshotWatcher } from '../dist/watcher/snapshotWatcher.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

async function write(root, file, content) {
  const absolute = path.join(root, file);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, typeof content === 'string' ? content : JSON.stringify(content));
}

test('workspace app selection, shared imports, JSON inventory, and snapshot diffs work through the CLI', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-workspace-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = {
    'package.json': { name: 'fixture', workspaces: ['apps/*', 'packages/*'] },
    'apps/store/package.json': { name: '@fixture/store', dependencies: { next: '16', '@fixture/ui': 'workspace:*' } },
    'apps/admin/package.json': { name: '@fixture/admin', dependencies: { next: '16' } },
    'apps/admin/app/admin/page.tsx': 'export default function Admin() { return null; }',
    'apps/store/app/page.tsx': 'import { Button } from "@fixture/ui"; export default function Store() { return <Button />; }',
    'apps/store/app/api/item/route.ts': 'export function GET() { return Response.json(process.env.STORE); }',
    'apps/store/next.config.js': 'require("node:fs").writeFileSync(__dirname + "/config-ran", "yes"); module.exports = {};',
    'packages/ui/package.json': { name: '@fixture/ui', peerDependencies: { next: '16' }, exports: { '.': './src/Button.tsx' } },
    'packages/ui/src/Button.tsx': 'import { theme } from "@fixture/theme"; import { suffix } from "./suffix"; export function Button() { return <p>{theme}{suffix}</p>; }',
    'packages/ui/src/suffix.ts': 'export const suffix = "!";',
    'packages/ui/pages/utility.ts': 'export const internal = true;',
    'packages/theme/package.json': { name: '@fixture/theme', main: './index.ts' },
    'packages/theme/index.ts': 'export const theme = process.env.THEME;',
    'packages/unused/package.json': { name: '@fixture/unused', main: './index.ts' },
    'packages/unused/index.ts': 'export const unused = process.env.UNUSED;',
  };
  await Promise.all(Object.entries(files).map(([file, value]) => write(root, file, value)));

  async function run(...args) {
    return (await exec(process.execPath, [cli, root, ...args])).stdout;
  }

  const apps = JSON.parse(await run('--list-apps', '--json'));
  assert.deepEqual(apps, [{ name: '@fixture/admin', path: 'apps/admin' }, { name: '@fixture/store', path: 'apps/store' }]);
  await assert.rejects(run('--json'), (error) => /Multiple Next\.js apps found.*--app/s.test(error.stderr));
  await assert.rejects(run('--app', 'unknown', '--json'), (error) => /No Next\.js app matches unknown/.test(error.stderr));

  const result = await run('--app', '@fixture/store', '--json');
  const snapshot = JSON.parse(result);
  assert.deepEqual(snapshot.workspace.sharedPackages, ['@fixture/theme', '@fixture/ui']);
  assert.deepEqual(snapshot.workspace.packageUses['@fixture/ui'], [{ file: 'app/page.tsx', specifier: '@fixture/ui' }]);
  assert.deepEqual(snapshot.workspace.packageUses['@fixture/theme'], [{ file: '../../packages/ui/src/Button.tsx', specifier: '@fixture/theme' }]);
  assert.deepEqual(snapshot.routes.map((route) => route.path), ['/api/item', '/']);
  assert.ok(snapshot.componentGraph.nodes.some((node) => node.file === '../../packages/ui/src/Button.tsx'));
  assert.ok(snapshot.envVariables.some((entry) => entry.name === 'THEME'));
  assert.ok(!snapshot.envVariables.some((entry) => entry.name === 'UNUSED'));
  await assert.rejects(stat(path.join(root, 'apps/store/config-ran')), { code: 'ENOENT' });

  await write(root, 'before.json', result);
  await write(root, 'apps/store/app/new/page.tsx', 'export default function New() { return process.env.ADDED; }');
  await write(root, 'apps/store/app/api/item/route.ts', '\nexport function POST() { return Response.json(process.env.STORE); }');
  const diff = JSON.parse(await run('--app', 'apps/store', '--diff', path.join(root, 'before.json')));
  assert.deepEqual(diff.routes.added.map((route) => route.path), ['/new']);
  assert.deepEqual(diff.handlers.removed.map((route) => route.methods), [['GET']]);
  assert.deepEqual(diff.handlers.added.map((route) => route.methods), [['POST']]);
  assert.deepEqual(diff.envReads.added.map((entry) => entry.name), ['ADDED']);
  assert.deepEqual(diff.envReads.removed, []);

  const workspace = await discoverWorkspace(root);
  const watcher = new SnapshotWatcher(path.join(root, 'apps/store'), workspace, false);
  try {
    await watcher.start();
    const refreshed = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error('Shared workspace edit did not refresh the snapshot'));
      }, 5000);
      const unsubscribe = watcher.onSnapshot((next) => {
        if (!next.envVariables.some((entry) => entry.name === 'UPDATED_THEME')) return;
        clearTimeout(timer);
        unsubscribe();
        resolve(next);
      });
    });
    await write(root, 'packages/theme/index.ts', 'export const theme = process.env.UPDATED_THEME;');
    const next = await refreshed;
    assert.equal(next.scan.parsedFiles, 1);
    assert.ok(!next.envVariables.some((entry) => entry.name === 'THEME'));
  } finally {
    await watcher.dispose();
  }
});

test('pnpm app discovery honors workspace exclusions', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-pnpm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await write(root, 'pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n  - "!apps/archive"\n');
  for (const name of ['web', 'archive']) {
    await write(root, `apps/${name}/package.json`, { name, dependencies: { next: '16' } });
  }
  const { stdout } = await exec(process.execPath, [cli, root, '--list-apps', '--json']);
  assert.deepEqual(JSON.parse(stdout), [{ name: 'web', path: 'apps/web' }]);
});
