import { createMemo, createSignal, For, Show } from 'solid-js';
import type { PackageKind, ProjectSnapshot } from '../../types.js';
import { editorSourceUrl } from '../../ui/apiExplorer.js';
import {
  buildPackageInventory,
  defaultPackageFilters,
  filterPackageInventory,
  PACKAGE_KIND_LABELS,
  type PackageFilters,
  type PackageInventoryRow,
} from '../../ui/packageInventory.js';
import { Chip, EmptyState, Panel, fieldClass, type ChipTone } from '../components/ui';

const PAGE_SIZE = 15;
const KIND_TONES: Record<PackageKind, ChipTone> = {
  dependency: 'blue',
  devDependency: 'amber',
  peer: 'violet',
};
const labelClass = 'flex min-w-0 flex-col gap-1.5 text-xs font-medium text-slate-700';
const buttonClass = 'rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40';

function PackageDetails(props: { row: PackageInventoryRow; projectRoot: string; panelRef: (element: HTMLElement) => void }) {
  return (
    <aside ref={props.panelRef} aria-label="Package details" class="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white xl:sticky xl:top-6">
      <header class="border-b border-slate-100 bg-slate-50 px-4 py-3">
        <h3 class="break-all font-mono text-sm font-semibold text-slate-900">{props.row.name}</h3>
        <Show when={props.row.workspace}>
          <span class="mt-1 block text-xs text-slate-600">Workspace package</span>
        </Show>
      </header>
      <div class="space-y-4 px-4 py-3">
        <Show when={props.row.declarations.length}>
          <section aria-label="Declared versions">
            <h4 class="mb-2 text-xs font-semibold text-slate-900">Declared versions</h4>
            <ul class="space-y-2">
              <For each={props.row.declarations}>
                {(entry) => (
                  <li class="text-xs">
                    <div class="flex flex-wrap items-center gap-2">
                      <Chip tone={KIND_TONES[entry.kind]}>{PACKAGE_KIND_LABELS[entry.kind]}</Chip>
                      <code class="break-all text-slate-700">{entry.version}</code>
                    </div>
                    <Show when={entry.note}><p class="mt-1 text-slate-500">{entry.note}</p></Show>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>
        <section aria-label="Source references">
          <h4 class="mb-2 text-xs font-semibold text-slate-900">Source files ({props.row.files.length})</h4>
          <Show
            when={props.row.files.length}
            fallback={<EmptyState>{props.row.imported ? 'This snapshot has no file-level references for this package.' : 'No imports found in scanned files.'}</EmptyState>}
          >
            <ul class="max-h-80 divide-y divide-slate-100 overflow-y-auto pr-1">
              <For each={props.row.files}>
                {(reference) => (
                  <li class="space-y-1 py-2 first:pt-0">
                    <a
                      class="block break-all font-mono text-xs font-medium text-indigo-700 hover:underline"
                      href={editorSourceUrl(props.projectRoot, reference.file)}
                      title="Open in VS Code"
                    >{reference.file}</a>
                    <For each={reference.specifiers}>
                      {(specifier) => <code class="block break-all text-[11px] text-slate-500">{specifier}</code>}
                    </For>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      </div>
    </aside>
  );
}

export function PackagesPanel(props: { snapshot: ProjectSnapshot }) {
  const inventory = createMemo(() => buildPackageInventory(props.snapshot));
  const [filters, setFilters] = createSignal(defaultPackageFilters());
  const [page, setPage] = createSignal(1);
  const [selectedName, setSelectedName] = createSignal<string>();
  let details: HTMLElement | undefined;

  const matches = createMemo(() => filterPackageInventory(inventory(), filters()));
  const pageCount = () => Math.max(1, Math.ceil(matches().length / PAGE_SIZE));
  const currentPage = () => Math.min(page(), pageCount());
  const firstIndex = () => (currentPage() - 1) * PAGE_SIZE;
  const visible = createMemo(() => matches().slice(firstIndex(), firstIndex() + PAGE_SIZE));
  const selected = createMemo(() => visible().find((pkg) => pkg.name === selectedName()) ?? visible()[0]);
  const hasFilters = () => Boolean(filters().query || filters().type !== 'all' || filters().usage !== 'all' || filters().sort !== 'name');

  function updateFilter<Key extends keyof PackageFilters>(key: Key, value: PackageFilters[Key]) {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(1);
    setSelectedName(undefined);
  }

  function resetFilters() {
    setFilters(defaultPackageFilters());
    setPage(1);
    setSelectedName(undefined);
  }

  function selectPackage(name: string) {
    setSelectedName(name);
    if (window.matchMedia('(max-width: 1279px)').matches) {
      requestAnimationFrame(() => details?.scrollIntoView({ block: 'nearest' }));
    }
  }

  return (
    <Panel title="Packages" count={inventory().length}>
      <div class="rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:p-4">
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
          <label class={labelClass}>
            Search packages
            <input
              type="search"
              class={fieldClass}
              placeholder="Name, version, or source file"
              value={filters().query}
              onInput={(event) => updateFilter('query', event.currentTarget.value)}
            />
          </label>
          <label class={labelClass}>
            Dependency type
            <select class={fieldClass} value={filters().type} onChange={(event) => updateFilter('type', event.currentTarget.value as PackageFilters['type'])}>
              <option value="all">All types</option>
              <option value="dependency">Runtime</option>
              <option value="devDependency">Dev</option>
              <option value="peer">Peer</option>
              <option value="workspace">Workspace</option>
            </select>
          </label>
          <label class={labelClass}>
            Source usage
            <select class={fieldClass} value={filters().usage} onChange={(event) => updateFilter('usage', event.currentTarget.value as PackageFilters['usage'])}>
              <option value="all">Any usage</option>
              <option value="imported">Imported</option>
              <option value="unreferenced">No imports found</option>
            </select>
          </label>
          <label class={labelClass}>
            Sort by
            <select class={fieldClass} value={filters().sort} onChange={(event) => updateFilter('sort', event.currentTarget.value as PackageFilters['sort'])}>
              <option value="name">Package name</option>
              <option value="references">Most source files</option>
            </select>
          </label>
        </div>
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p role="status" class="text-xs tabular-nums text-slate-600">{matches().length} of {inventory().length} packages</p>
          <Show when={hasFilters()}>
            <button class={buttonClass} type="button" onClick={resetFilters}>Reset filters</button>
          </Show>
        </div>
      </div>
      <Show
        when={visible().length}
        fallback={<EmptyState>{inventory().length ? 'No packages match these filters.' : 'No declared or imported workspace packages found.'}</EmptyState>}
      >
        <div class="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(17rem,0.42fr)]">
          <div class="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div class="overflow-x-auto">
              <table aria-label="Package inventory" class="w-full min-w-[32rem] text-left text-xs">
                <thead class="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <tr>
                    <th scope="col" class="px-3 py-2.5 font-semibold">Package</th>
                    <th scope="col" class="px-3 py-2.5 font-semibold">Type</th>
                    <th scope="col" class="px-3 py-2.5 font-semibold">Declared version</th>
                    <th scope="col" class="px-3 py-2.5 text-right font-semibold">Source files</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  <For each={visible()}>
                    {(pkg) => (
                      <tr class={selected()?.name === pkg.name ? 'bg-indigo-50/70' : 'hover:bg-slate-50'}>
                        <th scope="row" class="max-w-60 px-3 py-2.5">
                          <button
                            type="button"
                            aria-pressed={selected()?.name === pkg.name}
                            class="break-all text-left font-mono text-xs font-semibold text-indigo-700 outline-offset-4 hover:underline"
                            onClick={() => selectPackage(pkg.name)}
                          >{pkg.name}</button>
                        </th>
                        <td class="px-3 py-2.5">
                          <div class="flex flex-wrap gap-1">
                            <For each={pkg.declarations}>
                              {(entry) => <Chip tone={KIND_TONES[entry.kind]}>{PACKAGE_KIND_LABELS[entry.kind]}</Chip>}
                            </For>
                            <Show when={pkg.workspace}><Chip tone="neutral">Workspace</Chip></Show>
                          </div>
                        </td>
                        <td class="max-w-36 px-3 py-2.5 text-slate-700">
                          <Show when={pkg.declarations.length} fallback={<span aria-label="No declared version">—</span>}>
                            <For each={[...new Set(pkg.declarations.map((entry) => entry.version))]}>
                              {(version) => <code class="block break-all">{version}</code>}
                            </For>
                          </Show>
                        </td>
                        <td class="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-slate-700">
                          {pkg.imported && pkg.files.length === 0 ? '—' : pkg.files.length}
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-2 text-xs text-slate-600">
              <span class="tabular-nums">{firstIndex() + 1}–{firstIndex() + visible().length} of {matches().length}</span>
              <nav aria-label="Package pages" class="flex items-center gap-2">
                <button type="button" class={buttonClass} disabled={currentPage() <= 1} onClick={() => setPage(currentPage() - 1)}>Previous</button>
                <span class="tabular-nums">Page {currentPage()} of {pageCount()}</span>
                <button type="button" class={buttonClass} disabled={currentPage() >= pageCount()} onClick={() => setPage(currentPage() + 1)}>Next</button>
              </nav>
            </div>
          </div>
          <Show when={selected()}>
            {(pkg) => <PackageDetails row={pkg()} projectRoot={props.snapshot.projectRoot} panelRef={(element) => { details = element; }} />}
          </Show>
        </div>
      </Show>
    </Panel>
  );
}
