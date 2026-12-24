import { batch, createMemo, createSignal, For, Show } from 'solid-js';
import type { ComponentDependencyGraph, ComponentDependencyNode } from '../../types.js';
import { boundaryHint, boundaryLabel, boundaryTone, formatDataCall } from '../../ui/boundary.js';
import {
  componentPage,
  componentRelationships,
  filterGraphNodes,
  GRAPH_FILTERS,
  type GraphFilter,
  type RelationshipDirection,
  otherNames,
} from '../../ui/componentViews.js';
import { ComponentPager } from '../components/ComponentPager';
import { Chip, EmptyState, Panel, fieldClass } from '../components/ui';

function evidenceRows(node: ComponentDependencyNode) {
  return [
    { label: 'Source importers', values: node.importedBy.map((importer) => importer.file) },
    { label: 'Hooks', values: node.hooksCalled.map((hook) => hook.name) },
    { label: 'Data calls', values: node.dataCalls.map((call) => `${formatDataCall(call)} · ${call.line}`) },
    {
      label: 'Routes',
      values: node.renderedBy.map((route) => `${route.path} · ${route.kind} · ${route.file}`),
      total: node.renderedByTotal,
    },
  ].filter((row) => row.values.length);
}

/** Client or Server for a component. A hook or utility runs wherever it is called, so it shows its kind. */
function NodeChip(props: { node: ComponentDependencyNode }) {
  return (
    <Show when={props.node.kind === 'component'} fallback={<Chip>{props.node.kind === 'hook' ? 'Hook' : 'Utility'}</Chip>}>
      <Chip tone={boundaryTone(props.node.boundary)} title={boundaryHint(props.node)}>{boundaryLabel(props.node.boundary)}</Chip>
    </Show>
  );
}

function ComponentEvidence(props: { label: string; values: string[]; total?: number | undefined }) {
  const [page, setPage] = createSignal(1);
  const view = createMemo(() => componentPage(props.values, page(), 10));
  return (
    <details class="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
      <summary class="cursor-pointer font-semibold text-slate-800">
        {props.label} ({props.total && props.total > props.values.length ? `first ${props.values.length} of ${props.total}` : props.values.length})
      </summary>
      <ul class="my-2 space-y-1">
        <For each={view().items}>{(value) => <li class="break-all font-mono text-slate-600">{value}</li>}</For>
      </ul>
      <ComponentPager view={view()} label={`${props.label} pages`} onPage={setPage} />
    </details>
  );
}

export function ComponentRelationshipsPanel(props: { graph: ComponentDependencyGraph }) {
  const [query, setQuery] = createSignal('');
  const [boundary, setBoundary] = createSignal<GraphFilter>('all');
  const [selectedId, setSelectedId] = createSignal<string>();
  const [listPage, setListPage] = createSignal(1);
  const [relationsPage, setRelationsPage] = createSignal(1);
  const [direction, setDirection] = createSignal<RelationshipDirection | 'all'>('all');

  const nodes = createMemo(() => [...props.graph.nodes].sort((a, b) =>
    b.dependents.length - a.dependents.length || a.exportedName.localeCompare(b.exportedName) || a.file.localeCompare(b.file)));
  const byId = createMemo(() => new Map(props.graph.nodes.map((node) => [node.id, node])));
  const matches = createMemo(() => filterGraphNodes(nodes(), boundary(), query()));
  const choices = createMemo(() => componentPage(matches(), listPage(), 25));
  const selected = createMemo(() => {
    const id = selectedId();
    return (id ? byId().get(id) : undefined) ?? choices().items[0];
  });
  const relationships = createMemo(() => {
    const node = selected();
    return node ? componentRelationships(node, byId()) : [];
  });
  const results = createMemo(() => {
    const filter = direction();
    const rows = filter === 'all' ? relationships() : relationships().filter((row) => row.direction === filter);
    return componentPage(rows, relationsPage(), 15);
  });

  function selectComponent(id?: string) {
    setSelectedId(id);
    setRelationsPage(1);
  }

  function resetList() {
    setListPage(1);
    selectComponent();
  }

  return (
    <Panel
      title="Component relationships"
      count={matches().length}
      controls={
        <>
          <select
            class={fieldClass}
            aria-label="Filter files by type"
            value={boundary()}
            onChange={(event) => batch(() => {
              setBoundary(event.currentTarget.value as GraphFilter);
              resetList();
            })}
          >
            <For each={GRAPH_FILTERS}>{(item) => <option value={item.id}>{item.label}</option>}</For>
          </select>
          <input
            type="search"
            class={fieldClass}
            aria-label="Search components"
            placeholder="Search by name or file"
            value={query()}
            onInput={(event) => batch(() => {
              setQuery(event.currentTarget.value);
              resetList();
            })}
          />
        </>
      }
    >
      <Show when={matches().length} fallback={<EmptyState>No components match your search.</EmptyState>}>
        <div class="grid items-start gap-4 xl:grid-cols-[minmax(13rem,0.3fr)_minmax(0,1fr)]">
          <aside aria-label="Component list" class="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
            <ul class="max-h-[29rem] divide-y divide-slate-100 overflow-auto">
              <For each={choices().items}>
                {(node) => (
                  <li>
                    <button
                      type="button"
                      class={`w-full px-3 py-2 text-left ${node.id === selected()?.id ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
                      aria-pressed={node.id === selected()?.id}
                      onClick={() => batch(() => selectComponent(node.id))}
                    >
                      <span class="flex items-center gap-2">
                        <span class="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{node.exportedName}</span>
                        <NodeChip node={node} />
                      </span>
                      <span class="mt-0.5 block truncate text-xs text-slate-500" title={node.file}>{node.file}</span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
            <Show when={choices().pages > 1}>
              <div class="border-t border-slate-200 p-2.5">
                <ComponentPager view={choices()} label="Component selection pages" onPage={(next) => batch(() => {
                  setListPage(next);
                  selectComponent();
                })} />
              </div>
            </Show>
          </aside>
          <Show when={selected()}>
            {(node) => (
              <section aria-label="Selected component" class="flex min-w-0 flex-col gap-3">
                <div class="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <header class="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
                    <div class="min-w-0">
                      <div class="flex flex-wrap items-center gap-2">
                        <h3 class="break-all font-mono text-sm font-semibold text-slate-900">{node().exportedName}</h3>
                        <Show when={otherNames(node())}>
                          {(others) => (
                            <span class="text-xs text-slate-500" title={node().names?.join(', ')}>{others()}</span>
                          )}
                        </Show>
                        <NodeChip node={node()} />
                      </div>
                      <p class="mt-1 break-all font-mono text-xs text-slate-600">{node().file}</p>
                    </div>
                    <select
                      class={fieldClass}
                      aria-label="Relationship direction"
                      value={direction()}
                      onChange={(event) => batch(() => {
                        setDirection(event.currentTarget.value as RelationshipDirection | 'all');
                        setRelationsPage(1);
                      })}
                    >
                      <option value="all">All relationships</option>
                      <option value="imports">Imports</option>
                      <option value="importers">Imported by</option>
                    </select>
                  </header>
                  <Show when={results().total} fallback={<div class="p-4"><EmptyState>No components in this relationship view.</EmptyState></div>}>
                    <div class="overflow-x-auto">
                      <table aria-label="Component relationships" class="w-full min-w-[33rem] text-left text-xs">
                        <thead class="border-b border-slate-200 bg-slate-50 text-slate-600">
                          <tr>
                            <th scope="col" class="px-3 py-2 font-semibold">Component</th>
                            <th scope="col" class="px-3 py-2 font-semibold">Relationship</th>
                            <th scope="col" class="px-3 py-2 font-semibold">Type</th>
                            <th scope="col" class="px-3 py-2 font-semibold">Source file</th>
                          </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">
                          <For each={results().items}>
                            {(row) => (
                              <tr class="hover:bg-slate-50">
                                <th scope="row" class="px-3 py-2">
                                  <button
                                    type="button"
                                    class="break-all text-left font-mono font-semibold text-indigo-700 hover:underline"
                                    onClick={() => batch(() => selectComponent(row.node.id))}
                                  >{row.node.exportedName}</button>
                                </th>
                                <td class="whitespace-nowrap px-3 py-2 text-slate-700">{row.direction === 'imports' ? 'Imports' : 'Imported by'}</td>
                                <td class="whitespace-nowrap px-3 py-2"><NodeChip node={row.node} /></td>
                                <td class="break-all px-3 py-2 font-mono text-slate-600">{row.node.file}</td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      </table>
                    </div>
                    <Show when={results().pages > 1}>
                      <div class="border-t border-slate-200 px-3 py-2">
                        <ComponentPager view={results()} label="Relationship pages" onPage={setRelationsPage} />
                      </div>
                    </Show>
                  </Show>
                </div>
                <For each={evidenceRows(node())}>
                  {(row) => <ComponentEvidence label={row.label} values={row.values} total={'total' in row ? row.total : undefined} />}
                </For>
              </section>
            )}
          </Show>
        </div>
      </Show>
    </Panel>
  );
}
