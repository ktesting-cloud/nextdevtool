import { createSignal, For, Show } from 'solid-js';
import type { AppLayoutNode } from '../../types.js';
import { normalizePath, summarizeLayout } from '../../ui/format.js';
import { Chip, EmptyState, Panel } from '../components/ui';

const TYPE_LABEL: Record<AppLayoutNode['type'], string> = {
  root: 'Root',
  segment: 'Segment',
  slot: 'Slot',
  group: 'Group',
  intercept: 'Intercept',
};

function LayoutNode(props: { node: AppLayoutNode; depth: number }) {
  const hasChildren = () => props.node.children.length > 0 || props.node.slots.length > 0;
  const [expanded, setExpanded] = createSignal(props.depth < 2);

  return (
    <li class="rounded-xl border border-slate-200 bg-white p-3">
      <div class="flex items-start gap-2">
        <button
          type="button"
          class="mt-0.5 inline-flex h-5 w-5 items-center justify-center rounded border border-slate-200 text-xs text-slate-500 disabled:opacity-40"
          disabled={!hasChildren()}
          aria-expanded={hasChildren() ? expanded() : undefined}
          aria-label={hasChildren() ? `${expanded() ? 'Collapse' : 'Expand'} ${props.node.label}` : undefined}
          onClick={() => hasChildren() && setExpanded((value) => !value)}
        >
          {hasChildren() ? (expanded() ? '−' : '+') : '·'}
        </button>
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <Chip tone={props.node.type === 'slot' ? 'violet' : props.node.type === 'intercept' ? 'amber' : 'neutral'}>
              {TYPE_LABEL[props.node.type]}
            </Chip>
            <strong class="text-sm text-slate-900">{props.node.label}</strong>
            <Show when={props.node.routePath}>
              <span class="text-xs text-slate-500">{props.node.routePath}</span>
            </Show>
          </div>
          <Show when={props.node.files.length > 0}>
            <ul class="mt-2 flex flex-col gap-1">
              <For each={props.node.files}>
                {(file) => (
                  <li class="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <code class="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">{file.kind}</code>
                    <span class="break-all">{normalizePath(file.file)}</span>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      </div>
      <Show when={hasChildren() && expanded()}>
        <ul class="mt-3 flex flex-col gap-2 pl-4">
          <For each={props.node.children}>
            {(child) => <LayoutNode node={child} depth={props.depth + 1} />}
          </For>
          <Show when={props.node.slots.length > 0}>
            <li class="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3">
              <h4 class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Slots</h4>
              <ul class="mt-2 flex flex-col gap-2">
                <For each={props.node.slots}>
                  {(slot) => <LayoutNode node={slot} depth={props.depth + 1} />}
                </For>
              </ul>
            </li>
          </Show>
        </ul>
      </Show>
    </li>
  );
}

export function LayoutPanel(props: { root: AppLayoutNode | undefined }) {
  const summary = () => summarizeLayout(props.root);

  return (
    <Panel
      title="Layouts"
      description="Explore segments, layouts, parallel routes, and slots from app/."
      count={props.root ? summary().total : undefined}
    >
      <Show when={props.root} fallback={<EmptyState>No app/ directory detected.</EmptyState>}>
        {(root) => (
          <>
            <dl class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Layout node summary">
              <div class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Segments</dt>
                <dd class="text-xl font-semibold tabular-nums">{summary().segments}</dd>
              </div>
              <div class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Slots</dt>
                <dd class="text-xl font-semibold tabular-nums">{summary().slots}</dd>
              </div>
              <div class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Groups</dt>
                <dd class="text-xl font-semibold tabular-nums">{summary().groups}</dd>
              </div>
              <div class="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Intercepts</dt>
                <dd class="text-xl font-semibold tabular-nums">{summary().intercepts}</dd>
              </div>
            </dl>
            <ul class="max-h-[32rem] overflow-auto">
              <LayoutNode node={root()} depth={0} />
            </ul>
          </>
        )}
      </Show>
    </Panel>
  );
}
