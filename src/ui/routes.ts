import { matchesSearch } from './format.js';
import type { AppLayoutNode, RouteInfo, SegmentConfig, SourceDirectives } from '../types.js';

/**
 * Sibling order from Next's `getSortedRoutes`: static, then `[param]`,
 * then `[...param]`, then `[[...param]]`. Static names use the same
 * code-unit ordering as `Array.prototype.sort`.
 */
const STATIC_RANK = 0;
const DYNAMIC_RANK = 1;
const CATCH_ALL_RANK = 2;
const OPTIONAL_CATCH_ALL_RANK = 3;
/** Intercepting routes are not alternate matches for a normal request. */
const INTERCEPT_RANK = 10;
/** A group whose own file is the current URL comes before child segments. */
const OWN_PAGE_RANK = -1;

const INTERCEPTION_MARKERS = ['(..)(..)', '(...)', '(..)', '(.)'] as const;
type InterceptionMarker = (typeof INTERCEPTION_MARKERS)[number];

const INTERCEPT_MARKER_RANK: Record<InterceptionMarker, number> = {
  '(.)': 0,
  '(..)': 1,
  '(..)(..)': 2,
  '(...)': 3,
};

/** File order within one segment: the wrappers Next nests, then the matched leaf. */
const FILE_KIND_RANK: Record<string, number> = {
  layout: 0,
  template: 1,
  error: 2,
  loading: 3,
  'not-found': 4,
  forbidden: 5,
  unauthorized: 6,
  default: 7,
  page: 8,
  route: 9,
  'global-error': 10,
  'global-not-found': 11,
};
const OTHER_FILE_RANK = 12;

const SOURCE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.cjs'] as const;

export type RouteBoundary = 'client' | 'server' | 'use cache';

export interface RouteTreeFile {
  id: string;
  kind: string;
  file: string;
  boundary: RouteBoundary | null;
  /** How a page or route handler renders, with the reason when another file decides it. */
  rendering?: { mode: string; reason?: string };
  segmentConfig?: SegmentConfig;
}

export function segmentConfigRows(config: SegmentConfig | undefined): { label: string; value: string }[] {
  if (!config) return [];
  const rows: { label: string; value: string }[] = [];
  if (config.ensureStatic !== undefined) rows.push({ label: 'ensureStatic', value: String(config.ensureStatic) });
  if (config.instant !== undefined) {
    rows.push({
      label: 'instant',
      value: typeof config.instant === 'object' ? `level: ${config.instant.level}` : String(config.instant),
    });
  }
  if (config.prefetch !== undefined) rows.push({ label: 'prefetch', value: config.prefetch });
  if (config.dynamicParams !== undefined) rows.push({ label: 'dynamicParams', value: String(config.dynamicParams) });
  if (config.maxDuration !== undefined) rows.push({ label: 'maxDuration', value: String(config.maxDuration) });
  return rows;
}

export interface RouteTreeNode {
  id: string;
  type: AppLayoutNode['type'] | 'pages';
  segment: string;
  label: string;
  routePath: string;
  files: RouteTreeFile[];
  children: RouteTreeNode[];
  slots: RouteTreeNode[];
}

export interface RouteTreeSelection {
  root: RouteTreeNode;
  node: RouteTreeNode;
  file: RouteTreeFile;
}

export interface AppSegmentClassification {
  type: Exclude<AppLayoutNode['type'], 'root'>;
  segment: string;
  label: string;
  pathSegment?: string;
}

interface SortKey {
  rank: number;
  name: string;
}

export function interceptionMarker(segment: string): InterceptionMarker | null {
  for (const marker of INTERCEPTION_MARKERS) {
    if (segment.startsWith(marker)) return marker;
  }
  return null;
}

export function formatDynamicSegment(segment: string): string {
  const optionalCatchAll = segment.match(/^\[\[\.\.\.(.+)\]\]$/);
  if (optionalCatchAll?.[1]) return `*${optionalCatchAll[1]}?`;
  const catchAll = segment.match(/^\[\.\.\.(.+)\]$/);
  if (catchAll?.[1]) return `*${catchAll[1]}`;
  const dynamic = segment.match(/^\[(.+)\]$/);
  if (dynamic?.[1]) return `:${dynamic[1]}`;
  return segment;
}

export function joinRoute(parent: string, segment: string): string {
  if (!segment) return parent || '/';
  const base = !parent || parent === '/' ? '' : parent.replace(/\/+$/, '');
  const next = `${base}/${segment}`.replace(/\/{2,}/g, '/');
  return next.startsWith('/') ? next : `/${next}`;
}

export function parentRoute(routePath: string): string {
  const parts = routePath.split('/').filter(Boolean);
  parts.pop();
  return parts.length === 0 ? '/' : `/${parts.join('/')}`;
}

function routeDepth(routePath: string): number {
  return routePath.split('/').filter(Boolean).length;
}

/**
 * URL Next matches for an intercepting directory such as `(.)photo`.
 * Returns null when the marker is not valid at this depth, so the caller
 * does not invent a path.
 */
export function interceptedRoutePath(interceptingRoute: string, directoryName: string): string | null {
  const marker = interceptionMarker(directoryName);
  if (!marker) return null;
  const rest = directoryName.slice(marker.length);
  if (!rest) return null;
  const depth = routeDepth(interceptingRoute);
  if (marker === '(..)' && depth < 1) return null;
  if (marker === '(..)(..)' && depth < 2) return null;
  const target = formatDynamicSegment(rest);
  if (marker === '(.)') return joinRoute(interceptingRoute || '/', target);
  if (marker === '(..)') return joinRoute(parentRoute(interceptingRoute), target);
  if (marker === '(..)(..)') return joinRoute(parentRoute(parentRoute(interceptingRoute)), target);
  return joinRoute('/', target);
}

/** Classify one `app/` directory name. Groups and slots do not add a URL segment. */
export function classifyAppSegment(name: string): AppSegmentClassification | null {
  const trimmed = name.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('@')) {
    const slotName = trimmed.slice(1) || 'default';
    return { type: 'slot', segment: trimmed, label: `@${slotName}` };
  }

  // `(.)photo` does not end with `)`. A name that ends with `)` is a route group,
  // including a group whose name contains a dot.
  if (interceptionMarker(trimmed) && !trimmed.endsWith(')')) {
    return { type: 'intercept', segment: trimmed, label: trimmed };
  }

  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice(1, -1);
    return {
      type: 'group',
      segment: trimmed,
      label: inner ? `Group ${inner}` : 'Group',
    };
  }

  return {
    type: 'segment',
    segment: trimmed,
    label: trimmed,
    // `%5Ffolder` is how a URL segment starts with an underscore, since `_folder` is private.
    pathSegment: formatDynamicSegment(trimmed.replace(/^%5F/i, '_')),
  };
}

function stripRouterPrefix(relativePath: string, prefixes: readonly string[]): string {
  const normalized = relativePath.replaceAll('\\', '/');
  for (const prefix of prefixes) {
    if (normalized.startsWith(prefix)) return normalized.slice(prefix.length);
  }
  return normalized;
}

function stripSourceExtension(relativePath: string): string {
  const normalized = relativePath.replaceAll('\\', '/');
  const extension = SOURCE_EXTENSIONS.find((candidate) => normalized.endsWith(candidate));
  return extension ? normalized.slice(0, -extension.length) : normalized;
}

/** Request path for an App Router file. Groups and parallel slots are omitted. */
export function routePathFromAppFile(relativeFile: string): string {
  const rest = stripRouterPrefix(relativeFile, ['src/app/', 'app/']);
  const segments = stripSourceExtension(rest).split('/').slice(0, -1).filter(Boolean);
  let route = '/';
  for (const segment of segments) {
    const classification = classifyAppSegment(segment);
    if (!classification || classification.type === 'group' || classification.type === 'slot') continue;
    if (classification.type === 'intercept') {
      route = interceptedRoutePath(route, segment) ?? joinRoute(route, segment);
      continue;
    }
    route = joinRoute(route, classification.pathSegment ?? formatDynamicSegment(segment));
  }
  return route;
}

/** Request path for a Pages Router file. `index` is the parent URL. */
export function routePathFromPagesFile(relativeFile: string): string {
  const rest = stripRouterPrefix(relativeFile, ['src/pages/', 'pages/']);
  const segments = stripSourceExtension(rest).split('/').filter(Boolean);
  if (segments[segments.length - 1] === 'index') segments.pop();
  if (segments.length === 0) return '/';
  return `/${segments.map((segment) => formatDynamicSegment(segment)).join('/')}`;
}

export function routeBoundary(route: Pick<RouteInfo, 'renderKind' | 'directives'> | undefined): RouteBoundary | null {
  if (!route) return null;
  const directives: SourceDirectives | undefined = route.directives;
  if (directives?.useClient || route.renderKind === 'client') return 'client';
  if (directives?.useCache) return 'use cache';
  if (route.renderKind === 'server' || directives?.useServer) return 'server';
  return null;
}

export function boundaryText(boundary: RouteBoundary): string {
  return boundary === 'use cache' ? "'use cache'" : boundary;
}

function compareName(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareKey(left: SortKey, right: SortKey): number {
  return left.rank - right.rank || compareName(left.name, right.name);
}

function segmentKey(segment: string): SortKey {
  if (/^\[\[\.\.\..+\]\]$/.test(segment)) return { rank: OPTIONAL_CATCH_ALL_RANK, name: segment };
  if (/^\[\.\.\..+\]$/.test(segment)) return { rank: CATCH_ALL_RANK, name: segment };
  if (/^\[.+\]$/.test(segment)) return { rank: DYNAMIC_RANK, name: segment };
  return { rank: STATIC_RANK, name: segment };
}

function hasOwnPage(node: RouteTreeNode): boolean {
  return node.files.some((file) => file.kind === 'page' || file.kind === 'route');
}

function groupKey(node: RouteTreeNode): SortKey {
  if (hasOwnPage(node)) return { rank: OWN_PAGE_RANK, name: node.segment };
  let best: SortKey | null = null;
  for (const child of node.children) {
    if (child.type === 'intercept') continue;
    const key = child.type === 'group' ? groupKey(child) : segmentKey(child.segment);
    if (!best || compareKey(key, best) < 0) best = key;
  }
  if (best) return best;
  const inner = node.segment.startsWith('(') && node.segment.endsWith(')') ? node.segment.slice(1, -1) : node.segment;
  return { rank: STATIC_RANK, name: inner || node.segment };
}

function nodeKey(node: RouteTreeNode): SortKey {
  if (node.type === 'intercept') {
    const marker = interceptionMarker(node.segment);
    const rank = marker ? INTERCEPT_MARKER_RANK[marker] : 0;
    return { rank: INTERCEPT_RANK + rank, name: node.segment };
  }
  if (node.type === 'group') return groupKey(node);
  return segmentKey(node.segment);
}

function compareNodes(left: RouteTreeNode, right: RouteTreeNode): number {
  const key = compareKey(nodeKey(left), nodeKey(right));
  if (key !== 0) return key;
  return compareName(left.segment, right.segment) || compareName(left.id, right.id);
}

function compareFiles(left: RouteTreeFile, right: RouteTreeFile): number {
  const rank = (FILE_KIND_RANK[left.kind] ?? OTHER_FILE_RANK) - (FILE_KIND_RANK[right.kind] ?? OTHER_FILE_RANK);
  return rank || compareName(left.file, right.file);
}

function routesByFile(routes: readonly RouteInfo[]): Map<string, RouteInfo> {
  const map = new Map<string, RouteInfo>();
  for (const route of routes) {
    const file = route.file.replaceAll('\\', '/');
    if (!map.has(file)) map.set(file, route);
  }
  return map;
}

const RENDER_MODE_TEXT: Record<NonNullable<RouteInfo['dataFetching']>['renderMode'], string> = {
  static: 'Static',
  isr: 'ISR',
  ssr: 'Dynamic (SSR)',
  dynamic: 'Dynamic',
};

function toFile(kind: string, file: string, routes: Map<string, RouteInfo>): RouteTreeFile {
  const normalized = file.replaceAll('\\', '/');
  const route = routes.get(normalized);
  const segmentConfig = kind === 'page' || kind === 'layout' ? route?.segmentConfig : undefined;
  const data = kind === 'page' || kind === 'route' ? route?.dataFetching : undefined;
  return {
    id: normalized,
    kind,
    file: normalized,
    boundary: routeBoundary(route),
    ...(data ? { rendering: { mode: RENDER_MODE_TEXT[data.renderMode], ...(data.reason ? { reason: data.reason } : {}) } } : {}),
    ...(segmentConfig ? { segmentConfig } : {}),
  };
}

function fromLayout(node: AppLayoutNode, routes: Map<string, RouteInfo>): RouteTreeNode {
  const tree: RouteTreeNode = {
    id: node.id,
    type: node.type,
    segment: node.segment,
    label: node.label,
    routePath: node.routePath,
    files: node.files.map((file) => toFile(file.kind, file.file, routes)).sort(compareFiles),
    children: node.children.map((child) => fromLayout(child, routes)).sort(compareNodes),
    slots: node.slots.map((slot) => fromLayout(slot, routes)).sort(compareNodes),
  };
  return tree;
}

function pagesSegmentId(routePath: string, segment: string): string {
  return `pages-segment:${routePath}:${segment}`;
}

function buildPagesRouteTree(routes: readonly RouteInfo[]): RouteTreeNode | null {
  const pages = routes.filter((route) => route.segmentType === 'pages' && route.kind === 'page');
  if (pages.length === 0) return null;

  const root: RouteTreeNode = {
    id: 'pages-router',
    type: 'pages',
    segment: '',
    label: 'Pages Router',
    routePath: '/',
    files: [],
    children: [],
    slots: [],
  };
  const indexed = routesByFile(pages);

  const ensure = (parent: RouteTreeNode, segment: string): RouteTreeNode => {
    const existing = parent.children.find((child) => child.segment === segment);
    if (existing) return existing;
    const routePath = joinRoute(parent.routePath, formatDynamicSegment(segment));
    const child: RouteTreeNode = {
      id: pagesSegmentId(routePath, segment),
      type: 'segment',
      segment,
      label: segment,
      routePath,
      files: [],
      children: [],
      slots: [],
    };
    parent.children.push(child);
    return child;
  };

  for (const route of pages) {
    const rest = stripRouterPrefix(route.file, ['src/pages/', 'pages/']);
    const segments = stripSourceExtension(rest).split('/').filter(Boolean);
    const indexFile = segments[segments.length - 1] === 'index';
    if (indexFile) segments.pop();
    const leaf = indexFile ? null : segments.pop() ?? null;
    let node = root;
    for (const segment of segments) node = ensure(node, segment);
    if (leaf) node = ensure(node, leaf);
    node.files.push(toFile('page', route.file, indexed));
  }

  const sortNode = (node: RouteTreeNode) => {
    node.files.sort(compareFiles);
    node.children.sort(compareNodes);
    for (const child of node.children) sortNode(child);
  };
  sortNode(root);
  return root;
}

/** App Router tree in match order, then the Pages Router tree when those files exist. */
export function routeTrees(layout: AppLayoutNode | undefined, routes: readonly RouteInfo[]): RouteTreeNode[] {
  const trees: RouteTreeNode[] = [];
  if (layout) trees.push(fromLayout(layout, routesByFile(routes)));
  const pages = buildPagesRouteTree(routes);
  if (pages) trees.push(pages);
  return trees;
}

export function countRouteFiles(roots: readonly RouteTreeNode[]): number {
  let count = 0;
  const visit = (node: RouteTreeNode) => {
    count += node.files.length;
    for (const child of node.children) visit(child);
    for (const slot of node.slots) visit(slot);
  };
  for (const root of roots) visit(root);
  return count;
}

function findIn(root: RouteTreeNode, node: RouteTreeNode, fileId: string): RouteTreeSelection | null {
  for (const file of node.files) {
    if (file.id === fileId) return { root, node, file };
  }
  for (const child of node.children) {
    const found = findIn(root, child, fileId);
    if (found) return found;
  }
  for (const slot of node.slots) {
    const found = findIn(root, slot, fileId);
    if (found) return found;
  }
  return null;
}

export function findRouteFile(roots: readonly RouteTreeNode[], fileId: string | null): RouteTreeSelection | null {
  if (!fileId) return null;
  for (const root of roots) {
    const found = findIn(root, root, fileId);
    if (found) return found;
  }
  return null;
}

/** First `page` or `route` file in match order, otherwise the first file. */
export function firstRouteFile(roots: readonly RouteTreeNode[]): RouteTreeFile | null {
  let fallback: RouteTreeFile | null = null;
  const visit = (node: RouteTreeNode): RouteTreeFile | null => {
    for (const file of node.files) {
      if (!fallback) fallback = file;
      if (file.kind === 'page' || file.kind === 'route') return file;
    }
    for (const child of node.children) {
      const found = visit(child);
      if (found) return found;
    }
    for (const slot of node.slots) {
      const found = visit(slot);
      if (found) return found;
    }
    return null;
  };
  for (const root of roots) {
    const found = visit(root);
    if (found) return found;
  }
  return fallback;
}

/** Layout files that wrap this route, outermost first. The selected file is omitted. */
export function layoutsAbove(root: RouteTreeNode, fileId: string): RouteTreeFile[] {
  const chain: RouteTreeNode[] = [];
  const walk = (node: RouteTreeNode): boolean => {
    chain.push(node);
    if (node.files.some((file) => file.id === fileId)) return true;
    for (const child of node.children) {
      if (walk(child)) return true;
    }
    for (const slot of node.slots) {
      if (walk(slot)) return true;
    }
    chain.pop();
    return false;
  };
  if (!walk(root)) return [];
  const layouts: RouteTreeFile[] = [];
  for (const node of chain) {
    for (const file of node.files) {
      if (file.kind === 'layout' && file.id !== fileId) layouts.push(file);
    }
  }
  return layouts;
}

/** The branches that hold a matching file. A match on a segment's own path keeps its files. */
export function filterRouteTrees(roots: readonly RouteTreeNode[], query: string): RouteTreeNode[] {
  if (!query.trim()) return [...roots];
  return roots.flatMap((node) => {
    const files = node.files.filter((file) => matchesSearch(query, [file.file, file.kind, node.routePath]));
    const children = filterRouteTrees(node.children, query);
    const slots = filterRouteTrees(node.slots, query);
    return files.length || children.length || slots.length ? [{ ...node, files, children, slots }] : [];
  });
}
