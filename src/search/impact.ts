import path from 'node:path';
import { TEST_FILE } from '../analyzer/clientModules.js';
import type { ApiEndpointInfo, RouteInfo } from '../types.js';
import type { CodeIndex, IndexedFile, Origin } from './codeIndex.js';
import type { Definition } from './fileIndex.js';
import { originOf, type SymbolPlace } from './search.js';

/** A declaration, or a whole file when `definition` is missing, that depends on the edited code. */
export interface Dependent {
  file: IndexedFile;
  definition?: Definition;
  /** First place in it that uses `through`. */
  start: number;
  /** What it uses. Missing for the edited declarations themselves. */
  through?: Dependent;
}

export interface Impact {
  /** Everything that uses the code, directly or through something else, nearest first. */
  dependents: Dependent[];
  pages: { route: RouteInfo; by: Dependent }[];
  /** Layouts and other files around pages, with the pages below each. */
  around: { route: RouteInfo; by: Dependent; pages: RouteInfo[] }[];
  handlers: { endpoint: ApiEndpointInfo; by: Dependent }[];
  middleware: { file: string; by: Dependent }[];
  tests: IndexedFile[];
}

interface Edge { user: string; file: IndexedFile; definition?: Definition; start: number }

const keyOf = (origin: Origin) => `${origin.file}\0${origin.local}`;
/** Code outside every declaration of a file. It runs whenever the file is imported. */
const REST = '*rest*';

/** Follow uses backwards from some declarations to the routes that reach them. */
export function findImpact(index: CodeIndex, places: readonly SymbolPlace[]): Impact {
  const users = mapUsers(index);
  const reached = new Map<string, Dependent>();
  const queue: string[] = [];
  const reach = (key: string, item: Dependent) => {
    if (reached.has(key)) return;
    reached.set(key, item);
    queue.push(key);
  };
  for (const place of places) reach(keyOf(originOf(place)), { ...place, start: place.definition.start });
  const edited = reached.size;
  for (const key of queue) {
    const through = reached.get(key)!;
    for (const { user, file, definition, start } of users.get(key) ?? []) {
      reach(user, { file, start, through, ...(definition ? { definition } : {}) });
    }
    // Every declaration of a file waits for the code around it, except in a test.
    if (!through.definition && !TEST_FILE.test(through.file.appPath)) {
      for (const definition of through.file.definitions) {
        if (definition.topLevel) reach(keyOf(originOf({ file: through.file, definition })), { file: through.file, definition, start: definition.start, through });
      }
    }
  }

  const all = [...reached.values()];
  const byFile = new Map<string, Dependent[]>();
  for (const item of all) byFile.set(item.file.appPath, [...byFile.get(item.file.appPath) ?? [], item]);
  const impact: Impact = { dependents: all.slice(edited), pages: [], around: [], handlers: [], middleware: [], tests: [] };
  const { routes, apiEndpoints, middleware } = index.snapshot;
  const pages = routes.filter((route) => route.kind === 'page');
  // A route file can also be reached through a helper it exports, so any name in it counts.
  for (const route of routes) {
    const by = byFile.get(route.file)?.[0] ?? reexported(index, route.file, reached);
    if (!by) continue;
    if (route.kind === 'page') impact.pages.push({ route, by });
    else if (route.kind !== 'route' && route.kind !== 'api') {
      const folder = `${path.posix.dirname(route.file)}/`;
      const below = route.segmentType === 'app' ? pages.filter((page) => page.segmentType === 'app' && page.file.startsWith(folder)) : [];
      impact.around.push({ route, by, pages: below });
    }
  }
  for (const endpoint of apiEndpoints) {
    if (!endpoint.path) continue;
    const by = byFile.get(endpoint.file)?.[0] ?? reexported(index, endpoint.file, reached);
    if (by) impact.handlers.push({ endpoint, by });
  }
  for (const { file } of middleware.items) {
    const by = byFile.get(file)?.[0];
    if (by) impact.middleware.push({ file, by });
  }
  impact.tests = [...new Set(impact.dependents.map(({ file }) => file).filter((file) => TEST_FILE.test(file.appPath)))];
  return impact;
}

/** `export { default } from './view'` in a route file declares nothing, so its target is looked up. */
function reexported(index: CodeIndex, appPath: string, reached: ReadonlyMap<string, Dependent>): Dependent | undefined {
  const file = index.byAppPath(appPath);
  for (const item of file?.reExports ?? []) {
    const origin = item.exported ? index.originOfExport(file!.absolutePath, item.exported) : undefined;
    const by = origin && reached.get(keyOf(origin));
    if (by) return by;
  }
  return undefined;
}

/** For each declaration, the declarations that use it. */
function mapUsers(index: CodeIndex): Map<string, Edge[]> {
  const users = new Map<string, Edge[]>();
  for (const file of index.files.values()) {
    const own = file.definitions.filter((item) => item.topLevel);
    const seen = new Set<string>();
    for (const token of file.tokens) {
      if (token.role !== 'usage' && token.role !== 'type') continue;
      let origin: Origin | undefined;
      if (token.binding === 'module') origin = index.originOfLocal(file.absolutePath, token.name);
      else if (token.object !== undefined) {
        const holder = index.originOfLocal(file.absolutePath, token.object);
        if (holder?.local === '*') origin = index.originOfExport(holder.file, token.name);
      }
      if (!origin || origin.local === '*') continue;
      const definition = own.find((item) => token.start >= item.from && token.start < item.end);
      const user = definition ? keyOf(originOf({ file, definition })) : `${file.absolutePath}\0${REST}`;
      const target = keyOf(origin);
      if (user === target || seen.has(`${user}\0${target}`)) continue;
      // `Card.displayName = 'Card'` does not tie Card to the rest of its file.
      if (!definition && origin.file === file.absolutePath) continue;
      // Using a class or a value as a type has no effect when the code runs.
      if (token.role === 'type' && index.definitionOf(origin)?.definition.kind !== 'type') continue;
      seen.add(`${user}\0${target}`);
      const edge: Edge = { user, file, start: token.start, ...(definition ? { definition } : {}) };
      const list = users.get(target);
      if (list) list.push(edge);
      else users.set(target, [edge]);
    }
  }
  return users;
}
