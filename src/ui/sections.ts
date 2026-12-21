import type { LiveMcpSnapshot, ProjectSnapshot } from '../types.js';
import { summarizeLayout } from './format.js';

export const DASHBOARD_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'routes', label: 'Routes' },
  { id: 'pages', label: 'Pages' },
  { id: 'layout', label: 'Layouts' },
  { id: 'components', label: 'Components' },
  { id: 'component-graph', label: 'Relationships' },
  { id: 'hooks', label: 'Hooks' },
  { id: 'data-fetching', label: 'Data fetching' },
  { id: 'network', label: 'Network' },
  { id: 'api', label: 'API explorer' },
  { id: 'middleware', label: 'Middleware' },
  { id: 'packages', label: 'Packages' },
  { id: 'env', label: 'Env' },
  { id: 'assets', label: 'Assets' },
  { id: 'live', label: 'Live' },
] as const;

export type SectionId = (typeof DASHBOARD_SECTIONS)[number]['id'];

/** One count per section, shared by the sidebar and the Overview inventory so they always agree. */
export function sectionCount(snapshot: ProjectSnapshot, id: SectionId, live: LiveMcpSnapshot | null = null): number | undefined {
  switch (id) {
    case 'overview':
      return undefined;
    case 'routes':
      return snapshot.routes.length;
    case 'pages':
      return snapshot.pages.length;
    case 'layout':
      return summarizeLayout(snapshot.appLayoutTree).total;
    case 'components':
      return snapshot.components.length;
    case 'component-graph':
      return snapshot.componentGraph.nodes.length;
    case 'hooks':
      return snapshot.hooks.length;
    case 'data-fetching': {
      const calls = snapshot.dataFetching.calls;
      const cacheFunctions = snapshot.dataFetching.cacheFunctions;
      return (Array.isArray(calls) ? calls.length : snapshot.dataFetching.entries.length) + (Array.isArray(cacheFunctions) ? cacheFunctions.length : 0);
    }
    case 'network':
      return snapshot.network.calls.length;
    case 'api':
      return snapshot.apiEndpoints.length;
    case 'middleware':
      return snapshot.middleware.summary.total;
    case 'packages':
      return new Set([...snapshot.packages.map((pkg) => pkg.name), ...(snapshot.workspace?.sharedPackages ?? [])]).size;
    case 'assets':
      return snapshot.assets.summary.totalFiles + (snapshot.assets.appMetadata?.length ?? 0);
    case 'env':
      return snapshot.envVariables.length;
    case 'live':
      if (!live) return undefined;
      return live.routes.appRouter.length + live.routes.pagesRouter.length;
  }
}
