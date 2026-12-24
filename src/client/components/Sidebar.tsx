import { For, Show } from 'solid-js';
import { DASHBOARD_SECTIONS, type SectionId } from '../../ui/sections.js';
import { SectionIcon } from './sectionIcon';

export function Sidebar(props: {
  projectName: string;
  projectRoot: string;
  nextVersion?: string | undefined;
  live: boolean;
  section: SectionId;
  onSelect: (id: SectionId) => void;
  count: (id: SectionId) => number | undefined;
}) {
  return (
    <aside class="sticky top-0 flex h-screen w-[4.5rem] shrink-0 flex-col border-r border-slate-200 bg-slate-50 sm:w-60">
      <div class="border-b border-slate-200 px-3 py-4 sm:px-4">
        <p class="truncate text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">nextdevtool</p>
        <p class="mt-1 truncate text-sm font-semibold text-slate-900" title={props.projectName}>
          {props.projectName}
        </p>
        <div class="mt-2 hidden flex-wrap items-center gap-1.5 sm:flex">
          <Show
            when={props.live}
            fallback={
              <span class="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600" title="No running dev server is connected">
                Static scan
              </span>
            }
          >
            <span class="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
              Live
            </span>
          </Show>
          <Show when={props.nextVersion}>
            <span class="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700">
              Next {props.nextVersion}
            </span>
          </Show>
        </div>
      </div>
      <nav aria-label="Dashboard sections" class="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        <ul class="flex flex-col gap-0.5">
          <For each={DASHBOARD_SECTIONS}>
            {(item) => {
              const selected = () => props.section === item.id;
              const count = () => props.count(item.id);
              return (
                <li>
                  <button
                    type="button"
                    title={item.label}
                    aria-current={selected() ? 'page' : undefined}
                    class={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm ${selected() ? 'bg-white font-semibold text-slate-900 shadow-sm' : 'text-slate-600 hover:bg-white/80 hover:text-slate-900'}`}
                    onClick={() => props.onSelect(item.id)}
                  >
                    <SectionIcon id={item.id} />
                    <span class="sr-only sm:not-sr-only sm:min-w-0 sm:flex-1 sm:truncate sm:text-left">{item.label}</span>
                    <Show when={count() !== undefined}>
                      <span class="ml-auto hidden rounded-full bg-slate-200/80 px-1.5 text-[11px] font-medium tabular-nums text-slate-500 sm:inline">
                        {count()}
                      </span>
                    </Show>
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </nav>
      <p class="hidden truncate border-t border-slate-200 px-4 py-3 text-[11px] text-slate-400 sm:block" title={props.projectRoot}>
        {props.projectRoot}
      </p>
    </aside>
  );
}
