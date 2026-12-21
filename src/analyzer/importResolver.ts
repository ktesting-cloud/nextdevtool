import fs from 'node:fs';
import path from 'node:path';
import { ResolverFactory } from 'oxc-resolver';
import type { WorkspacePackage } from './workspace.js';

const EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs'];

/**
 * Resolves TypeScript path aliases and package.json exports.
 * oxc-resolver reads tsconfig paths. No language server is started.
 */
export class ImportResolver {
  private factory: ResolverFactory;
  private readonly workspacePackages: WorkspacePackage[];
  private readonly packagesByName: Map<string, WorkspacePackage>;
  private readonly packageExports = new Map<string, boolean>();
  private readonly owners = new Map<string, WorkspacePackage | null>();

  constructor(private readonly projectRoot: string, workspacePackages: WorkspacePackage[] = []) {
    this.workspacePackages = [...workspacePackages].sort((a, b) => b.directory.length - a.directory.length);
    this.packagesByName = new Map(this.workspacePackages.map((pkg) => [pkg.name, pkg]));
    this.factory = this.create();
  }

  reload(): void {
    this.factory.clearCache();
    this.factory = this.create();
    this.packageExports.clear();
  }

  sharedPackage(file: string): WorkspacePackage | undefined {
    const owner = this.ownerOf(file);
    return owner && owner.directory !== this.projectRoot && !owner.isNextApp && owner.relativePath !== '.' ? owner : undefined;
  }

  isAppSource(file: string): boolean {
    if (!isWithin(this.projectRoot, file)) return false;
    const owner = this.ownerOf(file);
    return !owner || owner.directory === this.projectRoot;
  }

  /** Innermost workspace package that contains the file. Packages are sorted deepest first. */
  private ownerOf(file: string): WorkspacePackage | undefined {
    if (!this.workspacePackages.length) return undefined;
    const cached = this.owners.get(file);
    if (cached !== undefined) return cached ?? undefined;
    const owner = this.workspacePackages.find((pkg) => isWithin(pkg.directory, file));
    this.owners.set(file, owner ?? null);
    return owner;
  }

  resolve(fromFile: string, specifier: string): string | null {
    const direct = this.tryResolve(() => this.factory.resolveFileSync(fromFile, specifier).path);
    if (direct) return direct;
    const [first, second] = specifier.split('/');
    if (!first || first.startsWith('.') || first.includes(':')) return null;
    const name = first.startsWith('@') ? `${first}/${second ?? ''}` : first;
    const pkg = this.packagesByName.get(name);
    if (!pkg || pkg.isNextApp || pkg.relativePath === '.') return null;

    // A workspace checkout may not have node_modules symlinks yet. Resolve
    // from the package itself so the resolver still honors its exports map.
    const self = this.tryResolve(() => this.factory.sync(pkg.directory, specifier).path);
    if (self && isWithin(pkg.directory, self)) return self;
    const subpath = specifier.slice(name.length + 1);
    if (!this.hasExports(pkg.directory)) {
      const local = this.tryResolve(() => this.factory.sync(pkg.directory, subpath ? `./${subpath}` : '.').path);
      if (local && isWithin(pkg.directory, local)) return local;
    }
    // Packages built with tsup or tsc point main/exports at dist/, which does not
    // exist before a build. Fall back to the matching file under src/.
    const source = this.tryResolve(() => this.factory.sync(pkg.directory, subpath ? `./src/${subpath}` : './src').path);
    return source && isWithin(pkg.directory, source) ? source : null;
  }

  private tryResolve(run: () => string | undefined): string | null {
    try {
      return this.allowedPath(run());
    } catch {
      return null;
    }
  }

  private allowedPath(file: string | undefined): string | null {
    if (!file) return null;
    const resolved = normalizePath(file);
    const owner = this.sharedPackage(resolved)?.directory ?? (this.isAppSource(resolved) ? this.projectRoot : null);
    if (!owner) return null;
    const relative = path.relative(owner, resolved);
    if (!relative || !isWithin(owner, resolved) || relative.split(path.sep).includes('node_modules')) return null;
    return resolved;
  }

  private hasExports(directory: string): boolean {
    const cached = this.packageExports.get(directory);
    if (cached !== undefined) return cached;
    let value = false;
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')) as { exports?: unknown };
      value = pkg.exports !== undefined;
    } catch {
      // A package.json removed or mid-write during watch mode: treat as no exports map.
    }
    this.packageExports.set(directory, value);
    return value;
  }

  private create(): ResolverFactory {
    return new ResolverFactory({
      tsconfig: 'auto',
      extensions: EXTENSIONS,
      conditionNames: ['node', 'import', 'require', 'default'],
      mainFields: ['module', 'main'],
      extensionAlias: {
        '.js': ['.tsx', '.ts', '.jsx', '.js'],
        '.jsx': ['.tsx', '.jsx'],
        '.mjs': ['.mts', '.mjs'],
        '.cjs': ['.cts', '.cjs'],
      },
    });
  }
}

const UNNORMALIZED = /(?:^|\/)\.{1,2}(?:\/|$)|\/\//;

export function isWithin(directory: string, file: string): boolean {
  // Fast path for the common case: two normalized absolute POSIX paths.
  if (path.sep === '/' && directory.startsWith('/') && file.startsWith('/') && !UNNORMALIZED.test(directory) && !UNNORMALIZED.test(file)) {
    const base = directory.length > 1 && directory.endsWith('/') ? directory.slice(0, -1) : directory;
    return file === base || base === '/' || file.startsWith(`${base}/`);
  }
  const relative = path.relative(directory, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function normalizePath(file: string): string {
  const resolved = path.resolve(file);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}
