import { batch, createMemo, createSignal, For, Show } from 'solid-js';
import type { EnvVariableInfo } from '../../types.js';
import { componentPage, ROWS_PER_PAGE } from '../../ui/componentViews.js';
import { filterEnvVariables, publishEnvVariables } from '../../ui/env.js';
import { ComponentPager } from '../components/ComponentPager';
import { Chip, EmptyState, Panel, SearchField, StatGrid } from '../components/ui';

export function EnvPanel(props: { envVariables: EnvVariableInfo[] }) {
  const rows = createMemo(() => publishEnvVariables(props.envVariables));
  const [query, setQuery] = createSignal('');
  const [page, setPage] = createSignal(1);
  const filtered = createMemo(() => filterEnvVariables(rows(), query()));
  const view = createMemo(() => componentPage(filtered(), page(), ROWS_PER_PAGE));
  const exposedCount = createMemo(() => rows().filter((row) => row.exposed).length);
  const nameCount = createMemo(() => new Set(rows().map((row) => row.name)).size);

  return (
    <Panel
      title="Environment variables"
      description="Names read from process.env, with the file and line of each read. A read in client code is marked exposed."
      count={filtered().length}
      controls={<SearchField label="Search environment variables" placeholder="Name or file" value={query()} onSearch={(value) => batch(() => { setQuery(value); setPage(1); })} />}
    >
      <Show when={rows().length > 0} fallback={<EmptyState>No environment reads detected.</EmptyState>}>
        <StatGrid
          label="Environment read summary"
          items={[
            { label: 'Reads', value: String(rows().length) },
            { label: 'Names', value: String(nameCount()) },
            { label: 'Exposed', value: String(exposedCount()) },
            { label: 'Server', value: String(rows().length - exposedCount()) },
          ]}
        />
        <Show when={filtered().length > 0} fallback={<EmptyState>No environment reads match this search.</EmptyState>}>
          <ul class="flex flex-col gap-2" aria-label="Environment reads">
            <For each={view().items}>
              {(row) => (
                <li class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2">
                  <span class="font-mono text-sm font-medium text-slate-900">{row.name}</span>
                  <span class="flex flex-wrap items-center gap-2">
                    <code class="break-all rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-600">
                      {row.file}:{row.line}
                    </code>
                    <Chip tone={row.side === 'client' ? 'green' : 'neutral'}>{row.side === 'client' ? 'Client' : 'Server'}</Chip>
                    <Show when={row.exposed}>
                      <Chip tone="amber">Exposed</Chip>
                    </Show>
                  </span>
                </li>
              )}
            </For>
          </ul>
          <ComponentPager view={view()} label="Environment read pages" onPage={setPage} />
        </Show>
      </Show>
    </Panel>
  );
}
