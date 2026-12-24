import { createMemo, createSignal, For, Show } from 'solid-js';
import type { AppLayoutNode, RouteInfo } from '../../types.js';
import {
  boundaryText,
  countRouteFiles,
  filterRouteTrees,
  findRouteFile,
  firstRouteFile,
  layoutsAbove,
  routeTrees,
  segmentConfigRows,
  type RouteBoundary,
  type RouteTreeFile,
  type RouteTreeNode,
} from '../../ui/routes.js';
import { EmptyState, Panel, SearchField } from './ui';

const PATH_TYPES = new Set<RouteTreeNode['type']>(['segment', 'intercept']);

function BoundaryLabel(props: { boundary: RouteBoundary | null }) {
  return (
    <Show when={props.boundary}>
      {(boundary) => <span class="shrink-0 text-slate-800">{boundaryText(boundary())}</span>}
    </Show>
  );
}

function FileRow(props: {
  file: RouteTreeFile;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={props.selected}
      class={`flex w-full flex-wrap items-baseline gap-x-2 gap-y-0.5 px-2 py-1 text-left text-xs ${props.selected ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
      onClick={() => props.onSelect(props.file.id)}
    >
      <span class="break-all font-mono text-slate-900">{props.file.file}</span>
      <span class="shrink-0 text-slate-600">{props.file.kind}</span>
      <BoundaryLabel boundary={props.file.boundary} />
    </button>
  );
}

/** Trees above this many files start with only the first level open. */
const OPEN_TREE_LIMIT = 40;

function TreeNode(props: { node: RouteTreeNode; depth: number; startOpen: boolean; selectedId: string | null; onSelect: (id: string) => void }) {
  const nested = () => props.node.files.length > 0 || props.node.children.length > 0 || props.node.slots.length > 0;
  const [open, setOpen] = createSignal(props.startOpen || props.depth === 0);

  return (
    <div role="treeitem" aria-expanded={nested() ? open() : undefined} aria-label={props.node.label}>
      <div class="flex items-baseline gap-2 px-2 py-1 text-xs">
        <button
          type="button"
          class="inline-flex h-4 w-4 shrink-0 items-center justify-center border border-slate-200 text-[11px] text-slate-500 disabled:border-transparent disabled:text-slate-300"
          disabled={!nested()}
          aria-label={nested() ? `${open() ? 'Collapse' : 'Expand'} ${props.node.label}` : undefined}
          onClick={() => nested() && setOpen((value) => !value)}
        >
          {nested() ? (open() ? '−' : '+') : '·'}
        </button>
        <span class="font-mono font-medium text-slate-900">{props.node.label}</span>
        <span class="text-slate-500">{props.node.type}</span>
        <Show when={PATH_TYPES.has(props.node.type)}>
          <span class="break-all font-mono text-slate-500">{props.node.routePath}</span>
        </Show>
      </div>
      <Show when={open()}>
        <div class="ml-3 border-l border-slate-200" role="group">
          <For each={props.node.files}>
            {(file) => <FileRow file={file} selected={props.selectedId === file.id} onSelect={props.onSelect} />}
          </For>
          <For each={props.node.children}>
            {(child) => <TreeNode node={child} depth={props.depth + 1} startOpen={props.startOpen} selectedId={props.selectedId} onSelect={props.onSelect} />}
          </For>
          <For each={props.node.slots}>
            {(slot) => <TreeNode node={slot} depth={props.depth + 1} startOpen={props.startOpen} selectedId={props.selectedId} onSelect={props.onSelect} />}
          </For>
        </div>
      </Show>
    </div>
  );
}

function ConfigLines(props: { file: RouteTreeFile }) {
  const rows = () => segmentConfigRows(props.file.segmentConfig);
  return (
    <Show when={rows().length > 0}>
      <ul class="mt-1 flex flex-col gap-0.5">
        <For each={rows()}>
          {(row) => (
            <li>
              <span class="text-slate-500">{row.label}</span>
              <span class="ml-2 font-mono text-slate-800">{row.value}</span>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

function Selection(props: { roots: RouteTreeNode[]; fileId: string | null; segmentConfig: boolean }) {
  const selected = createMemo(() => findRouteFile(props.roots, props.fileId));
  const layouts = createMemo(() => {
    const current = selected();
    if (!current) return [];
    return layoutsAbove(current.root, current.file.id);
  });

  return (
    <div class="border border-slate-200 bg-white p-3 text-xs" aria-live="polite">
      <Show
        when={selected()}
        fallback={<p class="text-slate-500">Select a route.</p>}
      >
        {(current) => (
          <>
            <p class="break-all font-mono text-slate-900">{current().file.file}</p>
            <p class="mt-1 flex flex-wrap items-baseline gap-x-2 text-slate-700">
              <span>{current().file.kind}</span>
              <BoundaryLabel boundary={current().file.boundary} />
              <span class="font-mono text-slate-500">{current().node.routePath}</span>
            </p>
            <Show when={current().file.rendering}>
              {(rendering) => (
                <>
                  <h3 class="mt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Rendering</h3>
                  <p class="mt-1 text-slate-800">{rendering().mode}</p>
                  <Show when={rendering().reason}>
                    <p class="mt-1 text-slate-500">{rendering().reason}</p>
                  </Show>
                </>
              )}
            </Show>
            <Show when={props.segmentConfig && segmentConfigRows(current().file.segmentConfig).length > 0}>
              <h3 class="mt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Segment config</h3>
              <ConfigLines file={current().file} />
            </Show>
            <h3 class="mt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Layouts above</h3>
            <Show
              when={layouts().length > 0}
              fallback={<p class="mt-1 text-slate-500">No layouts above this route.</p>}
            >
              <ol class="mt-1 flex flex-col gap-1">
                <For each={layouts()}>
                  {(layout) => (
                    <li class="break-all">
                      <span class="text-slate-800">{layout.kind}</span>
                      <span class="ml-2 font-mono text-slate-700">{layout.file}</span>
                      <Show when={layout.boundary}>
                        {(boundary) => <span class="ml-2 text-slate-500">{boundaryText(boundary())}</span>}
                      </Show>
                      <Show when={props.segmentConfig}>
                        <ConfigLines file={layout} />
                      </Show>
                    </li>
                  )}
                </For>
              </ol>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

export function RouteTree(props: {
  title: string;
  description: string;
  routes: RouteInfo[];
  layout: AppLayoutNode | undefined;
  segmentConfig?: boolean;
  /** Shown in the header. Defaults to every file in the tree. */
  count?: number;
}) {
  const all = createMemo(() => routeTrees(props.layout, props.routes));
  const [query, setQuery] = createSignal('');
  const trees = createMemo(() => filterRouteTrees(all(), query()));
  const startOpen = () => Boolean(query().trim()) || countRouteFiles(all()) <= OPEN_TREE_LIMIT;
  const [picked, setPicked] = createSignal<string | null>(null);
  const selectedId = createMemo(() => {
    const current = trees();
    const pickedId = picked();
    if (pickedId && findRouteFile(current, pickedId)) return pickedId;
    return firstRouteFile(current)?.id ?? null;
  });

  return (
    <Panel
      title={props.title}
      description={props.description}
      count={query().trim() ? countRouteFiles(trees()) : props.count ?? countRouteFiles(all())}
      controls={<SearchField label={`Search ${props.title.toLowerCase()}`} placeholder="Path or file" value={query()} onSearch={setQuery} />}
    >
      <Show when={trees().length > 0} fallback={<EmptyState>{all().length > 0 ? 'No routes match this search.' : 'No routes detected yet.'}</EmptyState>}>
        <div class="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div class="max-h-[36rem] overflow-auto border border-slate-200 bg-white" role="tree" aria-label={props.title}>
            <For each={trees()}>
              {(node) => <TreeNode node={node} depth={0} startOpen={startOpen()} selectedId={selectedId()} onSelect={setPicked} />}
            </For>
          </div>
          <Selection roots={trees()} fileId={selectedId()} segmentConfig={props.segmentConfig === true} />
        </div>
      </Show>
    </Panel>
  );
}
