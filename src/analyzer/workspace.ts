import path from 'node:path';
import fs from 'fs-extra';
import { glob } from 'glob';
import { parse } from 'yaml';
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
}

export interface Workspace {
  root: string;
  packages: WorkspacePackage[];
  apps: WorkspacePackage[];
}

async function manifestAt(directory: string): Promise<Manifest | null> {
  const file = path.join(directory, 'package.json');
  try {
    return await fs.readJson(file) as Manifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Could not read ${file}`, { cause: error });
  }
}

async function classify(directory: string, root: string, manifest: Manifest, workspaceMember: boolean): Promise<WorkspacePackage> {
  const relativePath = path.relative(root, directory).split(path.sep).join('/') || '.';
  const runtime = Boolean(manifest.dependencies?.next);
  const declared = runtime || Boolean(manifest.devDependencies?.next || manifest.optionalDependencies?.next);
  const nextScript = Object.values(manifest.scripts ?? {}).some((script) => /(?:^|[\s;&|])next(?:\s|$)/.test(script));
  const nextConfig = (await Promise.all(['js', 'mjs', 'cjs', 'ts', 'mts'].map((ext) =>
    fs.pathExists(path.join(directory, `next.config.${ext}`))))).some(Boolean);
  const folders = ['app', 'pages', 'src/app', 'src/pages'];
  const hasRouter = (await Promise.all(folders.map((folder) =>
    fs.stat(path.join(directory, folder)).then((stat) => stat.isDirectory(), () => false)))).some(Boolean);
  // In a workspace, shared UI and utility libraries often list `next` as a dev
  // or peer dependency. Those only count as apps with a router folder, a next
  // script or a next.config file.
  const isNextApp = workspaceMember
    ? runtime || nextScript || nextConfig || (declared && hasRouter)
    : declared || nextScript || nextConfig || hasRouter || Boolean(manifest.peerDependencies?.next);
  return { name: manifest.name || path.basename(directory), directory, relativePath, isNextApp };
}

async function patternsAt(directory: string, manifest: Manifest | null): Promise<string[]> {
  const pnpm = path.join(directory, 'pnpm-workspace.yaml');
  if (await fs.pathExists(pnpm)) {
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
  if (!manifest) throw new Error(`No package.json found in ${requested}`);
  const pkg = await classify(requested, requested, manifest, false);
  return { root: requested, packages: [pkg], apps: pkg.isNextApp ? [pkg] : [] };
}

export function selectWorkspaceApp(workspace: Workspace, directory: string, selector?: string): WorkspacePackage {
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
  if (workspace.apps.length === 0) throw new Error('The provided directory does not contain a Next.js app');
  const choices = workspace.apps.map((app) => `  ${app.relativePath} (${app.name})`).join('\n');
  throw new Error(`Multiple Next.js apps found. Select one with --app.\n${choices}`);
}
