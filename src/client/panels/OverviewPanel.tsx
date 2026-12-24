import { createMemo, For, Show } from 'solid-js';
import type { LiveMcpSnapshot, ProjectSnapshot } from '../../types.js';
import type { OverviewCountRow, OverviewKvRow } from '../../ui/overview.js';
import { buildOverview } from '../../ui/overview.js';
import type { SectionId } from '../../ui/sections.js';

/** Lets a long path wrap after a separator instead of in the middle of a name. */
function PathText(props: { text: string }) {
  return <For each={props.text.split(/(?<=[\\/])/)}>{(part) => <>{part}<wbr /></>}</For>;
}

function KvTable(props: { title: string; rows: OverviewKvRow[] }) {
  return (
    <section class="mb-2 w-full break-inside-avoid overflow-hidden rounded-md border border-slate-200 bg-white" aria-label={props.title}>
      <h3 class="border-b border-slate-100 bg-slate-50 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {props.title}
      </h3>
      <table class="w-full border-collapse text-xs">
        <tbody>
          <For each={props.rows}>
            {(row) => (
              <tr class="border-b border-slate-100 last:border-b-0">
                <th class="w-[44%] px-2 py-1 text-left align-top font-medium text-slate-500" scope="row">
                  {row.label}
                </th>
                <td class="px-2 py-1 align-top text-slate-900 [overflow-wrap:anywhere]"><PathText text={row.value} /></td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </section>
  );
}

function CountTable(props: { rows: OverviewCountRow[]; onOpen: (section: SectionId) => void }) {
  return (
    <section class="overflow-hidden rounded-md border border-slate-200 bg-white" aria-label="Snapshot counts">
      <h3 class="border-b border-slate-100 bg-slate-50 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        Snapshot
      </h3>
      <table class="w-full border-collapse text-xs">
        <thead>
          <tr class="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-500">
            <th class="px-2 py-1 text-left font-semibold" scope="col">
              Section
            </th>
            <th class="w-16 px-2 py-1 text-right font-semibold" scope="col">
              Count
            </th>
            <th class="px-2 py-1 text-left font-semibold" scope="col">
              Detail
            </th>
          </tr>
        </thead>
        <tbody>
          <For each={props.rows}>
            {(row) => (
              <tr class="border-b border-slate-100 last:border-b-0">
                <th class="px-2 py-1 text-left align-top font-medium text-slate-900" scope="row">
                  <Show when={row.section} fallback={<span>{row.label}</span>}>
                    {(section) => (
                      <button type="button" class="text-left hover:underline" onClick={() => props.onOpen(section())}>
                        {row.label}
                      </button>
                    )}
                  </Show>
                </th>
                <td class="px-2 py-1 text-right align-top font-semibold tabular-nums text-slate-900">{row.count}</td>
                <td class="break-words px-2 py-1 align-top text-slate-600">{row.detail}</td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </section>
  );
}

export function OverviewPanel(props: { snapshot: ProjectSnapshot; live: LiveMcpSnapshot | null; logs: string[]; onOpen: (section: SectionId) => void }) {
  const model = createMemo(() => buildOverview(props.snapshot, props.live, props.logs));
  const tables = createMemo(() => {
    const current = model();
    const next: { title: string; rows: OverviewKvRow[] }[] = [{ title: 'Project', rows: current.project }];
    if (current.live) next.push({ title: 'Live status', rows: current.live });
    const rest: { title: string; rows: OverviewKvRow[] }[] = [
      { title: 'Routes', rows: current.routes },
      { title: 'Components', rows: current.components },
      { title: 'Packages', rows: current.packages },
      { title: 'Env', rows: current.env },
      { title: 'Middleware', rows: current.middleware },
      { title: 'Network', rows: current.network },
      { title: 'Pages', rows: current.pages },
      { title: 'API', rows: current.api },
      { title: 'Data fetching', rows: current.dataFetching },
      { title: 'Assets', rows: current.assets },
      { title: 'Next.js config', rows: current.config },
    ];
    for (const table of rest) {
      if (table.rows.length > 0) next.push(table);
    }
    return next;
  });

  return (
    <div class="w-full">
      <h2 class="sr-only">Overview</h2>
      <CountTable rows={model().inventory} onOpen={props.onOpen} />
      <div class="mt-2 columns-1 gap-2 lg:columns-2">
        <For each={tables()}>
          {(table) => <KvTable title={table.title} rows={table.rows} />}
        </For>
      </div>
    </div>
  );
}
