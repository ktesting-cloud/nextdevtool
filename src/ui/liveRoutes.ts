import type { AppMetadataFile, LiveRouteLists, ProjectSnapshot } from '../types.js';
import { formatDynamicSegment, interceptedRoutePath, joinRoute } from './routes.js';

export interface RouteComparison {
  router: 'app' | 'pages';
  path: string;
  files: string[];
  status: 'confirmed' | 'source-only' | 'live-only';
}

/** Metadata files served at a fixed URL. Icons and social images get a generated suffix. */
const METADATA_URL: Partial<Record<AppMetadataFile['kind'], string>> = {
  robots: 'robots.txt',
  sitemap: 'sitemap.xml',
  manifest: 'manifest.webmanifest',
};

function normalizeRoute(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return undefined;
  let route = '/';
  for (const segment of trimmed.split('/').filter(Boolean)) {
    route = interceptedRoutePath(route, segment) ?? joinRoute(route, formatDynamicSegment(segment));
  }
  return route;
}

export function compareLiveRoutes(
  snapshot: Pick<ProjectSnapshot, 'routes' | 'apiEndpoints'> & { assets?: Pick<ProjectSnapshot['assets'], 'appMetadata'> },
  live: LiveRouteLists,
): RouteComparison[] {
  const routes = new Map<string, RouteComparison>();
  const record = (router: RouteComparison['router'], value: string, file?: string) => {
    const path = normalizeRoute(value);
    if (!path) return;
    const key = `${router}:${path}`;
    let row = routes.get(key);
    if (!row) {
      row = { router, path, files: [], status: file ? 'source-only' : 'live-only' };
      routes.set(key, row);
    }
    if (file && !row.files.includes(file)) row.files.push(file);
    if (!file && row.files.length) row.status = 'confirmed';
  };

  for (const route of snapshot.routes) {
    if (route.kind === 'page' || route.kind === 'route' || route.kind === 'api') {
      record(route.segmentType, route.path, route.file);
    }
  }
  for (const endpoint of snapshot.apiEndpoints) {
    if (endpoint.source === 'pages-api') record('pages', endpoint.path, endpoint.file);
  }
  for (const item of snapshot.assets?.appMetadata ?? []) {
    const name = item.generateSitemaps ? undefined : METADATA_URL[item.kind];
    if (name) record('app', joinRoute(item.segment, name), item.file);
  }
  for (const path of live.appRouter) record('app', path);
  for (const path of live.pagesRouter) record('pages', path);

  return [...routes.values()].sort((a, b) => a.path.localeCompare(b.path) || a.router.localeCompare(b.router));
}
