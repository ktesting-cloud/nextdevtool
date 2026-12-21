import type { PackageGraph, PackageGraphEdge, PackageGraphNode, PackageInfo, PackageKind, PackageUse } from '../types.js';

const KIND_ORDER: Record<PackageKind, number> = {
  dependency: 0,
  devDependency: 1,
  peer: 2,
};

const FRAMEWORK_NOTES: Record<string, string> = {
  next: 'Next.js',
  react: 'React',
  'react-dom': 'React DOM',
  'eslint-config-next': 'Next.js ESLint config',
  'styled-jsx': 'Next.js styled-jsx',
  '@next/env': 'Next.js env loader',
  '@next/bundle-analyzer': 'Next.js bundle analyzer',
  '@next/codemod': 'Next.js codemod',
  '@next/eslint-plugin-next': 'Next.js ESLint plugin',
  '@next/font': 'Next.js font',
  '@next/mdx': 'Next.js MDX',
  '@next/third-parties': 'Next.js third-party scripts',
};

export function frameworkNote(name: string): string | undefined {
  const known = FRAMEWORK_NOTES[name];
  if (known) return known;
  if (name.startsWith('@next/')) return 'Next.js package';
  return undefined;
}

/** Note for Next.js, a known framework package, or an optional peer. Nothing is inferred about vulnerabilities. */
export function packageNote(name: string, optionalPeer = false): string | undefined {
  const framework = frameworkNote(name);
  if (optionalPeer) return framework ? `${framework}. Optional peer.` : 'Optional peer.';
  return framework;
}

export function sortPackages(packages: PackageInfo[]): PackageInfo[] {
  return [...packages].sort((left, right) => left.name.localeCompare(right.name) || KIND_ORDER[left.kind] - KIND_ORDER[right.kind]);
}

/** Package name for a bare specifier. Relative, alias, hash, and node: imports are not packages. */
export function packageNameFromSpecifier(specifier: string): string | null {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#')) return null;
  if (specifier.startsWith('node:')) return null;
  if (specifier.startsWith('@')) {
    const [scope, name] = specifier.split('/');
    if (!scope || !name) return null;
    return `${scope}/${name}`;
  }
  const name = specifier.split('/')[0];
  return name || null;
}

export function packageUsesFromImports(files: { file: string; specifiers: readonly string[] }[]): PackageUse[] {
  const uses: PackageUse[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    for (const specifier of file.specifiers) {
      if (!packageNameFromSpecifier(specifier)) continue;
      const key = `${file.file}\0${specifier}`;
      if (seen.has(key)) continue;
      seen.add(key);
      uses.push({ file: file.file, specifier });
    }
  }
  uses.sort((left, right) => left.file.localeCompare(right.file) || left.specifier.localeCompare(right.specifier));
  return uses;
}

function packageNodeId(kind: PackageKind, name: string): string {
  return `pkg:${kind}:${name}`;
}

/**
 * Project → declared packages. A package imported by scanned files records those files.
 * No edge is added between two different package names.
 */
export function buildPackageGraph(projectName: string, packages: PackageInfo[], imports: readonly PackageUse[]): PackageGraph {
  const nodes: PackageGraphNode[] = [{ id: 'project', role: 'project', name: projectName, importedBy: [] }];
  const edges: PackageGraphEdge[] = [];
  const idsByName = new Map<string, string[]>();
  const usesByName = new Map<string, PackageUse[]>();

  for (const use of imports) {
    const name = packageNameFromSpecifier(use.specifier);
    if (!name) continue;
    const list = usesByName.get(name) ?? [];
    list.push(use);
    usesByName.set(name, list);
  }

  for (const pkg of sortPackages(packages)) {
    const id = packageNodeId(pkg.kind, pkg.name);
    nodes.push({
      id,
      role: 'package',
      name: pkg.name,
      version: pkg.version,
      kind: pkg.kind,
      ...(pkg.note ? { note: pkg.note } : {}),
      importedBy: usesByName.get(pkg.name) ?? [],
    });
    edges.push({ id: `project-->${id}`, source: 'project', target: id, relation: pkg.kind });
    const ids = idsByName.get(pkg.name) ?? [];
    ids.push(id);
    idsByName.set(pkg.name, ids);
  }

  for (const [name, ids] of idsByName) {
    for (let index = 1; index < ids.length; index += 1) {
      const source = ids[index - 1];
      const target = ids[index];
      if (!source || !target) continue;
      edges.push({ id: `same:${name}:${source}:${target}`, source, target, relation: 'same-name' });
    }
  }

  return { nodes, edges };
}
