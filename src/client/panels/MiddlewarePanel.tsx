import { createMemo, For, Show } from 'solid-js';
import type { MiddlewareSnapshot } from '../../types.js';
import { middlewareSequences, type MiddlewareRule } from '../../ui/middleware.js';
import { EmptyState, Panel } from '../components/ui';

function ruleText(rule: MiddlewareRule): string {
  if (!rule.matcher) return rule.path;
  if (rule.matcher === rule.path) return rule.path;
  return rule.matcher;
}

export function MiddlewarePanel(props: { snapshot: MiddlewareSnapshot }) {
  const sequences = createMemo(() => middlewareSequences(props.snapshot.items));

  return (
    <Panel
      title="Middleware"
      description="Matchers stay in source order. File, kind, and runtime sit beside each sequence. Next.js 16 reads proxy.ts at the project root or in src. A middleware file remains for the Edge runtime."
      count={props.snapshot.summary.total}
    >
      <Show when={sequences().length > 0} fallback={<EmptyState>No middleware or proxy files detected.</EmptyState>}>
        <ol class="divide-y divide-slate-200 border border-slate-200 bg-white text-xs" aria-label="Middleware matcher sequence">
          <For each={sequences()}>
            {(item) => (
              <li class="px-2 py-1.5">
                <div class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <span class="font-mono font-medium text-slate-900">{item.file}</span>
                  <span class="text-slate-700">{item.kind}</span>
                  <span class="font-mono text-slate-800">{item.runtime}</span>
                  <span class="text-slate-500">{item.note}</span>
                </div>
                <ol class="mt-1 list-decimal pl-5 font-mono text-slate-800">
                  <For each={item.rules}>
                    {(rule) => (
                      <li>
                        <span>{ruleText(rule)}</span>
                        <Show when={rule.matcher && rule.matcher !== rule.path}>
                          <span class="ml-2 font-sans text-slate-500">{rule.path}</span>
                        </Show>
                      </li>
                    )}
                  </For>
                </ol>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </Panel>
  );
}
