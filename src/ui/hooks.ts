import type { HookCallSite } from '../types.js';
import { matchesSearch } from './format.js';

export const HOOK_COLUMNS = ['name', 'file', 'line', 'component'] as const;

export type HookColumn = (typeof HOOK_COLUMNS)[number];

export const HOOK_COLUMN_LABEL: Record<HookColumn, string> = {
  name: 'Name',
  file: 'File',
  line: 'Line',
  component: 'Component',
};

/** Drop a column when every row would leave it blank. */
export function visibleHookColumns(hooks: HookCallSite[]): HookColumn[] {
  return HOOK_COLUMNS.filter((column) => {
    if (column === 'component') return hooks.some((hook) => Boolean(hook.component));
    return true;
  });
}

export function hookCell(hook: HookCallSite, column: HookColumn): string {
  if (column === 'name') return hook.name;
  if (column === 'file') return hook.file;
  if (column === 'line') return String(hook.line);
  return hook.component ?? '';
}

export function filterHooks(hooks: readonly HookCallSite[], query: string): HookCallSite[] {
  return hooks.filter((hook) => matchesSearch(query, [hook.name, `${hook.file}:${hook.line}`, hook.component]));
}
