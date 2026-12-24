import type { JSX } from 'solid-js';
import { For, Show } from 'solid-js';

export const fieldClass =
  'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-900';

const TONES = {
  neutral: 'border-slate-200 bg-slate-50 text-slate-600',
  blue: 'border-blue-200 bg-blue-50 text-blue-700',
  green: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  amber: 'border-orange-200 bg-orange-50 text-orange-800',
  violet: 'border-violet-200 bg-violet-50 text-violet-700',
  red: 'border-red-200 bg-red-50 text-red-700',
} as const;

export type ChipTone = keyof typeof TONES;

export function Panel(props: {
  title: string;
  description?: string | undefined;
  count?: number | undefined;
  controls?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <section class="flex flex-col gap-5">
      <header class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 class="text-lg font-semibold tracking-tight text-slate-900">{props.title}</h2>
          <Show when={props.description}>
            <p class="mt-1 max-w-3xl text-sm text-slate-500">{props.description}</p>
          </Show>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          {props.controls}
          <Show when={props.count !== undefined}>
            <span class="inline-flex min-w-8 items-center justify-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-slate-700">
              {props.count}
            </span>
          </Show>
        </div>
      </header>
      {props.children}
    </section>
  );
}

export function EmptyState(props: { children: JSX.Element }) {
  return <p class="text-sm text-slate-500">{props.children}</p>;
}

export function SearchField(props: { label: string; placeholder: string; value: string; onSearch: (value: string) => void }) {
  return (
    <input
      type="search"
      class={fieldClass}
      aria-label={props.label}
      placeholder={props.placeholder}
      value={props.value}
      onInput={(event) => props.onSearch(event.currentTarget.value)}
    />
  );
}

export function Chip(props: { tone?: ChipTone | undefined; title?: string | undefined; children: JSX.Element }) {
  return (
    <span
      class={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold tracking-wide ${TONES[props.tone ?? 'neutral']}`}
      title={props.title}
    >
      {props.children}
    </span>
  );
}

export function StatGrid(props: { label: string; items: { label: string; value: string; meta?: string | undefined }[] }) {
  return (
    <dl class="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label={props.label}>
      <For each={props.items}>
        {(item) => (
          <div class="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <dt class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{item.label}</dt>
            <dd class="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{item.value}</dd>
            <Show when={item.meta}>
              <p class="mt-1 text-xs text-slate-500">{item.meta}</p>
            </Show>
          </div>
        )}
      </For>
    </dl>
  );
}

export function Group(props: { label: string; count: number; children: JSX.Element }) {
  return (
    <details open class="rounded-xl border border-slate-200 bg-white">
      <summary class="flex cursor-pointer items-center gap-2 px-4 py-3 text-sm font-semibold text-slate-900">
        <span>{props.label}</span>
        <span class="ml-auto rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium tabular-nums text-slate-500">
          {props.count}
        </span>
      </summary>
      <div class="border-t border-slate-100 px-4 py-3">{props.children}</div>
    </details>
  );
}
