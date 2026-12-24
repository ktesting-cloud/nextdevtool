import { batch, createMemo, createSignal, For, Show } from 'solid-js';
import type { CacheFunctionSite, DataFetchSite } from '../../types.js';
import { componentPage, ROWS_PER_PAGE } from '../../ui/componentViews.js';
import {
  cacheFunctionCell,
  CACHE_FUNCTION_LABEL,
  dataCell,
  DATA_COLUMN_LABEL,
  filterCacheFunctions,
  filterDataCalls,
  visibleCacheColumns,
  visibleDataColumns,
  type CacheFunctionColumn,
  type DataColumn,
} from '../../ui/dataFetching.js';
import { ComponentPager } from '../components/ComponentPager';
import { EmptyState, Panel, SearchField } from '../components/ui';

function cellClass(column: DataColumn): string {
  if (column === 'line') return 'w-14 px-2 py-1 text-right align-top tabular-nums text-slate-700';
  if (column === 'file') return 'px-2 py-1 align-top break-all font-mono text-slate-600';
  if (column === 'url') return 'min-w-24 px-2 py-1 align-top break-all font-mono text-slate-600';
  if (column === 'call') return 'px-2 py-1 align-top font-medium text-slate-900';
  return 'px-2 py-1 align-top text-slate-700';
}

function CacheTable(props: { all: CacheFunctionSite[]; rows: CacheFunctionSite[] }) {
  const columns = createMemo(() => visibleCacheColumns(props.all));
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
  const [query, setQuery] = createSignal('');
  const [page, setPage] = createSignal(1);
  const calls = createMemo(() => filterDataCalls(props.calls, query()));
  const cached = createMemo(() => filterCacheFunctions(cacheFunctions(), query()));
  const view = createMemo(() => componentPage(calls(), page(), ROWS_PER_PAGE));
  const matches = () => calls().length + cached().length;
  const total = () => props.calls.length + cacheFunctions().length;

  return (
    <Panel
      title="Data fetching"
      description="Data calls found in source. Dynamic means the source builds the URL. cookies() and headers() have no URL. A cached function is listed even when it does not fetch."
      count={matches()}
      controls={<SearchField label="Search data calls" placeholder="Call, URL, tag or file" value={query()} onSearch={(value) => batch(() => { setQuery(value); setPage(1); })} />}
    >
      <Show when={total() > 0} fallback={<EmptyState>No data calls found in source.</EmptyState>}>
        <Show when={matches() === 0}>
          <EmptyState>No data calls match this search.</EmptyState>
        </Show>
        <Show when={cached().length > 0}>
          <CacheTable all={cacheFunctions()} rows={cached()} />
        </Show>
        <Show when={calls().length > 0}>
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
                <For each={view().items}>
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
          <ComponentPager view={view()} label="Data call pages" onPage={setPage} />
        </Show>
      </Show>
    </Panel>
  );
}
