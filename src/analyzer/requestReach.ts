import type { ScannedModule } from './sourceFacts.js';

/** Name used for code that no named function owns, such as an anonymous default export. */
export const MODULE_SCOPE = '';

export interface BindingRef {
  specifier: string;
  /** Exported name in the other module. `*` is a namespace import. */
  imported: string;
}

/** What one module calls, so a request-time API can be followed through helper functions. */
export interface CallGraphFacts {
  imports: Record<string, BindingRef>;
  /** Exported name to a local function or a re-export. */
  exports: Record<string, string | BindingRef>;
  /** `export * from` specifiers. */
  stars: string[];
  /** Local function name to the names it calls or renders. */
  calls: Record<string, string[]>;
  /** Local function name to the request-time API it uses itself. */
  requestApis: Record<string, string>;
}

export function emptyCallGraph(): CallGraphFacts {
  return { imports: {}, exports: {}, stars: [], calls: {}, requestApis: {} };
}

interface Position {
  mod: ScannedModule;
  name: string;
}

export interface RequestReach {
  api: string;
  file: string;
}

/**
 * Follow calls and rendered components from the named exports of a server
 * module to the first request-time API. Client modules end the search because
 * they do not run the server APIs. Calls that cannot be resolved are ignored.
 */
export function findRequestApi(
  entry: ScannedModule,
  exportNames: readonly string[],
  byPath: ReadonlyMap<string, ScannedModule>,
): RequestReach | undefined {
  const queue: Position[] = [{ mod: entry, name: MODULE_SCOPE }];
  const visited = new Set<string>();

  const target = (mod: ScannedModule, specifier: string) => {
    const file = mod.importTargets?.get(specifier);
    const found = file === undefined ? undefined : byPath.get(file);
    return found && !found.facts.directives.useClient ? found : undefined;
  };
  const enqueueExport = (mod: ScannedModule, name: string, seen = new Set<string>()): boolean => {
    const key = `${mod.absolutePath}\0${name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    const graph = mod.facts.callGraph;
    const own = Object.hasOwn(graph.exports, name) ? graph.exports[name] : undefined;
    if (typeof own === 'string') {
      enqueueLocal(mod, own);
      return true;
    }
    if (own) {
      const next = target(mod, own.specifier);
      return next ? enqueueExport(next, own.imported, seen) : false;
    }
    return graph.stars.some((specifier) => {
      const next = target(mod, specifier);
      return next ? enqueueExport(next, name, seen) : false;
    });
  };
  const enqueueLocal = (mod: ScannedModule, name: string) => {
    const graph = mod.facts.callGraph;
    const [head = '', member] = name.split('.');
    const binding = Object.hasOwn(graph.imports, head) ? graph.imports[head] : undefined;
    if (binding) {
      const next = target(mod, binding.specifier);
      const exported = binding.imported === '*' ? member : member === undefined ? binding.imported : undefined;
      if (next && exported) enqueueExport(next, exported);
    } else if (member === undefined) {
      queue.push({ mod, name });
    }
  };

  for (const name of exportNames) enqueueExport(entry, name);
  for (const { mod, name } of queue) {
    const key = `${mod.absolutePath}\0${name}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const graph = mod.facts.callGraph;
    if (Object.hasOwn(graph.requestApis, name)) return { api: graph.requestApis[name]!, file: mod.relativePath };
    if (Object.hasOwn(graph.calls, name)) for (const callee of graph.calls[name]!) enqueueLocal(mod, callee);
  }
  return undefined;
}
