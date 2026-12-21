import { Show } from 'solid-js';

export function ComponentPager(props: {
  view: { page: number; pages: number; start: number; total: number; items: readonly unknown[] };
  label: string;
  onPage: (page: number) => void;
}) {
  const buttonClass = 'rounded-md border border-slate-200 px-2 py-1 font-semibold hover:bg-slate-50 disabled:opacity-45';
  return (
    <Show when={props.view.pages > 1}>
      <nav aria-label={props.label} class="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span class="tabular-nums" aria-live="polite">{props.view.start + 1}–{props.view.start + props.view.items.length} of {props.view.total}</span>
        <div class="flex gap-1.5">
          <button type="button" class={buttonClass} disabled={props.view.page <= 1} onClick={() => props.onPage(props.view.page - 1)}>Previous</button>
          <button type="button" class={buttonClass} disabled={props.view.page >= props.view.pages} onClick={() => props.onPage(props.view.page + 1)}>Next</button>
        </div>
      </nav>
    </Show>
  );
}
