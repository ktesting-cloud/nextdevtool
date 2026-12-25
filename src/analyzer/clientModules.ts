import type { BindingRef } from './requestReach.js';
import type { ScannedModule } from './sourceFacts.js';

export const TEST_FILE = /(?:^|\/)__(?:tests|mocks)__\/|\.(?:test|spec|stories|story|cy)\.[cm]?[jt]sx?$/;

/**
 * Absolute paths of the modules that run as client code: those with
 * `'use client'`, and those that only client modules import.
 *
 * A module that server code also reaches is left out, because Next.js renders it
 * on the server there. Files that nothing imports count as server code, except
 * tests and stories. A named import is followed through re-exports to the file
 * that defines it, so one barrel does not mix its client and server files.
 */
export function findClientModules(
  modules: readonly ScannedModule[],
  isServerEntry: (mod: ScannedModule) => boolean,
): Set<string> {
  const byPath = new Map(modules.map((mod) => [mod.absolutePath, mod]));
  const sources = modules.filter((mod) => !TEST_FILE.test(mod.relativePath));
  const imported = new Set(sources.flatMap((mod) => mod.resolvedImports.filter((file) => file !== mod.absolutePath)));

  const server = new Set<string>();
  const serverStarts = sources.filter((mod) => !mod.facts.directives.useClient).flatMap((mod): Visit[] => {
    if (isServerEntry(mod) || mod.facts.directives.useServer || mod.facts.directives.useCache) return [{ mod, whole: true }];
    // Re-exporting a file is not a use of it, so an unused barrel adds nothing.
    return imported.has(mod.absolutePath) ? [] : [{ mod, whole: false }];
  });
  walk(serverStarts, byPath, server, (mod) => mod.facts.directives.useClient);

  const client = new Set<string>();
  const clientStarts = sources.filter((mod) => mod.facts.directives.useClient).map((mod) => ({ mod, whole: true }));
  walk(clientStarts, byPath, client, () => false);

  return new Set(modules
    .filter((mod) => mod.facts.directives.useClient || (client.has(mod.absolutePath) && !server.has(mod.absolutePath)))
    .map((mod) => mod.absolutePath));
}

interface Visit {
  mod: ScannedModule;
  /** Every export is in use, so the files it re-exports are too. */
  whole: boolean;
}

function walk(
  starts: Visit[],
  byPath: ReadonlyMap<string, ScannedModule>,
  reached: Set<string>,
  stopsAt: (mod: ScannedModule) => boolean,
): void {
  const queue = [...starts];
  const expanded = new Set<string>();
  const expandedWhole = new Set<string>();

  const target = (mod: ScannedModule, specifier: string) => {
    const file = mod.importTargets?.get(specifier);
    return file === undefined ? undefined : byPath.get(file);
  };

  /** The module that defines an export. Undefined when the name cannot be found. */
  const definition = (mod: ScannedModule, name: string, seen = new Set<string>()): Visit | undefined => {
    const key = `${mod.absolutePath}\0${name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    // A directive makes the file itself the boundary, whatever it re-exports.
    if (mod.facts.directives.useClient || mod.facts.directives.useServer) return { mod, whole: true };
    const graph = mod.facts.callGraph;
    const own = Object.hasOwn(graph.exports, name) ? graph.exports[name] : undefined;
    if (own !== undefined) {
      const binding = typeof own !== 'string' ? own : Object.hasOwn(graph.imports, own) ? graph.imports[own] : undefined;
      return binding ? follow(mod, binding, seen) : { mod, whole: false };
    }
    for (const specifier of graph.stars) {
      const next = target(mod, specifier);
      const found = next && definition(next, name, seen);
      if (found) {
        reached.add(mod.absolutePath);
        return found;
      }
    }
    return undefined;
  };

  const follow = (mod: ScannedModule, binding: BindingRef, seen?: Set<string>): Visit | undefined => {
    const next = target(mod, binding.specifier);
    if (!next) return undefined;
    if (seen) reached.add(mod.absolutePath);
    if (binding.imported === '*') return { mod: next, whole: true };
    return definition(next, binding.imported, seen) ?? { mod: next, whole: true };
  };

  for (const { mod, whole } of queue) {
    if (stopsAt(mod)) continue;
    const done = whole ? expandedWhole : expanded;
    if (done.has(mod.absolutePath) || expandedWhole.has(mod.absolutePath)) continue;
    done.add(mod.absolutePath);
    reached.add(mod.absolutePath);

    const bindings = new Map<string, BindingRef[]>();
    for (const binding of Object.values(mod.facts.callGraph.imports)) {
      const list = bindings.get(binding.specifier) ?? [];
      list.push(binding);
      bindings.set(binding.specifier, list);
    }
    for (const { specifier, kind } of mod.facts.imports) {
      if (kind === 'export-from' && !whole) continue;
      const names = kind === 'static' ? bindings.get(specifier) : undefined;
      if (names) {
        for (const binding of names) {
          const next = follow(mod, binding);
          if (next) queue.push(next);
        }
        continue;
      }
      const next = target(mod, specifier);
      if (next) queue.push({ mod: next, whole: true });
    }
  }
}
