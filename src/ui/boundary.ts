import type { ComponentBoundary, ComponentDataCall, ComponentRenderKind, SourceDirectives } from '../types.js';
import { routeBoundary } from './routes.js';

export function componentBoundary(info: {
  renderKind?: ComponentRenderKind | undefined;
  directives?: SourceDirectives | undefined;
}): ComponentBoundary {
  return (
    routeBoundary({
      ...(info.renderKind ? { renderKind: info.renderKind } : {}),
      ...(info.directives ? { directives: info.directives } : {}),
    }) ?? 'server'
  );
}

export function boundaryLabel(boundary: ComponentBoundary): string {
  if (boundary === 'client') return 'Client';
  if (boundary === 'use cache') return "'use cache'";
  return 'Server';
}

/** Explains a Client label on a file that has no `'use client'` of its own. */
export function boundaryHint(info: { renderKind?: ComponentRenderKind; directives?: SourceDirectives }): string | undefined {
  return info.renderKind === 'client' && !info.directives?.useClient ? "No 'use client' here. Only client files import it." : undefined;
}

export function boundaryTone(boundary: ComponentBoundary): 'green' | 'amber' | 'neutral' {
  if (boundary === 'client') return 'green';
  if (boundary === 'use cache') return 'amber';
  return 'neutral';
}

/** Cytoscape class. The boundary value `'use cache'` is not a valid class name. */
export function boundaryClass(boundary: ComponentBoundary): 'client' | 'server' | 'cache' {
  if (boundary === 'client') return 'client';
  if (boundary === 'use cache') return 'cache';
  return 'server';
}

/** Literal URLs stay as written. A null URL is the runtime value Dynamic. Calls with no URL omit it. */
export function formatDataCall(call: ComponentDataCall): string {
  if (call.url === undefined) return call.label;
  return `${call.label} ${call.url ?? 'Dynamic'}`;
}
