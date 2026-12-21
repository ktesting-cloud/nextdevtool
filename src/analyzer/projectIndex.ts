import path from 'node:path';
import fs from 'fs-extra';
import { glob } from 'glob';
import type { PackageUse, ProjectSnapshot } from '../types.js';
import { ImportResolver, normalizePath } from './importResolver.js';
import {
  analyzeNextConfig,
  buildAppLayoutTree,
  buildSnapshotFromModules,
  discoverAssets,
  isAppMetadataFile,
  loadProjectMetadata,
  readPackageJson,
  type ProjectMetadata,
} from './projectScanner.js';
import { parseSource, type ScannedModule } from './sourceFacts.js';
import type { Workspace } from './workspace.js';

const SOURCE_GLOBS = '**/*.{ts,tsx,js,jsx,mjs,cjs}';
const IGNORE = [
  '**/node_modules/**',
  '**/.next/**',
  '**/dist/**',
  '**/out/**',
  '**/coverage/**',
  '**/.git/**',
  '**/*.d.ts',
];
const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

export type FileChange = 'add' | 'change' | 'unlink';

export interface ProjectIndexOptions {
  workspace?: Workspace;
  evaluateConfig?: boolean;
  /** See SnapshotBuildOptions.renderedByLimit. Unset keeps every route. */
  renderedByLimit?: number;
}

export interface ProjectChange {
  kind: FileChange;
  filePath: string;
}

/**
 * In-memory module graph. The cold scan parses every source file once.
 * A later save parses only that file with oxc-parser's parseSync.
 */
export class ProjectIndex {
  readonly projectRoot: string;
  /** Project-relative paths, one entry per parseSync. */
  readonly parsedFiles: string[] = [];
  private readonly root: string;
  private readonly modules = new Map<string, ScannedModule>();
  private readonly resolver: ImportResolver;
  private metadata: ProjectMetadata | null = null;

  constructor(projectRoot: string, private readonly options: ProjectIndexOptions = {}) {
    this.projectRoot = projectRoot;
    this.root = normalizePath(projectRoot);
    this.resolver = new ImportResolver(this.root, options.workspace?.packages);
  }

  async coldScan(): Promise<ProjectSnapshot> {
    const started = performance.now();
    const initialParseCount = this.parsedFiles.length;
    const files = await this.listSourceFiles();
    for (let offset = 0; offset < files.length; offset += 32) {
      const batch = files.slice(offset, offset + 32);
      const contents = await Promise.all(batch.map((file) => fs.readFile(file, 'utf8').catch(() => null)));
      for (const [index, file] of batch.entries()) {
        this.updateModule(file, contents[index] ?? null);
      }
    }
    await this.resolveImports(this.modules.values());
    this.metadata = await loadProjectMetadata(this.projectRoot, this.options.evaluateConfig);
    return this.materialize(started, 'initial', initialParseCount);
  }

  async applyChange(kind: FileChange, filePath: string): Promise<ProjectSnapshot> {
    return this.applyChanges([{ kind, filePath }]);
  }

  async applyChanges(changes: readonly ProjectChange[]): Promise<ProjectSnapshot> {
    const started = performance.now();
    const initialParseCount = this.parsedFiles.length;
    const sourceChanges = new Set<string>();
    const paths = new Map<string, FileChange>();
    let importsNeedResolution = false;

    for (const { kind, filePath } of changes) {
      const absolute = normalizePath(path.resolve(this.root, filePath));
      const relative = this.toRelative(absolute);
      paths.set(relative, kind);
      if (!this.isSourceFile(absolute)) continue;

      const hadModule = this.modules.has(absolute);
      if (!hadModule && !this.resolver.isAppSource(absolute)) {
        if (kind === 'add') importsNeedResolution = true;
        continue;
      }
      const source = kind === 'unlink' ? null : await fs.readFile(absolute, 'utf8').catch(() => null);
      this.updateModule(absolute, source);
      sourceChanges.add(absolute);
      if (hadModule !== this.modules.has(absolute)) {
        importsNeedResolution = true;
        paths.set(relative, hadModule ? 'unlink' : 'add');
      }
    }

    await this.refreshMetadata(paths);
    const resolverConfigChanged = [...paths.keys()].some((file) => {
      const base = path.posix.basename(file);
      return base === 'package.json' || /^tsconfig.*\.json$/.test(base) || base === 'jsconfig.json';
    });
    if (importsNeedResolution || resolverConfigChanged) {
      this.resolver.reload();
      await this.resolveImports(this.modules.values());
    } else {
      const changed = [...sourceChanges].flatMap((file) => {
        const module = this.modules.get(file);
        return module ? [module] : [];
      });
      await this.resolveImports(changed);
    }
    if (this.options.workspace) this.pruneSharedImports();
    return this.materialize(started, 'update', initialParseCount);
  }

  private async listSourceFiles(): Promise<string[]> {
    const otherPackages = (this.options.workspace?.packages ?? []).flatMap((pkg) => {
      const relative = this.toRelative(pkg.directory);
      return relative && !relative.startsWith('../') && relative !== '..' ? [`${relative}/**`] : [];
    });
    const matches = await glob(SOURCE_GLOBS, {
      cwd: this.root,
      absolute: true,
      nodir: true,
      ignore: [...IGNORE, ...otherPackages],
    });
    return matches.map(normalizePath)
      .filter((file) => this.resolver.isAppSource(file) && this.isSourceFile(file))
      .sort((a, b) => a.localeCompare(b));
  }

  private updateModule(absolute: string, source: string | null): void {
    if (source === null) {
      this.modules.delete(absolute);
      return;
    }

    const relative = this.toRelative(absolute);
    const facts = parseSource(absolute, source);
    this.parsedFiles.push(relative);
    const owner = this.resolver.sharedPackage(absolute);
    this.modules.set(absolute, {
      ...(owner ? { workspacePackage: owner.name } : {}),
      absolutePath: absolute,
      relativePath: relative,
      facts,
      resolvedImports: [],
    });
  }

  private async resolveImports(modules: Iterable<ScannedModule>): Promise<void> {
    const queue = [...modules];
    const attempted = new Set<string>();
    for (const mod of queue) {
      const targets = new Map<string, string>();
      for (const { specifier } of mod.facts.imports) {
        const hit = this.resolver.resolve(mod.absolutePath, specifier);
        if (!hit) continue;
        if (!this.modules.has(hit) && !attempted.has(hit) && this.resolver.sharedPackage(hit) && this.isSourceFile(hit)) {
          attempted.add(hit);
          const source = await fs.readFile(hit, 'utf8').catch(() => null);
          if (source !== null) {
            this.updateModule(hit, source);
            queue.push(this.modules.get(hit)!);
          }
        }
        if (this.modules.has(hit)) targets.set(specifier, hit);
      }
      mod.importTargets = targets;
      mod.resolvedImports = [...new Set(targets.values())].sort((a, b) => a.localeCompare(b));
    }
  }

  private pruneSharedImports(): void {
    const queue = [...this.modules.values()].filter((module) => !module.workspacePackage);
    const visited = new Set(queue.map((module) => module.absolutePath));
    for (const mod of queue) {
      for (const dependency of mod.resolvedImports) {
        if (visited.has(dependency)) continue;
        const target = this.modules.get(dependency);
        if (!target) continue;
        visited.add(dependency);
        queue.push(target);
      }
    }
    for (const file of this.modules.keys()) {
      if (!visited.has(file)) this.modules.delete(file);
    }
  }

  private async refreshMetadata(paths: Map<string, FileChange>): Promise<void> {
    if (!this.metadata) {
      this.metadata = await loadProjectMetadata(this.projectRoot, this.options.evaluateConfig);
      return;
    }

    const changed = [...paths.keys()];
    const nextConfigChanged = changed.some((file) => /^next\.config\.(?:[cm]?js|ts)$/.test(file));
    const assetsChanged = nextConfigChanged || changed.some((file) =>
      file.startsWith('public/') || isAppMetadataFile(file));
    const layoutChanged = [...paths].some(([file, kind]) =>
      kind !== 'change' && /^(?:src\/)?app\//.test(file));

    const [pkg, assets, nextConfig, appLayoutTree] = await Promise.all([
      paths.has('package.json') ? readPackageJson(this.projectRoot) : this.metadata.pkg,
      assetsChanged ? discoverAssets(this.projectRoot) : this.metadata.assets,
      nextConfigChanged ? analyzeNextConfig(this.projectRoot, this.options.evaluateConfig) : this.metadata.nextConfig,
      layoutChanged ? buildAppLayoutTree(this.projectRoot) : this.metadata.appLayoutTree,
    ]);
    this.metadata = { pkg, assets, nextConfig, ...(appLayoutTree ? { appLayoutTree } : {}) };
  }

  private materialize(started: number, kind: 'initial' | 'update', initialParseCount: number): ProjectSnapshot {
    if (!this.metadata) {
      throw new Error('Project metadata is not loaded');
    }
    const modules = [...this.modules.values()];
    const snapshot = buildSnapshotFromModules(this.projectRoot, modules, this.metadata, {
      ...(this.options.renderedByLimit !== undefined ? { renderedByLimit: this.options.renderedByLimit } : {}),
    });
    if (this.options.workspace && this.options.workspace.packages.length > 1) {
      const sharedPackages = new Set(modules.flatMap((module) => module.workspacePackage ? [module.workspacePackage] : []));
      const packageUses = new Map<string, PackageUse[]>();
      for (const module of modules) {
        for (const [specifier, target] of module.importTargets ?? []) {
          const name = this.modules.get(target)?.workspacePackage;
          if (!name || name === module.workspacePackage) continue;
          const uses = packageUses.get(name) ?? [];
          uses.push({ file: module.relativePath, specifier });
          packageUses.set(name, uses);
        }
      }
      snapshot.workspace = {
        root: this.options.workspace.root,
        app: path.relative(this.options.workspace.root, this.root).split(path.sep).join('/') || '.',
        sharedPackages: [...sharedPackages].sort(),
        packageUses: Object.fromEntries(packageUses),
      };
    }
    snapshot.scan = {
      kind,
      durationMs: Math.round(performance.now() - started),
      indexedFiles: this.modules.size,
      parsedFiles: this.parsedFiles.length - initialParseCount,
    };
    return snapshot;
  }

  private toRelative(absolute: string): string {
    return path.relative(this.root, absolute).split(path.sep).join('/');
  }

  private isSourceFile(absolute: string): boolean {
    if (!this.resolver.isAppSource(absolute) && !this.resolver.sharedPackage(absolute)) return false;
    if (absolute.endsWith('.d.ts') || absolute.split(path.sep).includes('node_modules')) return false;
    return SOURCE_EXT.has(path.extname(absolute));
  }
}

export async function generateSnapshot(projectRoot: string, options?: ProjectIndexOptions): Promise<ProjectSnapshot> {
  const index = new ProjectIndex(projectRoot, options);
  return index.coldScan();
}
