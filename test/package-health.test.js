import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { pathExists, readJson } from '../dist/files.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('JSON files saved with a byte order mark are read, and a broken one names its path', async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'nextdevtool-json-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const good = path.join(folder, 'package.json');
  const broken = path.join(folder, 'broken.json');
  await writeFile(good, '\uFEFF{"name":"web"}');
  await writeFile(broken, '{');

  assert.deepEqual(await readJson(good), { name: 'web' });
  await assert.rejects(readJson(broken), (error) => error.message.includes(broken));
  await assert.rejects(readJson(path.join(folder, 'missing.json')), { code: 'ENOENT' });
  assert.equal(await pathExists(good), true);
  assert.equal(await pathExists(path.join(folder, 'missing.json')), false);
});

test('the dashboard ships as readable code without a link to a missing source map', async () => {
  const bundle = await readFile(path.join(repoRoot, 'dist/public/assets/bundle.js'), 'utf8');
  assert.doesNotMatch(bundle, /sourceMappingURL/);
  assert.ok(bundle.split('\n').length > 1000);
});

test('installing the package runs no scripts', async () => {
  const { scripts } = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  for (const name of ['preinstall', 'install', 'postinstall']) assert.equal(scripts[name], undefined);
});
