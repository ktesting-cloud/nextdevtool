import { createMemo, For, Show } from 'solid-js';
import type { CacheFunctionSite, DataFetchSite } from '../../types.js';
import {
  cacheFunctionCell,
  CACHE_FUNCTION_LABEL,
  dataCell,
  DATA_COLUMN_LABEL,
  visibleCacheColumns,
  visibleDataColumns,
  type CacheFunctionColumn,
  type DataColumn,
} from '../../ui/dataFetching.js';
import { EmptyState, Panel } from '../components/ui';

function cellClass(column: DataColumn): string {
  if (column === 'line') return 'w-14 px-2 py-1 text-right align-top tabular-nums text-slate-700';
  if (column === 'file' || column === 'url') return 'px-2 py-1 align-top break-all font-mono text-slate-600';
  if (column === 'call') return 'px-2 py-1 align-top font-medium text-slate-900';
  return 'px-2 py-1 align-top text-slate-700';
}

function CacheTable(props: { rows: CacheFunctionSite[] }) {
  const columns = createMemo(() => visibleCacheColumns(props.rows));
  return (
    <div class="overflow-x-auto rounded-md border border-slate-200 bg-white">
      <table class="w-full border-collapse text-xs" aria-label="Cached functions">
        <thead>
          <tr class="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-500">
            <For each={columns()}>
              {(column) => (
                <th class={`px-2 py-1 font-semibold ${column === 'line' ? 'text-right' : 'text-left'}`} scope="col">
                  {CACHE_FUNCTION_LABEL[column]}
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows}>
            {(row) => (
              <tr class="border-b border-slate-100 last:border-b-0">
                <For each={columns()}>
                  {(column) => <td class={cacheCellClass(column)}>{cacheFunctionCell(row, column)}</td>}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}

function cacheCellClass(column: CacheFunctionColumn): string {
  if (column === 'line') return 'w-14 px-2 py-1 text-right align-top tabular-nums text-slate-700';
  if (column === 'file') return 'px-2 py-1 align-top break-all font-mono text-slate-600';
  if (column === 'name' || column === 'directive') return 'px-2 py-1 align-top font-medium text-slate-900';
  return 'px-2 py-1 align-top text-slate-700';
}

export function DataFetchingPanel(props: { calls: DataFetchSite[]; cacheFunctions?: CacheFunctionSite[] | undefined }) {
  const columns = createMemo(() => visibleDataColumns(props.calls));
  const cacheFunctions = () => props.cacheFunctions ?? [];
  const total = () => props.calls.length + cacheFunctions().length;

  return (
    <Panel
      title="Data fetching"
      description="Data calls found in source. Dynamic means the source builds the URL. cookies() and headers() have no URL. A cached function is listed even when it does not fetch."
      count={total()}
    >
      <Show when={total() > 0} fallback={<EmptyState>No data calls found in source.</EmptyState>}>
        <Show when={cacheFunctions().length > 0}>
          <CacheTable rows={cacheFunctions()} />
        </Show>
        <Show when={props.calls.length > 0}>
          <div class="overflow-x-auto rounded-md border border-slate-200 bg-white">
            <table class="w-full border-collapse text-xs" aria-label="Data calls">
              <thead>
                <tr class="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-500">
                  <For each={columns()}>
                    {(column) => (
                      <th class={`px-2 py-1 font-semibold ${column === 'line' ? 'text-right' : 'text-left'}`} scope="col">
                        {DATA_COLUMN_LABEL[column]}
                      </th>
                    )}
                  </For>
                </tr>
              </thead>
              <tbody>
                <For each={props.calls}>
                  {(call) => (
                    <tr class="border-b border-slate-100 last:border-b-0">
                      <For each={columns()}>
                        {(column) => <td class={cellClass(column)}>{dataCell(call, column)}</td>}
                      </For>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </Show>
    </Panel>
  );
}
