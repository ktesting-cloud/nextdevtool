import type { MiddlewareInfo, MiddlewareMatch } from '../types.js';

export type BoundaryLocation = 'root' | 'src' | 'other';

export interface BoundaryDescription {
  runtime: string;
  notes: string[];
}

export interface MiddlewareRule {
  order: number;
  matcher: string;
  path: string;
}

export interface MiddlewareSequence {
  file: string;
  kind: MiddlewareInfo['kind'];
  runtime: string;
  note: string;
  /** Matchers in source order. One rule for every request when the file declares none. */
  rules: MiddlewareRule[];
}

export function boundaryLocation(file: string): BoundaryLocation {
  const normalized = file.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  if (normalized === base) return 'root';
  if (normalized === `src/${base}`) return 'src';
  return 'other';
}

function middlewareRuntime(configured: string | undefined): string {
  if (!configured || configured === 'edge' || configured === 'experimental-edge') return 'edge';
  return configured;
}

/**
 * Runtime and notes from the Next.js 16 proxy convention.
 * Proxy always runs on Node.js. Middleware stays available for the Edge runtime.
 */
export function describeBoundary(input: {
  kind: MiddlewareInfo['kind'];
  file: string;
  configuredRuntime?: string;
  hasMatchers: boolean;
  exportNames: readonly string[];
  parsed?: boolean;
}): BoundaryDescription {
  const notes: string[] = [];
  const parsed = input.parsed !== false;
  const location = boundaryLocation(input.file);
  if (input.kind === 'proxy') {
    notes.push('Next.js 16 proxy. Replaces middleware.');
    if (input.configuredRuntime) notes.push('Next.js rejects a runtime setting on proxy.');
    if (location === 'other') notes.push('Next.js reads one proxy file at the project root or in src.');
    if (parsed && !input.exportNames.includes('proxy') && !input.exportNames.includes('default')) {
      notes.push('Missing a proxy or default export.');
    }
  } else {
    notes.push('Deprecated middleware file. Next.js 16 replaces it with proxy.');
    if (location === 'other') notes.push('Next.js reads middleware at the project root or in src.');
    if (parsed && !input.exportNames.includes('middleware') && !input.exportNames.includes('default')) {
      notes.push('Missing a middleware or default export.');
    }
  }
  if (!input.hasMatchers) notes.push('No matcher. Runs on every request.');
  return {
    runtime: input.kind === 'proxy' ? 'nodejs' : middlewareRuntime(input.configuredRuntime),
    notes,
  };
}

function sequenceRank(item: MiddlewareInfo): number {
  const location = boundaryLocation(item.file);
  const kindRank = item.kind === 'proxy' ? 0 : 3;
  const locationRank = location === 'root' ? 0 : location === 'src' ? 1 : 2;
  return kindRank + locationRank;
}

/** One sequence per file. Matchers stay in source order. Proxy files at root or src come first. */
export function middlewareSequences(items: MiddlewareInfo[]): MiddlewareSequence[] {
  return [...items]
    .sort((left, right) => sequenceRank(left) - sequenceRank(right) || left.file.localeCompare(right.file))
    .map((item) => {
      const matches: MiddlewareMatch[] = item.matches;
      const rules =
        matches.length === 0
          ? [{ order: 1, matcher: '', path: 'Every request' }]
          : matches.map((match, index) => ({ order: index + 1, matcher: match.matcher, path: match.path }));
      return {
        file: item.file,
        kind: item.kind,
        runtime: item.runtime,
        note: item.notes.join(' '),
        rules,
      };
    });
}
