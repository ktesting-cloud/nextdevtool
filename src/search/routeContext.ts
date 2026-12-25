import path from 'node:path';
import type { ApiEndpointInfo, RouteInfo } from '../types.js';
import type { CodeIndex, IndexedFile, Origin } from './codeIndex.js';
import type { Definition, FactSite } from './fileIndex.js';
import { routeFiles } from './search.js';

/** What a set of route files uses. */
export interface RouteUse {
  /** Components the route renders, nearest to the page first. */
  components: { file: IndexedFile; definition: Definition }[];
  actions: ApiEndpointInfo[];
  facts: { file: IndexedFile; site: FactSite }[];
}

export interface RouteContext {
  /** Pages or handlers at the path. */
  main: RouteInfo[];
  /** Layouts, loading and error files around the page, outermost first. */
  around: RouteInfo[];
  /** Used by the page or handler itself. */
  own: RouteUse;
  /** Used only by the files around it. */
  shared: RouteUse;
}

/**
 * Collect what a route uses by following names from its files, one declaration
 * at a time. Code that shares a file with a used function is left out.
 */
export function describeRoute(index: CodeIndex, wanted: string): RouteContext {
  const routes = [...routeFiles(index, wanted)];
  const isMain = (route: RouteInfo) => route.kind === 'page' || route.kind === 'route' || route.kind === 'api';
  const main = routes.filter(isMain);
  const depth = (route: RouteInfo) => path.posix.dirname(route.file).split('/').length;
  const around = routes.filter((route) => !isMain(route)).sort((a, b) => depth(a) - depth(b) || (a.file < b.file ? -1 : 1));

  const actionsAt = new Map<string, ApiEndpointInfo>();
  for (const endpoint of index.snapshot.apiEndpoints) {
    const file = endpoint.action && index.byAppPath(endpoint.file);
    if (file) actionsAt.set(`${file.absolutePath}\0${endpoint.action}`, endpoint);
  }

  const starts = new Set(routes.flatMap((route) => index.byAppPath(route.file)?.absolutePath ?? []));
  const seen = new Set<string>();
  const opened = new Set<string>();
  const taken = new Set<FactSite>();

  // What the page uses is collected first, so `shared` holds only the rest.
  const collect = (from: readonly RouteInfo[]): RouteUse => {
    const queue: Origin[] = [];
    const visit = (origin: Origin | undefined) => {
      if (!origin) return;
      const key = `${origin.file}\0${origin.local}`;
      if (seen.has(key)) return;
      seen.add(key);
      queue.push(origin);
    };
    for (const route of from) {
      const file = index.byAppPath(route.file);
      if (!file) continue;
      for (const [name, local] of file.exports) visit(index.originOfExport(file.absolutePath, name) ?? { file: file.absolutePath, local });
      for (const item of file.reExports) if (item.exported) visit(index.originOfExport(file.absolutePath, item.exported));
    }

    const components: RouteUse['components'] = [];
    const actions: ApiEndpointInfo[] = [];
    const facts: RouteUse['facts'] = [];
    const read = (file: IndexedFile, inside: (position: number) => boolean) => {
      for (const site of file.facts) {
        if (taken.has(site) || !inside(site.start)) continue;
        taken.add(site);
        facts.push({ file, site });
      }
      for (const token of file.tokens) {
        if (token.role !== 'usage' || !inside(token.start)) continue;
        if (token.binding === 'module') {
          const origin = index.originOfLocal(file.absolutePath, token.name);
          if (origin && origin.local !== '*') visit(origin);
        } else if (token.object !== undefined) {
          const origin = index.originOfLocal(file.absolutePath, token.object);
          if (origin?.local === '*') visit(index.originOfExport(origin.file, token.name));
        }
      }
    };

    for (const origin of queue) {
      const file = index.files.get(origin.file);
      if (!file) continue;
      const action = actionsAt.get(`${origin.file}\0${origin.local}`);
      if (action) {
        // A server action runs in a request of its own.
        actions.push(action);
        if (!starts.has(origin.file)) continue;
      }
      if (!opened.has(origin.file)) {
        opened.add(origin.file);
        // Statements outside every declaration run as soon as the file is imported.
        const declared = file.definitions.filter((item) => item.topLevel);
        read(file, (position) => !declared.some((item) => position >= item.from && position < item.end));
      }
      const place = index.definitionOf(origin);
      if (!place) continue;
      const { definition } = place;
      if (definition.kind === 'component' && !starts.has(origin.file)) components.push(place);
      read(file, (position) => position >= definition.from && position < definition.end);
    }
    return { components, actions, facts };
  };
  return { main, around, own: collect(main), shared: collect([...around].reverse()) };
}
