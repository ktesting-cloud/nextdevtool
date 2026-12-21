import { createMemo, createSignal, For, Show } from 'solid-js';
import type { NetworkCall, NetworkProtocol } from '../../types.js';
import { Chip, EmptyState, Panel, fieldClass, type ChipTone } from '../components/ui';

const PROTOCOLS: { id: 'all' | NetworkProtocol; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'rest', label: 'REST' },
  { id: 'websocket', label: 'WebSocket' },
  { id: 'sse', label: 'SSE' },
];

const PROTOCOL_LABEL: Record<NetworkProtocol, string> = {
  rest: 'REST',
  websocket: 'WebSocket',
  sse: 'SSE',
};

const LIBRARY_LABEL: Record<NetworkCall['library'], string> = {
  fetch: 'fetch',
  axios: 'axios',
  ky: 'ky',
  websocket: 'WebSocket',
  eventsource: 'EventSource',
  xhr: 'XMLHttpRequest',
  beacon: 'sendBeacon',
};

function protocolTone(protocol: NetworkProtocol): ChipTone {
  if (protocol === 'rest') return 'green';
  if (protocol === 'websocket') return 'blue';
  return 'violet';
}

function methodOrProtocol(call: NetworkCall): string {
  if (call.method) return call.method;
  if (call.protocol === 'websocket') return 'WebSocket';
  if (call.protocol === 'sse') return 'SSE';
  return 'Unknown';
}

function runtimeValue(value: NetworkCall['status']): string {
  return value === 'unavailable' ? 'Unavailable' : value;
}

export function NetworkPanel(props: { calls: NetworkCall[] }) {
  const [protocol, setProtocol] = createSignal<(typeof PROTOCOLS)[number]['id']>('all');
  const [query, setQuery] = createSignal('');
  const [selectedId, setSelectedId] = createSignal<string | null>(null);

  const filtered = createMemo(() => {
    const kind = protocol();
    const term = query().trim().toLowerCase();
    return props.calls.filter((call) => {
      if (kind !== 'all' && call.protocol !== kind) return false;
      if (!term) return true;
      const haystack = `${call.url ?? ''} ${call.method ?? ''} ${call.library} ${call.file} ${call.protocol}`.toLowerCase();
      return haystack.includes(term);
    });
  });

  const selected = createMemo(() => filtered().find((call) => call.id === selectedId()) ?? filtered()[0]);

  return (
    <Panel
      title="Network"
      description="Outbound calls found in source. Response status and timing are unavailable — the scan and /_next/mcp do not include a request log."
      count={props.calls.length}
      controls={
        <input
          type="search"
          class={fieldClass}
          aria-label="Search calls"
          placeholder="Search calls"
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
      }
    >
      <div class="flex flex-wrap gap-1.5" role="group" aria-label="Protocol">
        <For each={PROTOCOLS}>
          {(item) => {
            const count = () =>
              item.id === 'all' ? props.calls.length : props.calls.filter((call) => call.protocol === item.id).length;
            const active = () => protocol() === item.id;
            return (
              <button
                type="button"
                aria-pressed={active()}
                class={`rounded-full border px-2.5 py-1 text-xs font-semibold ${active() ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'}`}
                onClick={() => setProtocol(item.id)}
              >
                {item.label} <span class="tabular-nums">{count()}</span>
              </button>
            );
          }}
        </For>
      </div>
      <Show when={props.calls.length > 0} fallback={<EmptyState>No outbound fetch, axios, or WebSocket calls found in source.</EmptyState>}>
        <Show
          when={filtered().length > 0}
          fallback={<EmptyState>No calls match this protocol.</EmptyState>}
        >
          <div class="grid min-h-80 gap-4 lg:grid-cols-[minmax(0,320px)_1fr]">
            <ul class="overflow-hidden rounded-xl border border-slate-200" aria-label="Outbound calls">
              <For each={filtered()}>
                {(call) => (
                  <li class="border-b border-slate-100 last:border-0">
                    <button
                      type="button"
                      aria-current={call.id === selected()?.id ? 'true' : undefined}
                      class={`flex w-full flex-col items-start gap-1 px-3 py-2 text-left ${call.id === selected()?.id ? 'bg-slate-50' : 'hover:bg-slate-50'}`}
                      onClick={() => setSelectedId(call.id)}
                    >
                      <span class="flex w-full min-w-0 items-center gap-2">
                        <Chip tone={protocolTone(call.protocol)}>{call.method ?? PROTOCOL_LABEL[call.protocol]}</Chip>
                        <span class="truncate text-sm font-medium text-slate-900">{call.url ?? 'Dynamic'}</span>
                      </span>
                      <span class="w-full truncate text-xs text-slate-500">
                        {LIBRARY_LABEL[call.library]} · {call.file}:{call.line}
                      </span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
            <Show when={selected()}>
              {(call) => (
                <article class="rounded-xl border border-slate-200 bg-white p-4" aria-label="Call detail">
                  <header class="mb-4 flex flex-wrap items-center gap-2">
                    <Chip tone={protocolTone(call().protocol)}>{PROTOCOL_LABEL[call().protocol]}</Chip>
                    <span class="text-xs text-slate-500">{LIBRARY_LABEL[call().library]}</span>
                  </header>
                  <dl class="grid gap-4 sm:grid-cols-2">
                    <div class="min-w-0 sm:col-span-2">
                      <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">URL</dt>
                      <dd class="mt-1 break-all font-mono text-sm text-slate-900">{call().url ?? 'Dynamic'}</dd>
                    </div>
                    <div>
                      <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Method or protocol</dt>
                      <dd class="mt-1 text-sm text-slate-900">{methodOrProtocol(call())}</dd>
                    </div>
                    <div>
                      <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Status</dt>
                      <dd class="mt-1 text-sm text-slate-400" title="Not available from the source scan">
                        {runtimeValue(call().status)}
                      </dd>
                    </div>
                    <div>
                      <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Timing</dt>
                      <dd class="mt-1 text-sm text-slate-400" title="Not available from the source scan">
                        {runtimeValue(call().timing)}
                      </dd>
                    </div>
                    <div class="min-w-0">
                      <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Location</dt>
                      <dd class="mt-1 break-all font-mono text-sm text-slate-900">
                        {call().file}:{call().line}
                      </dd>
                    </div>
                  </dl>
                </article>
              )}
            </Show>
          </div>
        </Show>
      </Show>
    </Panel>
  );
}
