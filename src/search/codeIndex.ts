import fs from 'node:fs/promises';
import path from 'node:path';
import { findClientModules } from '../analyzer/clientModules.js';
import { ProjectIndex, type ProjectChange } from '../analyzer/projectIndex.js';
import { isServerEntry } from '../analyzer/projectScanner.js';
import type { ScannedModule } from '../analyzer/sourceFacts.js';
import type { Workspace } from '../analyzer/workspace.js';
import type { ProjectSnapshot, RouteInfo } from '../types.js';
import { findClientRequests } from './apiClients.js';
import { indexFile, UNNAMED_DEFAULT, type Definition, type FactSite, type FileIndex, type Token } from './fileIndex.js';

export interface IndexedFile extends FileIndex {
  absolutePath: string;
  /** Path shown to the reader and accepted in filters. */
  path: string;
  /** Path inside the app, as the dashboard shows it. */
  appPath: string;
  side: 'client' | 'server';
  /** Facts read from this file alone. `facts` adds requests made through the project's API client. */
  ownFacts: FactSite[];
}

/** The place that declares a name, after following every re-export. */
export interface Origin {
  file: string;
  local: string;
}

export interface Reference {
  file: IndexedFile;
  token: Token;
}

/**
 * Every name, string and comment in one Next.js app, kept in memory.
 * `refresh` re-reads only the files that changed on disk.
 */
export class CodeIndex {
  private readonly project: ProjectIndex;
  private readonly parsed = new Map<string, FileIndex>();
  private readonly stamps = new Map<string, string>();
  private readonly configFiles: string[];
  private filesByPath = new Map<string, IndexedFile>();
  private origins = new Map<string, Origin | null>();
  private targets = new Map<string, string | undefined>();
  private routeMap: Map<string, RouteInfo[]> | undefined;
  private known = new Set<string>();
  private pending: Promise<void> = Promise.resolve();
  /** An update that has not started yet, which sees every change made before now. */
  private waiting: Promise<void> | undefined;
  private current: ProjectSnapshot | undefined;

  readonly workspaceRoot: string;

  /** `shownFrom` is the folder that paths are shown for, when a copy of the project is scanned. */
  constructor(readonly projectRoot: string, workspace: Workspace, readonly displayRoot: string, private readonly shownFrom = projectRoot) {
    this.workspaceRoot = workspace.root;
    this.project = new ProjectIndex(projectRoot, {
      workspace,
      evaluateConfig: false,
      onParse: (file, source, result, facts) => {
        try {
          const parsed = indexFile(source, result, facts, defaultExportName(file));
          const error = result.errors[0];
          if (error) parsed.syntaxError = { message: error.message, start: error.labels[0]?.start ?? 0 };
          this.parsed.set(file, parsed);
        } catch (error) {
          // One file the search cannot read must not hide the rest of the project.
          this.parsed.delete(file);
          console.error(`nextdevtool: could not index ${file} for search: ${error instanceof Error ? error.message : error}`);
        }
      },
    });
    const names = ['package.json', 'tsconfig.json', 'jsconfig.json', 'next.config.js', 'next.config.mjs', 'next.config.cjs', 'next.config.ts'];
    this.configFiles = names.map((name) => path.join(projectRoot, name));
  }

  get snapshot(): ProjectSnapshot {
    if (!this.current) throw new Error('The project is not scanned yet.');
    return this.current;
  }

  get files(): ReadonlyMap<string, IndexedFile> {
    return this.filesByPath;
  }

  /** Bring the index up to date with the disk. Calls that arrive during an update share the next one. */
  refresh(): Promise<void> {
    if (this.waiting) return this.waiting;
    const next = this.pending.then(() => {
      this.waiting = undefined;
      return this.update();
    });
    this.waiting = next;
    this.pending = next.catch(() => undefined);
    return next;
  }

  private async update(): Promise<void> {
    if (!this.current) {
      const started = Date.now();
      const snapshot = await this.project.coldScan();
      const files = await this.project.listCurrentFiles();
      await this.stamp([...new Set([...files, ...this.configFiles, ...this.project.scannedModules().keys()])]);
      // A file saved during the scan may have been read before the save, so it is read again next time.
      for (const [file, stamp] of this.stamps) if (parseFloat(stamp) >= started) this.stamps.delete(file);
      this.known = new Set(files);
      this.publish(snapshot);
      return;
    }
    const listed = new Set(await this.project.listCurrentFiles());
    const scanned = this.project.scannedModules();
    const changes: ProjectChange[] = [];
    for (const file of listed) if (!this.known.has(file) && !scanned.has(file)) changes.push({ kind: 'add', filePath: file });
    const changed = await this.stamp([...new Set([...scanned.keys(), ...listed, ...this.configFiles])]);
    for (const [file, exists] of changed) {
      if (scanned.has(file) || this.configFiles.includes(file)) changes.push({ kind: exists ? 'change' : 'unlink', filePath: file });
    }
    this.known = listed;
    if (changes.length) this.publish(await this.project.applyChanges(changes));
  }

  /** Record size and time of each file. Returns those that differ from last time, with whether they still exist. */
  private async stamp(files: readonly string[]): Promise<Map<string, boolean>> {
    const changed = new Map<string, boolean>();
    await Promise.all(files.map(async (file) => {
      const stat = await fs.stat(file).catch(() => null);
      const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : '';
      if ((this.stamps.get(file) ?? '') === stamp) return;
      if (stamp) this.stamps.set(file, stamp);
      else this.stamps.delete(file);
      changed.set(file, stat !== null);
    }));
    return changed;
  }

  private publish(snapshot: ProjectSnapshot): void {
    this.current = snapshot;
    const modules = this.project.scannedModules();
    for (const file of this.parsed.keys()) if (!modules.has(file)) this.parsed.delete(file);
    const client = findClientModules([...modules.values()], isServerEntry);
    this.filesByPath = new Map();
    for (const [absolutePath, mod] of modules) {
      const parsed = this.parsed.get(absolutePath);
      if (!parsed) continue;
      this.filesByPath.set(absolutePath, Object.assign(parsed, {
        absolutePath,
        ownFacts: (parsed as Partial<IndexedFile>).ownFacts ?? parsed.facts,
        path: toDisplayPath(this.displayRoot, path.resolve(this.shownFrom, mod.relativePath)),
        appPath: mod.relativePath,
        side: client.has(absolutePath) || isPagesClient(mod) || callsClientHook(mod) ? 'client' as const : 'server' as const,
      }));
    }
    this.origins = new Map();
    this.targets = new Map();
    this.routeMap = undefined;
    // Copies, because a constant in another file can complete a URL and change later.
    for (const file of this.filesByPath.values()) file.facts = file.ownFacts.map((site) => ({ ...site }));
    for (const [file, sites] of findClientRequests(this)) this.filesByPath.get(file)!.facts.push(...sites);
  }

  byAppPath(appPath: string): IndexedFile | undefined {
    return this.filesByPath.get(path.resolve(this.projectRoot, appPath)) ??
      [...this.filesByPath.values()].find((file) => file.appPath === appPath);
  }

  /** Scanned file behind an import, or undefined for a package. */
  target(fromFile: string, specifier: string): string | undefined {
    const key = `${fromFile}\0${specifier}`;
    if (!this.targets.has(key)) this.targets.set(key, this.project.resolveScanned(fromFile, specifier));
    return this.targets.get(key);
  }

  /** Where an exported name is declared, through renames, barrels and `export *`. */
  originOfExport(file: string, name: string, seen = new Set<string>()): Origin | undefined {
    const key = `${file}\0${name}`;
    const cached = this.origins.get(key);
    if (cached !== undefined) return cached ?? undefined;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const found = this.findOrigin(file, name, seen);
    if (found || seen.size === 1) this.origins.set(key, found ?? null);
    return found;
  }

  private findOrigin(file: string, name: string, seen: Set<string>): Origin | undefined {
    const index = this.filesByPath.get(file);
    if (!index) return undefined;
    const local = index.exports.get(name);
    if (local !== undefined) return this.originOfLocal(file, local, seen);
    const named = index.reExports.find((item) => item.exported === name);
    if (named) {
      const target = this.target(file, named.specifier);
      if (!target) return undefined;
      return named.imported === '*' ? { file: target, local: '*' } : this.originOfExport(target, named.imported, seen);
    }
    if (name === 'default') return undefined;
    for (const star of index.reExports) {
      if (star.exported !== undefined) continue;
      const target = this.target(file, star.specifier);
      const found = target && this.originOfExport(target, name, seen);
      if (found) return found;
    }
    return undefined;
  }

  /** Where a top-level name of a file is declared: that file, or the module it is imported from. */
  originOfLocal(file: string, local: string, seen?: Set<string>): Origin | undefined {
    const binding = this.filesByPath.get(file)?.imports.find((item) => item.local === local);
    if (!binding) return { file, local };
    const target = this.target(file, binding.specifier);
    if (!target) return undefined;
    return binding.imported === '*' ? { file: target, local: '*' } : this.originOfExport(target, binding.imported, seen);
  }

  /**
   * Every place that names a top-level declaration, in any file and under any
   * import name. The declaration itself is left out.
   */
  references(origin: Origin): Reference[] {
    const found: Reference[] = [];
    const same = (other: Origin | undefined) => other?.file === origin.file && other.local === origin.local;
    for (const file of this.filesByPath.values()) {
      const locals = new Set<string>();
      const namespaces = new Map<string, string>();
      const importedAt = new Set<number>();
      if (file.absolutePath === origin.file) locals.add(origin.local);
      for (const binding of file.imports) {
        const target = this.target(file.absolutePath, binding.specifier);
        if (!target) continue;
        if (binding.imported === '*') namespaces.set(binding.local, target);
        else if (same(this.originOfExport(target, binding.imported))) {
          locals.add(binding.local);
          importedAt.add(binding.start);
        }
      }
      for (const item of file.reExports) {
        if (item.imported === '*') continue;
        const target = this.target(file.absolutePath, item.specifier);
        if (target && same(this.originOfExport(target, item.imported))) importedAt.add(item.start);
      }
      if (!locals.size && !namespaces.size && !importedAt.size) continue;
      const seen = new Set<number>();
      for (const token of file.tokens) {
        const namespace = token.object !== undefined ? namespaces.get(token.object) : undefined;
        const hit = token.role === 'import' ? importedAt.has(token.start)
          : token.binding === 'module' ? locals.has(token.name)
            : namespace !== undefined && token.binding === 'member' && same(this.originOfExport(namespace, token.name));
        if (!hit || seen.has(token.start)) continue;
        seen.add(token.start);
        found.push({ file, token });
      }
    }
    return found;
  }

  /** Pages, layouts and other route files whose code reaches this file. A barrel does not connect the files it lists. */
  routesOf(file: string): readonly RouteInfo[] {
    this.routeMap ??= this.mapRoutes();
    return this.routeMap.get(file) ?? [];
  }

  private mapRoutes(): Map<string, RouteInfo[]> {
    const map = new Map<string, RouteInfo[]>();
    const dependencies = new Map<string, Set<string>>();
    const dependenciesOf = (file: string) => {
      let list = dependencies.get(file);
      if (list) return list;
      list = new Set<string>();
      dependencies.set(file, list);
      const index = this.filesByPath.get(file);
      const named = new Set<string>();
      for (const binding of index?.imports ?? []) {
        named.add(binding.specifier);
        const target = this.target(file, binding.specifier);
        if (!target || binding.typeOnly) continue;
        if (binding.imported !== '*') {
          list.add(this.originOfExport(target, binding.imported)?.file ?? target);
          continue;
        }
        list.add(target);
        for (const token of index!.tokens) {
          const origin = token.object === binding.local ? this.originOfExport(target, token.name) : undefined;
          if (origin) list.add(origin.file);
        }
      }
      for (const item of index?.reExports ?? []) named.add(item.specifier);
      // Side-effect imports, require() and import() name no binding.
      for (const [specifier, target] of this.project.scannedModules().get(file)?.importTargets ?? []) {
        if (!named.has(specifier)) list.add(target);
      }
      return list;
    };
    for (const route of this.snapshot.routes) {
      const start = path.resolve(this.projectRoot, route.file);
      const queue = [start];
      const seen = new Set(queue);
      for (const file of queue) {
        const routes = map.get(file);
        if (routes) routes.push(route);
        else map.set(file, [route]);
        for (const next of dependenciesOf(file)) {
          if (seen.has(next)) continue;
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return map;
  }

  /** The declaration an origin points to. */
  definitionOf(origin: Origin): { file: IndexedFile; definition: Definition } | undefined {
    const file = this.filesByPath.get(origin.file);
    const definition = file?.definitions.find((item) => item.topLevel &&
      (origin.local === UNNAMED_DEFAULT ? item.unnamed : item.name === origin.local && !item.unnamed));
    return file && definition ? { file, definition } : undefined;
  }
}

function toDisplayPath(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

/** Pages Router pages run in the browser too. API routes and `_document` do not. */
function isPagesClient(mod: ScannedModule): boolean {
  const page = /^(?:src\/)?pages\/(.*)$/.exec(mod.relativePath)?.[1];
  return page !== undefined && !mod.workspacePackage && !/^(?:api\/|api\.|_document\.)/.test(page);
}

/** React hooks that throw in a server component, and SWR, which uses them. */
const CLIENT_HOOK = /^use(?:State|Effect|Reducer|LayoutEffect|InsertionEffect|EffectEvent|SyncExternalStore|ImperativeHandle|Ref|Context|Transition|DeferredValue|Optimistic|ActionState|FormStatus|SWR\w*)$/;

/** A file without `'use client'` that a server file imports still runs in the browser when it calls one of these. */
function callsClientHook(mod: ScannedModule): boolean {
  return mod.facts.hookCalls.some((call) => CLIENT_HOOK.test(call.name.split('.').pop()!));
}

/** Name for `export default () => ...`: the file name, or the folder for an index, page or route file. */
function defaultExportName(file: string): string {
  const base = path.basename(file).replace(/\.[^.]+$/, '');
  const name = base === 'index' ? path.basename(path.dirname(file)) : base;
  return name.split(/[^A-Za-z0-9]+/).filter(Boolean).map((part) => part[0]!.toUpperCase() + part.slice(1)).join('') || 'Default';
}
