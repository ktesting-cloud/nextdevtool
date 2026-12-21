import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProjectIndex } from '../dist/analyzer/projectIndex.js';

function byPath(files, assetPath) {
  const file = files.find((item) => item.path === assetPath);
  assert.ok(file, `missing public file ${assetPath}`);
  return file;
}

function lineOf(source, needle) {
  const index = source.indexOf(needle);
  assert.ok(index >= 0, needle);
  return source.slice(0, index).split('\n').length;
}

async function writePublic(root, relative, contents) {
  const absolute = path.join(root, 'public', ...relative.split('/'));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, contents);
  return Buffer.byteLength(contents);
}

test('public files list path, kind, and size, and name the source files that reference them', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-assets-'));
  const page = [
    'export default function Page() {',
    "  const banner = '/images/hero.png?w=640';",
    '  const fontFace = "url(/fonts/brand.woff2)";',
    "  const pic = '/images/pic.png';",
    "  const catalog = '/catalog/pic.png';",
    "  const spaced = '/spaced%20name.txt';",
    '  return <img src="/logo.png" alt={catalog} />;',
    '}',
    '',
  ].join('\n');
  const layout = [
    'export default function Layout({ children }) {',
    '  return (',
    '    <html>',
    '      <head>',
    '        <link rel="icon" href="/logo.png" />',
    '      </head>',
    '      <body>{children}</body>',
    '    </html>',
    '  );',
    '}',
    '',
  ].join('\n');
  const mark = ["import mark from '../public/icons/mark.svg';", 'export const icon = mark;', ''].join('\n');
  const decoy = [
    '// /unused.txt',
    "const remote = 'https://cdn.example.com/logo.png';",
    'export function Decoy(name) {',
    '  return <img src={`/images/${name}.png`} alt={remote} />;',
    '}',
    '',
  ].join('\n');

  try {
    await mkdir(path.join(root, 'app'), { recursive: true });
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'assets-fixture', dependencies: { next: '16.0.1' } }));
    await writeFile(path.join(root, 'app', 'page.tsx'), page);
    await writeFile(path.join(root, 'app', 'layout.tsx'), layout);
    await writeFile(path.join(root, 'src', 'mark.tsx'), mark);
    await writeFile(path.join(root, 'src', 'decoy.tsx'), decoy);

    const logoSize = await writePublic(root, 'logo.png', 'logo-bytes');
    const fontSize = await writePublic(root, 'fonts/brand.woff2', 'font-bytes');
    const heroSize = await writePublic(root, 'images/hero.png', 'hero-bytes');
    await writePublic(root, 'images/pic.png', 'pic-bytes');
    await writePublic(root, 'pic.png', 'root-pic');
    const iconSize = await writePublic(root, 'icons/mark.svg', '<svg></svg>');
    await writePublic(root, 'unused.txt', 'nowhere');
    const spacedSize = await writePublic(root, 'spaced name.txt', 'spaced');

    const index = new ProjectIndex(root);
    const snapshot = await index.coldScan();
    const files = snapshot.assets.files;

    assert.equal(snapshot.assets.summary.totalFiles, 8);
    assert.equal(
      files.reduce((sum, file) => sum + file.size, 0),
      snapshot.assets.summary.totalSize,
    );

    const logo = byPath(files, 'logo.png');
    assert.equal(logo.category, 'image');
    assert.equal(logo.size, logoSize);
    assert.deepEqual(
      logo.referencedBy,
      [
        { file: 'app/layout.tsx', line: lineOf(layout, 'href="/logo.png"') },
        { file: 'app/page.tsx', line: lineOf(page, 'src="/logo.png"') },
      ],
    );

    const font = byPath(files, 'fonts/brand.woff2');
    assert.equal(font.category, 'font');
    assert.equal(font.size, fontSize);
    assert.deepEqual(font.referencedBy, [{ file: 'app/page.tsx', line: lineOf(page, 'url(/fonts/brand.woff2)') }]);

    const hero = byPath(files, 'images/hero.png');
    assert.equal(hero.category, 'image');
    assert.equal(hero.size, heroSize);
    assert.deepEqual(hero.referencedBy, [{ file: 'app/page.tsx', line: lineOf(page, '/images/hero.png?w=640') }]);

    const nestedPic = byPath(files, 'images/pic.png');
    assert.deepEqual(nestedPic.referencedBy, [{ file: 'app/page.tsx', line: lineOf(page, '/images/pic.png') }]);

    const rootPic = byPath(files, 'pic.png');
    assert.deepEqual(rootPic.referencedBy, []);

    const icon = byPath(files, 'icons/mark.svg');
    assert.equal(icon.category, 'icon');
    assert.equal(icon.size, iconSize);
    assert.deepEqual(icon.referencedBy, [{ file: 'src/mark.tsx', line: lineOf(mark, '../public/icons/mark.svg') }]);

    const unused = byPath(files, 'unused.txt');
    assert.equal(unused.category, 'data');
    assert.deepEqual(unused.referencedBy, []);

    const spaced = byPath(files, 'spaced name.txt');
    assert.equal(spaced.size, spacedSize);
    assert.deepEqual(spaced.referencedBy, [{ file: 'app/page.tsx', line: lineOf(page, '/spaced%20name.txt') }]);

    assert.equal(files.some((file) => file.path === 'catalog/pic.png'), false);
    assert.deepEqual(
      files
        .filter((file) => file.referencedBy.length === 0)
        .map((file) => file.path)
        .sort(),
      ['pic.png', 'unused.txt'],
    );

    const parsedBefore = index.parsedFiles.length;
    const pagePath = path.join(root, 'app', 'page.tsx');
    const updatedPage = `${page}const extra = '/unused.txt';\n`;
    await writeFile(pagePath, updatedPage);
    const updated = await index.applyChange('change', pagePath);
    assert.equal(index.parsedFiles.length, parsedBefore + 1);
    assert.equal(index.parsedFiles.at(-1), 'app/page.tsx');
    const updatedUnused = byPath(updated.assets.files, 'unused.txt');
    assert.deepEqual(updatedUnused.referencedBy, [{ file: 'app/page.tsx', line: lineOf(updatedPage, "const extra = '/unused.txt'") }]);
    assert.equal(byPath(updated.assets.files, 'logo.png').referencedBy.length, 2);
    assert.equal(updated.assets.summary.totalFiles, 8);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a basePath prefix still resolves to the public file', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-assets-base-'));
  try {
    await mkdir(path.join(root, 'app'), { recursive: true });
    await mkdir(path.join(root, 'public'), { recursive: true });
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'assets-base', dependencies: { next: '16.0.1' } }),
    );
    await writeFile(path.join(root, 'next.config.js'), 'module.exports = { basePath: "/store" };\n');
    await writeFile(
      path.join(root, 'app', 'page.tsx'),
      'export default function Page() { return <img src="/store/logo.png" alt="" />; }\n',
    );
    await writeFile(path.join(root, 'public', 'logo.png'), 'logo');
    await writeFile(path.join(root, 'public', 'other.png'), 'other');

    const snapshot = await new ProjectIndex(root).coldScan();
    assert.equal(snapshot.nextConfig && snapshot.nextConfig.basePath, '/store');
    assert.deepEqual(byPath(snapshot.assets.files, 'logo.png').referencedBy, [{ file: 'app/page.tsx', line: 1 }]);
    assert.deepEqual(byPath(snapshot.assets.files, 'other.png').referencedBy, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a project without a public directory has no assets', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'nextdevtool-assets-empty-'));
  try {
    await mkdir(path.join(root, 'app'), { recursive: true });
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'assets-empty' }));
    await writeFile(path.join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }\n');
    const snapshot = await new ProjectIndex(root).coldScan();
    assert.deepEqual(snapshot.assets.files, []);
    assert.equal(snapshot.assets.summary.totalFiles, 0);
    assert.equal(snapshot.assets.summary.totalSize, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
