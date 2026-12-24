import type { ComponentBoundary, ComponentDependencyNode, ComponentInfo } from '../types.js';
import { componentBoundary } from './boundary.js';

export const COMPONENT_BOUNDARIES: { id: ComponentBoundary | 'all'; label: string }[] = [
  { id: 'all', label: 'All components' },
  { id: 'server', label: 'Server' },
  { id: 'client', label: 'Client' },
  { id: 'use cache', label: "'use cache'" },
];

export function filterComponents<T extends ComponentInfo & { boundary?: ComponentBoundary }>(
  components: readonly T[],
  boundary: ComponentBoundary | 'all',
  query: string,
): readonly T[] {
  const text = query.trim().toLowerCase();
  if (!text && boundary === 'all') return components;
  return components.filter((component) => (
    (boundary === 'all' || (component.boundary ?? componentBoundary(component)) === boundary) &&
    (!text || `${component.exportedName} ${component.names?.join(' ') ?? ''} ${component.file}`.toLowerCase().includes(text))
  ));
}

export type GraphFilter = ComponentBoundary | 'all' | 'hook' | 'utility';

export const GRAPH_FILTERS: { id: GraphFilter; label: string }[] = [
  { id: 'all', label: 'All files' },
  { id: 'server', label: 'Server components' },
  { id: 'client', label: 'Client components' },
  { id: 'use cache', label: "'use cache' components" },
  { id: 'hook', label: 'Hooks' },
  { id: 'utility', label: 'Utilities' },
];

/** The graph also holds hooks and utilities. The client and server filters are for components only. */
export function filterGraphNodes(nodes: readonly ComponentDependencyNode[], filter: GraphFilter, query: string): readonly ComponentDependencyNode[] {
  if (filter === 'all') return filterComponents(nodes, 'all', query);
  if (filter === 'hook' || filter === 'utility') return filterComponents(nodes, 'all', query).filter((node) => node.kind === filter);
  return filterComponents(nodes, filter, query).filter((node) => node.kind === 'component');
}

/** Other components in the same file, shortened so a row stays on one line. */
export function otherNames(component: Pick<ComponentInfo, 'names'>, limit = 3): string {
  const others = component.names?.slice(1) ?? [];
  const shown = others.slice(0, limit).join(', ');
  return others.length > limit ? `${shown} +${others.length - limit} more` : shown;
}

export const ROWS_PER_PAGE = 100;

export function componentPage<T>(items: readonly T[], requested: number, size: number) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(Math.max(1, requested), pages);
  const start = (page - 1) * size;
  return { page, pages, total: items.length, start, items: items.slice(start, start + size) };
}

export type RelationshipDirection = 'imports' | 'importers';

export function componentRelationships(
  focus: ComponentDependencyNode,
  byId: ReadonlyMap<string, ComponentDependencyNode>,
) {
  function neighbors(ids: readonly string[], direction: RelationshipDirection) {
    return [...new Set(ids)].flatMap((id) => {
      const node = id === focus.id ? undefined : byId.get(id);
      return node ? [{ node, direction }] : [];
    }).sort((a, b) => a.node.exportedName.localeCompare(b.node.exportedName) || a.node.file.localeCompare(b.node.file));
  }

  return [...neighbors(focus.dependencies, 'imports'), ...neighbors(focus.dependents, 'importers')];
}
