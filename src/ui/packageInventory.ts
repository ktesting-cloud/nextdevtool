import type { PackageKind, PackageInfo, PackageUse, ProjectSnapshot } from '../types.js';
import { sortPackages } from './packages.js';

export const PACKAGE_KIND_LABELS: Record<PackageKind, string> = {
  dependency: 'Runtime',
  devDependency: 'Dev',
  peer: 'Peer',
};

export interface PackageInventoryRow {
  name: string;
  declarations: PackageInfo[];
  workspace: boolean;
  imported: boolean;
  files: { file: string; specifiers: string[] }[];
  searchText: string;
}

export interface PackageFilters {
  query: string;
  type: 'all' | PackageKind | 'workspace';
  usage: 'all' | 'imported' | 'unreferenced';
  sort: 'name' | 'references';
}

const DEFAULT_FILTERS: PackageFilters = { query: '', type: 'all', usage: 'all', sort: 'name' };

export function defaultPackageFilters(): PackageFilters {
  return { ...DEFAULT_FILTERS };
}

type InventorySnapshot = Pick<ProjectSnapshot, 'packages' | 'packageGraph' | 'workspace'>;

export function buildPackageInventory({ packages, packageGraph, workspace }: InventorySnapshot): PackageInventoryRow[] {
  const declarations = new Map<string, PackageInfo[]>();
  const references = new Map<string, Map<string, Set<string>>>();
  const shared = new Set(workspace?.sharedPackages);

  function addReferences(name: string, uses: PackageUse[]) {
    const files = references.get(name) ?? new Map<string, Set<string>>();
    for (const { file, specifier } of uses) {
      const specifiers = files.get(file) ?? new Set<string>();
      specifiers.add(specifier);
      files.set(file, specifiers);
    }
    references.set(name, files);
  }

  for (const pkg of sortPackages(packages)) {
    const list = declarations.get(pkg.name) ?? [];
    list.push(pkg);
    declarations.set(pkg.name, list);
  }
  for (const node of packageGraph.nodes) {
    if (node.role === 'package') addReferences(node.name, node.importedBy);
  }
  for (const [name, uses] of Object.entries(workspace?.packageUses ?? {})) addReferences(name, uses);

  const names = [...new Set([...declarations.keys(), ...shared])].sort((a, b) => a.localeCompare(b));
  return names.map((name) => {
    const entries = declarations.get(name) ?? [];
    const files = [...(references.get(name) ?? [])]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, specifiers]) => ({ file, specifiers: [...specifiers].sort() }));
    return {
      name,
      declarations: entries,
      workspace: shared.has(name) || entries.some((entry) => entry.version.startsWith('workspace:')),
      imported: shared.has(name) || files.length > 0,
      files,
      searchText: [name, ...entries.flatMap((entry) => [entry.version, entry.note ?? '']),
        ...files.flatMap(({ file, specifiers }) => [file, ...specifiers])].join(' ').toLowerCase(),
    };
  });
}

export function filterPackageInventory(rows: readonly PackageInventoryRow[], filters: PackageFilters): PackageInventoryRow[] {
  const terms = filters.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = rows.filter((row) => {
    if (filters.usage !== 'all' && row.imported !== (filters.usage === 'imported')) return false;
    if (filters.type === 'workspace' && !row.workspace) return false;
    if (filters.type !== 'all' && filters.type !== 'workspace' && !row.declarations.some((entry) => entry.kind === filters.type)) return false;
    return terms.every((term) => row.searchText.includes(term));
  });
  if (filters.sort === 'references') {
    matches.sort((a, b) => b.files.length - a.files.length || a.name.localeCompare(b.name));
  }
  return matches;
}
