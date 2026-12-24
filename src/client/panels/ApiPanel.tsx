import { createEffect, createMemo, createSignal, For, on, onMount, Show } from 'solid-js';
import type { ApiEndpointInfo, ApiInput, DevServerStatus, HttpMethod } from '../../types.js';
import { buildGetDraft, buildTryDraft, emptyTryValues, endpointLabel, editorSourceUrl, inputsOf, isListedEndpoint, type TryDraft, type TryFieldValues } from '../../ui/apiExplorer.js';
import { Chip, EmptyState, Panel, fieldClass, type ChipTone } from '../components/ui';

const INPUT_LABEL: Record<ApiInput['source'], string> = {
  path: 'Path',
  query: 'Query',
  header: 'Header',
  cookie: 'Cookie',
  body: 'Body',
  argument: 'Argument',
};

interface TryResult {
  error?: string;
  url?: string;
  status?: number;
  statusText?: string;
  durationMs?: number;
  headers?: [string, string][];
  body?: string;
  truncated?: boolean;
}

function methodTone(method: HttpMethod): ChipTone {
  if (method === 'GET') return 'green';
  if (method === 'POST') return 'blue';
  if (method === 'PUT' || method === 'PATCH') return 'amber';
  if (method === 'DELETE') return 'red';
  return 'neutral';
}

function sortEndpoints(endpoints: ApiEndpointInfo[]): ApiEndpointInfo[] {
  return [...endpoints].sort((a, b) => {
    const label = endpointLabel(a).localeCompare(endpointLabel(b));
    if (label !== 0) return label;
    const file = a.file.localeCompare(b.file);
    if (file !== 0) return file;
    return (a.methods[0] ?? '').localeCompare(b.methods[0] ?? '');
  });
}

export function ApiPanel(props: { endpoints: ApiEndpointInfo[]; projectRoot: string; basePath?: string | undefined }) {
  const listed = createMemo(() => sortEndpoints(props.endpoints.filter(isListedEndpoint)));
  const [search, setSearch] = createSignal('');
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [target, setTarget] = createSignal<DevServerStatus | null>(null);
  const [values, setValues] = createSignal<TryFieldValues>(emptyTryValues());
  const [sendingId, setSendingId] = createSignal<string | null>(null);
  // The last response of each handler, so moving between handlers does not lose it.
  const [results, setResults] = createSignal<Record<string, TryResult>>({});

  const filtered = createMemo(() => {
    const term = search().trim().toLowerCase();
    if (!term) return listed();
    return listed().filter((endpoint) => {
      const runtime = endpoint.runtime ?? '';
      const action = endpoint.action ?? '';
      const methods = endpoint.methods.join(' ') || (endpoint.action ? '' : 'unknown');
      return `${methods} ${endpoint.path} ${action} ${endpoint.file} ${runtime}`.toLowerCase().includes(term);
    });
  });
  const selected = createMemo(() => filtered().find((endpoint) => endpoint.id === selectedId()) ?? filtered()[0]);
  const serverUp = () => target()?.reachable === true && Boolean(target()?.url);
  const showRuntime = () => listed().some((endpoint) => Boolean(endpoint.runtime));

  onMount(() => {
    void fetch('/api/target')
      .then((response) => response.json())
      .then((data: DevServerStatus) => setTarget(data))
      .catch(() => setTarget({ url: null, source: 'none', mcpReachable: false, reachable: false }));
  });

  // A memo compares by value, so a new snapshot with the same endpoint keeps the typed fields.
  const activeId = createMemo(() => selected()?.id);
  const result = () => results()[activeId() ?? ''];
  const sending = () => sendingId() !== null;
  createEffect(
    on(
      activeId,
      () => setValues(emptyTryValues()),
    ),
  );

  function updateValue(group: 'path' | 'query' | 'header' | 'cookie' | 'body', name: string, value: string) {
    setValues((current) => ({ ...current, [group]: { ...current[group], [name]: value } }));
  }

  async function sendRequest(draft: TryDraft | null) {
    const endpoint = selected();
    const current = target();
    if (!endpoint || !current?.reachable || !current.url || !draft || sending()) return;
    const { id } = endpoint;
    const setResult = (value: TryResult) => setResults((all) => ({ ...all, [id]: value }));
    setSendingId(id);
    try {
      const response = await fetch('/api/try', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const data = (await response.json()) as TryResult;
      setResult(data);
    } catch (error) {
      setResult({ error: error instanceof Error ? error.message : 'Request failed.' });
    } finally {
      setSendingId(null);
    }
  }

  return (
    <Panel
      title="API explorer"
      description="Route handlers and server actions found in source. Try sends to the Next dev server."
      count={listed().length}
      controls={
        <input
          type="search"
          class={fieldClass}
          aria-label="Search handlers"
          placeholder="Search handlers"
          value={search()}
          onInput={(event) => setSearch(event.currentTarget.value)}
        />
      }
    >
      <Show when={listed().length > 0} fallback={<EmptyState>No route handlers or server actions found.</EmptyState>}>
        <Show when={filtered().length > 0} fallback={<EmptyState>No handlers match this search.</EmptyState>}>
          <div class="grid min-h-80 gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
            <div class="overflow-hidden rounded-xl border border-slate-200">
              <div
                class={`grid gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 ${showRuntime() ? 'grid-cols-[4.25rem_minmax(0,1.1fr)_minmax(0,1.2fr)_5rem]' : 'grid-cols-[4.25rem_minmax(0,1.1fr)_minmax(0,1.2fr)]'}`}
              >
                <span>Method</span>
                <span>Path</span>
                <span>File</span>
                <Show when={showRuntime()}>
                  <span>Runtime</span>
                </Show>
              </div>
              <ul aria-label="Route handlers">
                <For each={filtered()}>
                  {(endpoint) => (
                    <li class="border-b border-slate-100 last:border-0">
                      <button
                        type="button"
                        aria-current={endpoint.id === selected()?.id ? 'true' : undefined}
                        class={`grid w-full items-center gap-3 px-3 py-2 text-left ${showRuntime() ? 'grid-cols-[4.25rem_minmax(0,1.1fr)_minmax(0,1.2fr)_5rem]' : 'grid-cols-[4.25rem_minmax(0,1.1fr)_minmax(0,1.2fr)]'} ${endpoint.id === selected()?.id ? 'bg-slate-50' : 'hover:bg-slate-50'}`}
                        onClick={() => setSelectedId(endpoint.id)}
                      >
                        <span>
                          <Show when={endpoint.methods[0]} fallback={<Show when={endpoint.action} fallback={<Chip tone="neutral">Unknown</Chip>}><Chip tone="violet">action</Chip></Show>}>
                            {(method) => <Chip tone={methodTone(method())}>{method()}</Chip>}
                          </Show>
                        </span>
                        <span class="truncate font-mono text-sm text-slate-900">{endpointLabel(endpoint)}</span>
                        <span class="truncate font-mono text-xs text-slate-500">{endpoint.file}</span>
                        <Show when={showRuntime()}>
                          <span class="truncate font-mono text-xs text-slate-700">{endpoint.runtime ?? ''}</span>
                        </Show>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </div>
            <Show when={selected()}>
              {(endpoint) => (
                <div class="flex flex-col gap-4">
                  <section class="rounded-xl border border-slate-200 bg-white p-4" aria-label="Request shape">
                    <h3 class="text-sm font-semibold text-slate-900">Request</h3>
                    <dl class="mt-3 grid gap-3">
                      <Show when={endpoint().source !== 'server-action'}>
                        <div>
                          <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Method</dt>
                          <dd class="mt-1 text-sm text-slate-900">{endpoint().methods[0] ?? 'Unknown'}</dd>
                        </div>
                      </Show>
                      <Show when={endpoint().path}>
                        <div>
                          <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Path</dt>
                          <dd class="mt-1 break-all font-mono text-sm text-slate-900">{endpoint().path}</dd>
                        </div>
                      </Show>
                      <Show when={endpoint().action}>
                        <div>
                          <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Action</dt>
                          <dd class="mt-1 font-mono text-sm text-slate-900">{endpoint().action}</dd>
                        </div>
                      </Show>
                      <Show when={endpoint().runtime}>
                        <div>
                          <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Runtime</dt>
                          <dd class="mt-1 font-mono text-sm text-slate-900">{endpoint().runtime}</dd>
                        </div>
                      </Show>
                      <div>
                        <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">File</dt>
                        <dd class="mt-1 break-all font-mono text-sm text-slate-900">
                          <a class="underline hover:text-indigo-700" href={editorSourceUrl(props.projectRoot, endpoint().file, endpoint().line)}>
                            {endpoint().file}
                            <Show when={endpoint().line}>{`:${endpoint().line}`}</Show>
                          </a>
                        </dd>
                      </div>
                      <Show when={endpoint().requestSource}>
                        {(source) => (
                          <div>
                            <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Implementation</dt>
                            <dd class="mt-1 break-all font-mono text-sm text-slate-900">
                              <a class="underline hover:text-indigo-700" href={editorSourceUrl(props.projectRoot, source().file, source().line)}>
                                {source().file}:{source().line}
                              </a>
                            </dd>
                          </div>
                        )}
                      </Show>
                      <Show when={endpoint().description}>
                        <div>
                          <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Description</dt>
                          <dd class="mt-1 text-sm text-slate-600">{endpoint().description}</dd>
                        </div>
                      </Show>
                      <For each={endpoint().request ?? []}>
                        {(input) => (
                          <Show when={input.name}>
                            <div>
                              <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{INPUT_LABEL[input.source]}</dt>
                              <dd class="mt-1 break-all font-mono text-sm text-slate-900">
                                {input.name}
                                <Show when={input.detail}>{` · ${input.detail}`}</Show>
                              </dd>
                            </div>
                          </Show>
                        )}
                      </For>
                    </dl>
                    <Show when={endpoint().inputsUnknown || endpoint().request.length === 0}>
                      <p class="mt-3 text-sm text-slate-500">
                        {endpoint().inputsUnknown ? 'Handler inputs are unknown. Path parameters come from the route filename.' : 'No explicit request fields detected.'}
                      </p>
                    </Show>
                  </section>
                  <section class="rounded-xl border border-slate-200 bg-white p-4" aria-label="Try request">
                    <h3 class="text-sm font-semibold text-slate-900">Try</h3>
                    <Show when={target()} fallback={<p class="mt-3 text-sm text-slate-500">Checking the Next server…</p>}>
                      <Show
                        when={serverUp()}
                        fallback={
                          <div class="mt-3">
                            <p class="text-sm text-slate-700">No dev server is up. If yours uses a port outside 3000-3010, restart nextdevtool with --target.</p>
                            <Show when={target()?.url}>
                              <p class="mt-1 break-all font-mono text-xs text-slate-500">Checked {target()?.url}.</p>
                            </Show>
                          </div>
                        }
                      >
                        <p class="mt-3 break-all text-sm text-slate-700">
                          Sends to <span class="font-mono text-slate-900">{target()?.url}</span>
                        </p>
                        <Show
                          when={endpoint().source !== 'server-action' && endpoint().path && endpoint().methods[0]}
                          fallback={
                            <p class="mt-3 text-sm text-slate-500">
                              {endpoint().source === 'server-action'
                                ? 'The source does not prove a request URL, so this is not sent.'
                                : 'The source does not name an HTTP method, so this is not sent.'}
                            </p>
                          }
                        >
                          <div class="mt-3 flex flex-col gap-3">
                            <For each={inputsOf(endpoint(), 'path')}>
                              {(input) => (
                                <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                  Path {input.name}
                                  <input
                                    class={`${fieldClass} mt-1 w-full font-mono text-xs`}
                                    aria-label={`Path ${input.name}`}
                                    value={values().path[input.name] ?? ''}
                                    onInput={(event) => updateValue('path', input.name, event.currentTarget.value)}
                                  />
                                </label>
                              )}
                            </For>
                            <For each={inputsOf(endpoint(), 'query')}>
                              {(input) => (
                                <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                  Query {input.name}
                                  <input
                                    class={`${fieldClass} mt-1 w-full font-mono text-xs`}
                                    aria-label={`Query ${input.name}`}
                                    value={values().query[input.name] ?? ''}
                                    onInput={(event) => updateValue('query', input.name, event.currentTarget.value)}
                                  />
                                </label>
                              )}
                            </For>
                            <For each={inputsOf(endpoint(), 'header')}>
                              {(input) => (
                                <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                  Header {input.name}
                                  <input
                                    class={`${fieldClass} mt-1 w-full font-mono text-xs`}
                                    aria-label={`Header ${input.name}`}
                                    value={values().header[input.name] ?? ''}
                                    onInput={(event) => updateValue('header', input.name, event.currentTarget.value)}
                                  />
                                </label>
                              )}
                            </For>
                            <For each={inputsOf(endpoint(), 'cookie')}>
                              {(input) => (
                                <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                  Cookie {input.name}
                                  <input
                                    class={`${fieldClass} mt-1 w-full font-mono text-xs`}
                                    aria-label={`Cookie ${input.name}`}
                                    value={values().cookie[input.name] ?? ''}
                                    onInput={(event) => updateValue('cookie', input.name, event.currentTarget.value)}
                                  />
                                </label>
                              )}
                            </For>
                            <For each={specificBody(endpoint())}>
                              {(input) => (
                                <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                                  Body {input.name}
                                  <input
                                    class={`${fieldClass} mt-1 w-full font-mono text-xs`}
                                    aria-label={`Body ${input.name}`}
                                    value={values().body[input.name] ?? ''}
                                    onInput={(event) => updateValue('body', input.name, event.currentTarget.value)}
                                  />
                                </label>
                              )}
                            </For>
                            <Show when={genericBody(endpoint())}>
                              <label class="block text-[11px] font-semibold uppercase tracking-wider text-slate-500" for="api-body">
                                Body
                                <textarea
                                  id="api-body"
                                  class={`${fieldClass} mt-1 min-h-24 w-full font-mono text-xs`}
                                  spellcheck={false}
                                  value={values().rawBody}
                                  onInput={(event) => setValues((current) => ({ ...current, rawBody: event.currentTarget.value }))}
                                />
                              </label>
                            </Show>
                            <div class="flex flex-wrap gap-2">
                              <button
                                type="button"
                                class="rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
                                disabled={sending() || buildTryDraft(endpoint(), values(), props.basePath) === null}
                                onClick={() => void sendRequest(buildTryDraft(endpoint(), values(), props.basePath))}
                              >
                                {sendingId() === endpoint().id ? 'Sending…' : 'Send'}
                              </button>
                              <Show when={endpoint().methods[0] && endpoint().methods[0] !== 'GET'}>
                                <button
                                  type="button"
                                  class="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 disabled:opacity-60"
                                  disabled={sending() || buildGetDraft(endpoint(), values(), props.basePath) === null}
                                  onClick={() => void sendRequest(buildGetDraft(endpoint(), values(), props.basePath))}
                                >
                                  Send GET
                                </button>
                              </Show>
                            </div>
                            <Show when={endpoint().methods[0] && endpoint().methods[0] !== 'GET'}>
                              <p class="text-xs text-slate-500">Send GET reads this path. It does not claim the source exports GET.</p>
                            </Show>
                          </div>
                        </Show>
                        <Show when={result()}>
                          {(payload) => (
                            <div class="mt-4">
                              <Show when={payload().error === 'no-dev-server'}>
                                <p class="text-sm text-slate-700">No dev server is up.</p>
                              </Show>
                              <Show when={payload().error && payload().error !== 'no-dev-server'}>
                                <p class="text-sm text-red-700">{payload().error}</p>
                              </Show>
                              <Show when={typeof payload().status === 'number'}>
                                <p class="text-sm text-slate-900">
                                  {payload().status} {payload().statusText ?? ''}
                                  <Show when={payload().durationMs !== undefined}>
                                    <span class="ml-2 tabular-nums text-slate-500">{payload().durationMs} ms</span>
                                  </Show>
                                </p>
                                <Show when={payload().url}>
                                  <p class="mt-1 break-all font-mono text-xs text-slate-500">Sent to {payload().url}</p>
                                </Show>
                              </Show>
                              <Show when={payload().headers?.length}>
                                <details class="mt-2 rounded-lg border border-slate-200 px-3 py-2 text-xs">
                                  <summary class="cursor-pointer font-semibold text-slate-800">Response headers ({payload().headers?.length})</summary>
                                  <ul class="mt-2 space-y-1 font-mono">
                                    <For each={payload().headers}>
                                      {([name, value]) => (
                                        <li class="[overflow-wrap:anywhere]">
                                          <span class="text-slate-500">{name}:</span> {value}
                                        </li>
                                      )}
                                    </For>
                                  </ul>
                                </details>
                              </Show>
                              <Show when={payload().body}>
                                <pre class="mt-2 max-h-64 overflow-auto rounded-lg bg-slate-50 p-3 text-xs">{formatBody(payload().body ?? '')}</pre>
                              </Show>
                              <Show when={payload().truncated}>
                                <p class="mt-2 text-xs text-slate-500">Response truncated.</p>
                              </Show>
                            </div>
                          )}
                        </Show>
                      </Show>
                    </Show>
                  </section>
                </div>
              )}
            </Show>
          </div>
        </Show>
      </Show>
    </Panel>
  );
}

function specificBody(endpoint: ApiEndpointInfo): ApiInput[] {
  return inputsOf(endpoint, 'body').filter((input) => !isGenericBody(input.name));
}

function genericBody(endpoint: ApiEndpointInfo): boolean {
  return inputsOf(endpoint, 'body').some((input) => isGenericBody(input.name));
}

function isGenericBody(name: string): boolean {
  return name === 'json' || name === 'formData' || name === 'text' || name === 'body';
}

function formatBody(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}
