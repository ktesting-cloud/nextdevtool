import { createMemo, For, Show } from 'solid-js';
import type { EnvVariableInfo } from '../../types.js';
import { publishEnvVariables } from '../../ui/env.js';
import { Chip, EmptyState, Panel, StatGrid } from '../components/ui';

export function EnvPanel(props: { envVariables: EnvVariableInfo[] }) {
  const rows = createMemo(() => publishEnvVariables(props.envVariables));
  const exposedCount = createMemo(() => rows().filter((row) => row.exposed).length);
  const nameCount = createMemo(() => new Set(rows().map((row) => row.name)).size);

  return (
    <Panel
      title="Environment variables"
      description="Names read from process.env, with the file and line of each read. A read in a client file is marked exposed."
      count={rows().length}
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
        <ul class="flex flex-col gap-2" aria-label="Environment reads">
          <For each={rows()}>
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
      </Show>
    </Panel>
  );
}
