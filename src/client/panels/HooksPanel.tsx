import { createMemo, For, Show } from 'solid-js';
import type { HookCallSite } from '../../types.js';
import { hookCell, HOOK_COLUMN_LABEL, visibleHookColumns, type HookColumn } from '../../ui/hooks.js';
import { EmptyState, Panel } from '../components/ui';

function cellClass(column: HookColumn): string {
  if (column === 'line') return 'w-14 px-2 py-1 text-right align-top tabular-nums text-slate-700';
  if (column === 'file') return 'px-2 py-1 align-top break-all font-mono text-slate-600';
  if (column === 'name') return 'px-2 py-1 align-top font-medium text-slate-900';
  return 'px-2 py-1 align-top text-slate-700';
}

export function HooksPanel(props: { hooks: HookCallSite[] }) {
  const columns = createMemo(() => visibleHookColumns(props.hooks));

  return (
    <Panel
      title="Hooks"
      description="Hook calls found in source. Custom hooks are in the same list."
      count={props.hooks.length}
    >
      <Show when={props.hooks.length > 0} fallback={<EmptyState>No hook calls found in source.</EmptyState>}>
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
              <For each={props.hooks}>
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
      </Show>
    </Panel>
  );
}
