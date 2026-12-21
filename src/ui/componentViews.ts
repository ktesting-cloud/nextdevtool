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
    (!text || `${component.exportedName} ${component.file}`.toLowerCase().includes(text))
  ));
}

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
