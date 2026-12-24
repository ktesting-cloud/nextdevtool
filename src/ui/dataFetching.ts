import type { CacheFunctionSite, DataFetchSite } from '../types.js';
import { matchesSearch } from './format.js';

const METHOD_SUFFIX = / (GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$/;

/** `fetch GET` is the call `fetch`. Names without a method stay as written. */
export function dataCallName(label: string): string {
  return label.replace(METHOD_SUFFIX, '');
}

export const DATA_COLUMNS = ['call', 'file', 'line', 'method', 'url', 'cache', 'tags'] as const;

export type DataColumn = (typeof DATA_COLUMNS)[number];

export const DATA_COLUMN_LABEL: Record<DataColumn, string> = {
  call: 'Call',
  file: 'File',
  line: 'Line',
  method: 'Method',
  url: 'URL',
  cache: 'Cache',
  tags: 'Tags',
};

export const CACHE_FUNCTION_COLUMNS = ['name', 'file', 'line', 'directive', 'cacheLife', 'cacheTag'] as const;

export type CacheFunctionColumn = (typeof CACHE_FUNCTION_COLUMNS)[number];

export const CACHE_FUNCTION_LABEL: Record<CacheFunctionColumn, string> = {
  name: 'Function',
  file: 'File',
  line: 'Line',
  directive: 'Directive',
  cacheLife: 'cacheLife',
  cacheTag: 'cacheTag',
};

/** Drop a column when every row would leave it blank. A null URL is Dynamic, so the column stays. */
export function visibleDataColumns(calls: DataFetchSite[]): DataColumn[] {
  return DATA_COLUMNS.filter((column) => {
    if (column === 'method') return calls.some((call) => Boolean(call.method));
    if (column === 'url') return calls.some((call) => call.url !== undefined);
    if (column === 'cache') return calls.some((call) => Boolean(call.cache));
    if (column === 'tags') return calls.some((call) => (call.tags?.length ?? 0) > 0);
    return true;
  });
}

/** Drop a column when every cached-function row would leave it blank. */
export function visibleCacheColumns(rows: CacheFunctionSite[]): CacheFunctionColumn[] {
  return CACHE_FUNCTION_COLUMNS.filter((column) => {
    if (column === 'name') return rows.some((row) => Boolean(row.name));
    if (column === 'directive') return rows.some((row) => Boolean(row.directive));
    if (column === 'cacheLife') return rows.some((row) => Boolean(row.cacheLife));
    if (column === 'cacheTag') return rows.some((row) => Boolean(row.cacheTag));
    return true;
  });
}

/** A null URL is the runtime value Dynamic. Calls with no URL render a blank cell. */
export function formatDataUrl(url: string | null): string {
  return url === null ? 'Dynamic' : url;
}

export function dataCell(call: DataFetchSite, column: DataColumn): string {
  if (column === 'call') return call.call;
  if (column === 'file') return call.file;
  if (column === 'line') return String(call.line);
  if (column === 'method') return call.method ?? '';
  if (column === 'url') return call.url === undefined ? '' : formatDataUrl(call.url);
  if (column === 'tags') return call.tags?.join(', ') ?? '';
  return call.cache ?? '';
}

export function cacheFunctionCell(row: CacheFunctionSite, column: CacheFunctionColumn): string {
  if (column === 'name') return row.name ?? '';
  if (column === 'file') return row.file;
  if (column === 'line') return String(row.line);
  if (column === 'directive') return row.directive ?? '';
  if (column === 'cacheLife') return row.cacheLife ?? '';
  return row.cacheTag ?? '';
}

export function filterDataCalls(calls: readonly DataFetchSite[], query: string): DataFetchSite[] {
  return calls.filter((call) => matchesSearch(query, [
    `${call.file}:${call.line}`,
    ...DATA_COLUMNS.filter((column) => column !== 'file' && column !== 'line').map((column) => dataCell(call, column)),
  ]));
}

export function filterCacheFunctions(rows: readonly CacheFunctionSite[], query: string): CacheFunctionSite[] {
  return rows.filter((row) => matchesSearch(query, [
    `${row.file}:${row.line}`,
    ...CACHE_FUNCTION_COLUMNS.filter((column) => column !== 'file' && column !== 'line').map((column) => cacheFunctionCell(row, column)),
  ]));
}
