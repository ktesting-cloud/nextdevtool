import { batch, createMemo, createSignal, For, Show } from 'solid-js';
import type { HookCallSite } from '../../types.js';
import { componentPage, ROWS_PER_PAGE } from '../../ui/componentViews.js';
import { filterHooks, hookCell, HOOK_COLUMN_LABEL, visibleHookColumns, type HookColumn } from '../../ui/hooks.js';
import { ComponentPager } from '../components/ComponentPager';
import { EmptyState, Panel, SearchField } from '../components/ui';

function cellClass(column: HookColumn): string {
  if (column === 'line') return 'w-14 px-2 py-1 text-right align-top tabular-nums text-slate-700';
  if (column === 'file') return 'px-2 py-1 align-top break-all font-mono text-slate-600';
  if (column === 'name') return 'px-2 py-1 align-top font-medium text-slate-900';
  return 'px-2 py-1 align-top text-slate-700';
}

export function HooksPanel(props: { hooks: HookCallSite[] }) {
  const [query, setQuery] = createSignal('');
  const [page, setPage] = createSignal(1);
  const filtered = createMemo(() => filterHooks(props.hooks, query()));
  const view = createMemo(() => componentPage(filtered(), page(), ROWS_PER_PAGE));
  const columns = createMemo(() => visibleHookColumns(props.hooks));

  return (
    <Panel
      title="Hooks"
      description="Hook calls found in source. Custom hooks are in the same list."
      count={filtered().length}
      controls={<SearchField label="Search hooks" placeholder="Hook, component or file" value={query()} onSearch={(value) => batch(() => { setQuery(value); setPage(1); })} />}
    >
      <Show when={props.hooks.length > 0} fallback={<EmptyState>No hook calls found in source.</EmptyState>}>
        <Show when={filtered().length > 0} fallback={<EmptyState>No hook calls match this search.</EmptyState>}>
          <div class="overflow-x-auto rounded-md border border-slate-200 bg-white">
            <table class="w-full border-collapse text-xs" aria-label="Hook calls">
              <thead>
                <tr class="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-500">
                  <For each={columns()}>
                    {(column) => (
                      <th class={`px-2 py-1 font-semibold ${column === 'line' ? 'text-right' : 'text-left'}`} scope="col">
                        {HOOK_COLUMN_LABEL[column]}
                      </th>
                    )}
                  </For>
                </tr>
              </thead>
              <tbody>
                <For each={view().items}>
                  {(hook) => (
                    <tr class="border-b border-slate-100 last:border-b-0">
                      <For each={columns()}>
                        {(column) => (
                          <td class={cellClass(column)}>{hookCell(hook, column)}</td>
                        )}
                      </For>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
          <ComponentPager view={view()} label="Hook pages" onPage={setPage} />
        </Show>
      </Show>
    </Panel>
  );
}
