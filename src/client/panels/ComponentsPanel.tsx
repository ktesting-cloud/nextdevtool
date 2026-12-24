import { batch, createMemo, createSignal, For, Show } from 'solid-js';
import type { ComponentBoundary, ComponentInfo } from '../../types.js';
import { boundaryHint, boundaryLabel, boundaryTone, componentBoundary } from '../../ui/boundary.js';
import { normalizePath } from '../../ui/format.js';
import { COMPONENT_BOUNDARIES, componentPage, filterComponents, otherNames } from '../../ui/componentViews.js';
import { ComponentPager } from '../components/ComponentPager';
import { Chip, EmptyState, Group, Panel, fieldClass } from '../components/ui';

function groupComponents(components: ComponentInfo[]) {
  const groups = new Map<string, ComponentInfo[]>();
  for (const component of components) {
    const file = normalizePath(component.file);
    const directory = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : 'root';
    const list = groups.get(directory) ?? [];
    list.push({ ...component, file });
    groups.set(directory, list);
  }
  return Array.from(groups.entries())
    .map(([directory, items]) => ({
      id: directory,
      label: directory === 'root' ? 'components/' : `${directory}/`,
      components: items.sort((a, b) => a.exportedName.localeCompare(b.exportedName)),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function ComponentsPanel(props: { components: ComponentInfo[] }) {
  const [renderFilter, setRenderFilter] = createSignal<ComponentBoundary | 'all'>('all');
  const [query, setQuery] = createSignal('');
  const [page, setPage] = createSignal(1);
  const filtered = createMemo(() => filterComponents(props.components, renderFilter(), query()));
  const view = createMemo(() => componentPage(filtered(), page(), 40));
  const groups = createMemo(() => groupComponents(view().items));

  return (
    <Panel
      title="Components"
      count={filtered().length}
      controls={
        <>
          <select
            class={fieldClass}
            aria-label="Filter components by boundary"
            value={renderFilter()}
            onChange={(event) => batch(() => {
              setRenderFilter(event.currentTarget.value as ComponentBoundary | 'all');
              setPage(1);
            })}
          >
            <For each={COMPONENT_BOUNDARIES}>{(item) => <option value={item.id}>{item.label}</option>}</For>
          </select>
          <input
            type="search"
            class={fieldClass}
            aria-label="Search components"
            placeholder="Search by name or file"
            value={query()}
            onInput={(event) => batch(() => {
              setQuery(event.currentTarget.value);
              setPage(1);
            })}
          />
        </>
      }
    >
      <Show when={props.components.length > 0} fallback={<EmptyState>No components found in source.</EmptyState>}>
        <Show when={filtered().length > 0} fallback={<EmptyState>No components match this filter.</EmptyState>}>
          <div class="flex flex-col gap-3">
            <For each={groups()}>
              {(group) => (
                <Group label={group.label} count={group.components.length}>
                  <ul class="flex flex-col gap-2">
                    <For each={group.components}>
                      {(component) => (
                        <li class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2">
                          <span class="min-w-0">
                            <span class="font-medium text-slate-900">{component.exportedName}</span>
                            <Show when={otherNames(component)}>
                              {(others) => (
                                <span class="ml-2 text-xs text-slate-500" title={component.names?.join(', ')}>{others()}</span>
                              )}
                            </Show>
                          </span>
                          <span class="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <Chip tone={boundaryTone(componentBoundary(component))} title={boundaryHint(component)}>
                              {boundaryLabel(componentBoundary(component))}
                            </Chip>
                            <span class="break-all">{component.file}</span>
                          </span>
                        </li>
                      )}
                    </For>
                  </ul>
                </Group>
              )}
            </For>
          </div>
          <ComponentPager view={view()} label="Component pages" onPage={setPage} />
        </Show>
      </Show>
    </Panel>
  );
}
