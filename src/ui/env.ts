import type { EnvReadSide, EnvVariableInfo } from '../types.js';
import { matchesSearch } from './format.js';

export type { EnvReadSide };

/** A scanned row before empty names, files, and lines are dropped. */
export interface EnvReadDraft {
  name?: unknown;
  file?: unknown;
  line?: unknown;
  side?: unknown;
}

/**
 * A Pages Router file ships to the browser unless it is an API route or `_document`.
 * `'use client'` marks any other file as client. Client reads are exposed.
 */
export function envFileSide(file: string, useClient: boolean): EnvReadSide {
  if (useClient) return 'client';
  const relative = file.replace(/\\/g, '/');
  const root = relative.startsWith('src/pages/') ? 'src/pages/' : relative.startsWith('pages/') ? 'pages/' : '';
  if (!root) return 'server';
  const rest = relative.slice(root.length);
  if (rest === 'api' || rest.startsWith('api/')) return 'server';
  const slash = rest.lastIndexOf('/');
  const baseWithExt = slash === -1 ? rest : rest.slice(slash + 1);
  const dot = baseWithExt.lastIndexOf('.');
  const base = dot <= 0 ? baseWithExt : baseWithExt.slice(0, dot);
  if (base === '_document') return 'server';
  return 'client';
}

/** Keep named reads that have a file and a line. Drop every other field, including values. */
export function publishEnvVariables(variables: readonly EnvReadDraft[]): EnvVariableInfo[] {
  const rows: EnvVariableInfo[] = [];
  const seen = new Set<string>();
  for (const variable of variables) {
    if (!variable || typeof variable !== 'object') continue;
    const name = typeof variable.name === 'string' ? variable.name.trim() : '';
    const file = typeof variable.file === 'string' ? variable.file.trim() : '';
    const line = typeof variable.line === 'number' && Number.isInteger(variable.line) ? variable.line : 0;
    if (!name || !file || line < 1) continue;
    if (variable.side !== 'client' && variable.side !== 'server') continue;
    const side = variable.side;
    const key = `${file}\0${line}\0${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      name,
      file,
      line,
      side,
      exposed: side === 'client',
    });
  }
  rows.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.name.localeCompare(b.name));
  return rows;
}

export function redactSnapshotEnv<T extends { envVariables: readonly EnvReadDraft[] }>(snapshot: T): T {
  return {
    ...snapshot,
    envVariables: publishEnvVariables(snapshot.envVariables),
  } as T;
}

export function filterEnvVariables(rows: readonly EnvVariableInfo[], query: string): EnvVariableInfo[] {
  return rows.filter((row) => matchesSearch(query, [row.name, `${row.file}:${row.line}`]));
}
