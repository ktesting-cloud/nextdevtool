import path from 'node:path';
import { EventEmitter } from 'node:events';
import chokidar, { type FSWatcher } from 'chokidar';
import type { Workspace } from '../analyzer/workspace.js';
import { buildDirectory, isIgnoredPath } from '../analyzer/ignoredPaths.js';
import { isWithin } from '../analyzer/importResolver.js';
import { isAppMetadataFile } from '../analyzer/projectScanner.js';
import { ProjectIndex, type FileChange } from '../analyzer/projectIndex.js';
import type { ProjectSnapshot } from '../types.js';

/** The dashboard lists the first routes per component and shows the total. */
const DASHBOARD_RENDERED_BY_LIMIT = 10;

type SnapshotEvents = {
  snapshot: [ProjectSnapshot];
  error: [Error];
};

type EventKeys = keyof SnapshotEvents;

function createTypedEmitter() {
  const emitter = new EventEmitter();

  return {
    on<K extends EventKeys>(event: K, listener: (...args: SnapshotEvents[K]) => void) {
      emitter.on(event, listener);
    },
    off<K extends EventKeys>(event: K, listener: (...args: SnapshotEvents[K]) => void) {
      emitter.off(event, listener);
    },
    emit<K extends EventKeys>(event: K, ...args: SnapshotEvents[K]) {
      emitter.emit(event, ...args);
    },
  } as const;
}

function isRelevantChange(relativePath: string): boolean {
  if (relativePath.endsWith('.d.ts')) return false;
  if (/\.(tsx?|jsx?|mjs|cjs)$/.test(relativePath)) return true;
  if (relativePath === 'package.json' || relativePath.endsWith('/package.json')) return true;
  if (/(^|\/)tsconfig.*\.json$/.test(relativePath) || relativePath.endsWith('jsconfig.json')) return true;
  if (relativePath.startsWith('public/') || relativePath.startsWith('.env') || relativePath.includes('/.env')) return true;
  if (isAppMetadataFile(relativePath) || /\.(?:css|scss|sass|less)$/.test(relativePath)) return true;
  return /(^|\/)next\.config\./.test(relativePath);
}

export class SnapshotWatcher {
  private watcher: FSWatcher | null = null;
  private currentSnapshot: ProjectSnapshot | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private refreshing = false;
  private readonly pending = new Map<string, FileChange>();
  private readonly emitter = createTypedEmitter();
  private readonly index: ProjectIndex;
  private readonly watchPaths: string[];

  constructor(private readonly projectRoot: string, private readonly workspace?: Workspace, evaluateConfig = true) {
    this.index = new ProjectIndex(projectRoot, {
      ...(workspace ? { workspace } : {}),
      evaluateConfig,
      renderedByLimit: DASHBOARD_RENDERED_BY_LIMIT,
    });
    const shared = workspace?.packages.filter((pkg) => !pkg.isNextApp && pkg.relativePath !== '.') ?? [];
    const rootConfigs = workspace && workspace.root !== projectRoot
      ? ['package.json', 'tsconfig.json', 'jsconfig.json'].map((file) => path.join(workspace.root, file))
      : [];
    this.watchPaths = [projectRoot, ...shared.map((pkg) => pkg.directory), ...rootConfigs];
  }

  /** Paths parsed with parseSync. A save appends only the changed file. */
  get filesParsed(): readonly string[] {
    return this.index.parsedFiles;
  }

  async start(): Promise<ProjectSnapshot> {
    this.currentSnapshot = await this.index.coldScan();
    this.emitter.emit('snapshot', this.currentSnapshot);

    this.watcher = chokidar.watch(this.watchPaths, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: (file: string) => this.isIgnored(file),
      awaitWriteFinish: {
        stabilityThreshold: 200,
        pollInterval: 50,
      },
    });

    this.watcher.on('all', (event: string, filePath: string) => this.onWatch(event, filePath));
    this.watcher.on('error', (error: unknown) => {
      const normalized = error instanceof Error ? error : new Error(String(error));
      this.emitter.emit('error', normalized);
    });

    await new Promise<void>((resolve) => {
      this.watcher?.once('ready', () => resolve());
    });

    return this.currentSnapshot;
  }

  getSnapshot(): ProjectSnapshot | null {
    return this.currentSnapshot;
  }

  onSnapshot(listener: (snapshot: ProjectSnapshot) => void): () => void {
    this.emitter.on('snapshot', listener);
    const snapshot = this.getSnapshot();
    if (snapshot) {
      listener(snapshot);
    }
    return () => this.emitter.off('snapshot', listener);
  }

  onError(listener: (error: Error) => void): () => void {
    this.emitter.on('error', listener);
    return () => this.emitter.off('error', listener);
  }

  async dispose(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    this.pending.clear();
    const watcher = this.watcher;
    this.watcher = null;
    await watcher?.close();
  }

  private isIgnored(file: string): boolean {
    const absolute = path.resolve(file);
    const relativeTo = (root: string) => path.relative(root, absolute).split(path.sep).join('/');
    if (isWithin(this.projectRoot, absolute)) {
      return isIgnoredPath(relativeTo(this.projectRoot), buildDirectory(this.currentSnapshot?.nextConfig?.distDir));
    }
    // The app can import a shared package from its built dist folder, so only
    // installed packages and Next.js output are skipped there.
    const owner = this.watchPaths.find((root) => isWithin(root, absolute));
    return owner !== undefined && relativeTo(owner).split('/').some((segment) => segment === 'node_modules' || segment === '.next' || segment === '.git');
  }

  private onWatch(event: string, filePath: string): void {
    if (event === 'addDir' || event === 'unlinkDir') return;
    const absolute = path.resolve(filePath);
    if (this.workspace?.apps.some((app) => app.directory !== this.projectRoot &&
      isWithin(app.directory, absolute) && !isWithin(app.directory, this.projectRoot))) return;
    const normalized = path.relative(this.projectRoot, absolute).split(path.sep).join('/');
    if (!normalized || !isRelevantChange(normalized)) return;
    const kind: FileChange = event === 'unlink' ? 'unlink' : event === 'add' ? 'add' : 'change';
    this.pending.set(absolute, kind);
    this.scheduleRefresh();
  }

  private scheduleRefresh(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      this.refreshSnapshot().catch((error) => this.emitter.emit('error', error));
    }, 150);
  }

  private async refreshSnapshot(): Promise<void> {
    this.debounceTimer = null;
    if (this.refreshing || !this.pending.size) return;
    this.refreshing = true;
    const batch = Array.from(this.pending, ([filePath, kind]) => ({ filePath, kind }));
    this.pending.clear();
    try {
      const snapshot = await this.index.applyChanges(batch);
      if (this.watcher) {
        this.currentSnapshot = snapshot;
        this.emitter.emit('snapshot', snapshot);
      }
    } finally {
      this.refreshing = false;
      if (this.watcher && this.pending.size && !this.debounceTimer) this.scheduleRefresh();
    }
  }
}
