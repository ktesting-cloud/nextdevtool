import path from 'node:path';
import fs from 'node:fs/promises';
import { glob } from 'glob';
import { parse } from 'yaml';
import { pathExists, readJson } from '../files.js';
import { isWithin, normalizePath } from './importResolver.js';

interface Manifest {
  name?: string;
  workspaces?: string[] | { packages?: string[] };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

export interface WorkspacePackage {
  name: string;
  directory: string;
  relativePath: string;
  isNextApp: boolean;
  /** The folder has `app/` or `pages/`, at the top or in `src/`. */
  hasRouter: boolean;
  /** Another framework found in package.json. Set only when this is not a Next.js app. */
  framework?: string;
}

export interface Workspace {
  root: string;
  packages: WorkspacePackage[];
  apps: WorkspacePackage[];
}

async function manifestAt(directory: string): Promise<Manifest | null> {
  const file = path.join(directory, 'package.json');
  try {
    return await readJson(file) as Manifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Could not read ${file}`, { cause: error });
  }
}

/** `next dev` and similar. A bare word is not enough: `npm publish --tag next` is not a Next.js app. */
const NEXT_COMMAND = /(?:^|[\s;&|])next\s+(?:dev|build|start)\b|(?:^|[;&|]\s*)next(?:\s+-|\s*$)/;

/** True when a folder above declares `next`, as in repositories that keep every dependency at the root. */
async function declaredAbove(directory: string): Promise<boolean> {
  for (let current = path.dirname(directory); ; current = path.dirname(current)) {
    const manifest = await manifestAt(current).catch(() => null);
    if (manifest?.dependencies?.next || manifest?.devDependencies?.next) return true;
    if (path.dirname(current) === current) return false;
  }
}

async function classify(directory: string, root: string, manifest: Manifest, workspaceMember: boolean): Promise<WorkspacePackage> {
  const relativePath = path.relative(root, directory).split(path.sep).join('/') || '.';
  const runtime = Boolean(manifest.dependencies?.next);
  const declared = runtime || Boolean(manifest.devDependencies?.next || manifest.optionalDependencies?.next);
  const nextScript = Object.values(manifest.scripts ?? {}).some((script) => typeof script === 'string' && NEXT_COMMAND.test(script));
  const nextConfig = (await Promise.all(['js', 'mjs', 'cjs', 'ts', 'mts'].map((ext) =>
    pathExists(path.join(directory, `next.config.${ext}`))))).some(Boolean);
  const folders = ['app', 'pages', 'src/app', 'src/pages'];
  const hasRouter = (await Promise.all(folders.map((folder) =>
    fs.stat(path.join(directory, folder)).then((stat) => stat.isDirectory(), () => false)))).some(Boolean);
  // Libraries often list `next` as a dev dependency, and Remix, Expo and Nuxt
  // also use `app/` or `pages/`. Neither sign counts without the other.
  const isNextApp = runtime || nextScript || nextConfig ||
    (hasRouter && (declared || (!workspaceMember && await declaredAbove(directory))));
  const framework = isNextApp ? undefined : otherFramework(manifest);
  return {
    name: manifest.name || path.basename(directory),
    directory,
    relativePath,
    isNextApp,
    hasRouter,
    ...(framework ? { framework } : {}),
  };
}

async function patternsAt(directory: string, manifest: Manifest | null): Promise<string[]> {
  const pnpm = path.join(directory, 'pnpm-workspace.yaml');
  if (await pathExists(pnpm)) {
    const contents: unknown = parse(await fs.readFile(pnpm, 'utf8'));
    if (contents && typeof contents === 'object' && 'packages' in contents && Array.isArray(contents.packages)) {
      return contents.packages.filter((item): item is string => typeof item === 'string');
    }
    return ['**'];
  }
  const workspaces = manifest?.workspaces;
  return Array.isArray(workspaces) ? workspaces : workspaces?.packages ?? [];
}

async function readWorkspace(root: string, manifest: Manifest | null, patterns: string[]): Promise<Workspace> {
  const include: string[] = [];
  const exclude: string[] = [];
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue;
    const directory = pattern.replace(/^!/, '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!directory || path.posix.isAbsolute(directory) || directory.split('/').includes('..')) continue;
    const target = pattern.startsWith('!') ? exclude : include;
    target.push(`${directory}/package.json`);
  }
  const matches = await glob(include, {
    cwd: root,
    absolute: true,
    nodir: true,
    ignore: [...exclude, '**/{node_modules,.git,.next,dist,out,coverage}/**'],
  });
  const directories = new Set(matches.map((file) => normalizePath(path.dirname(file))).filter((directory) => isWithin(root, directory)));
  directories.delete(root);
  const packages: WorkspacePackage[] = [];
  if (manifest) packages.push(await classify(root, root, manifest, true));
  for (const directory of directories) {
    const member = await manifestAt(directory);
    if (member) packages.push(await classify(directory, root, member, true));
  }
  packages.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return { root, packages, apps: packages.filter((pkg) => pkg.isNextApp) };
}

const OTHER_FRAMEWORKS: readonly (readonly [dependency: string, label: string])[] = [
  ['nuxt', 'Nuxt'],
  ['@remix-run/react', 'Remix'],
  ['@react-router/dev', 'React Router'],
  ['@tanstack/react-start', 'TanStack Start'],
  ['expo', 'Expo'],
  ['gatsby', 'Gatsby'],
  ['astro', 'Astro'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['@angular/core', 'Angular'],
  ['react-scripts', 'Create React App'],
  ['vite', 'Vite'],
];

function otherFramework(manifest: Manifest): string | undefined {
  const declared = { ...manifest.devDependencies, ...manifest.dependencies };
  return OTHER_FRAMEWORKS.find(([dependency]) => Object.hasOwn(declared, dependency))?.[1];
}

async function missingManifestMessage(directory: string): Promise<string> {
  if (!(await pathExists(directory))) return `Folder not found: ${directory}`;
  for (let current = path.dirname(directory); path.dirname(current) !== current; current = path.dirname(current)) {
    if (await pathExists(path.join(current, 'package.json'))) {
      return `No package.json found in ${directory}\n  The project folder above it is ${current}. Run nextdevtool there.`;
    }
  }
  return `No package.json found in ${directory}\n  Run nextdevtool in the root folder of a Next.js project.`;
}

function notNextMessage(workspace: Workspace, directory: string): string {
  const requested = workspace.packages.find((pkg) => pkg.directory === directory);
  const where = workspace.packages.length > 1 ? `${workspace.root} or its ${workspace.packages.length - 1} workspace package${workspace.packages.length === 2 ? '' : 's'}` : directory;
  const looksLike = workspace.packages.length === 1 && requested?.framework ? ` It looks like ${/^[AE]/.test(requested.framework) ? 'an' : 'a'} ${requested.framework} project.` : '';
  return `No Next.js app found in ${where}.${looksLike}\n` +
    '  nextdevtool only works with Next.js projects, where package.json lists "next" as a dependency.\n' +
    '  If the app is in another folder, pass its path: nextdevtool ./path/to/app';
}

export async function discoverWorkspace(directory: string): Promise<Workspace> {
  const requested = normalizePath(directory);
  const manifest = await manifestAt(requested);
  for (let current = requested; ; current = path.dirname(current)) {
    const rootManifest = current === requested ? manifest : await manifestAt(current);
    const patterns = await patternsAt(current, rootManifest);
    if (patterns.length) {
      const workspace = await readWorkspace(current, rootManifest, patterns);
      if (current === requested || workspace.packages.some((pkg) => pkg.directory === requested)) return workspace;
    }
    if (path.dirname(current) === current) break;
  }
  if (!manifest) throw new Error(await missingManifestMessage(requested));
  const pkg = await classify(requested, requested, manifest, false);
  return { root: requested, packages: [pkg], apps: pkg.isNextApp ? [pkg] : [] };
}

export function selectWorkspaceApp(workspace: Workspace, directory: string, selector?: string): WorkspacePackage {
  if (workspace.apps.length === 0) throw new Error(notNextMessage(workspace, normalizePath(directory)));
  if (selector !== undefined) {
    const selectedPath = path.resolve(workspace.root, selector);
    const matches = workspace.apps.filter((app) => app.name === selector || app.directory === selectedPath);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new Error(`Multiple Next.js apps match ${selector}. Pass a workspace-relative path.`);
    throw new Error(`No Next.js app matches ${selector}. Run with --list-apps to see the available apps.`);
  }
  const requested = normalizePath(directory);
  if (requested !== workspace.root) {
    const direct = workspace.apps.find((app) => app.directory === requested);
    if (direct) return direct;
  }
  if (workspace.apps.length === 1) return workspace.apps[0]!;
  const choices = workspace.apps.map((app) => `  ${app.relativePath} (${app.name})`).join('\n');
  throw new Error(`Multiple Next.js apps found. Select one with --app.\n${choices}`);
}
