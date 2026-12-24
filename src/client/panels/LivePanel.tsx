import { createMemo, createSignal, For, Show } from 'solid-js';
import type { LiveMcpSnapshot, ProjectSnapshot } from '../../types.js';
import { isLogError, parseLogLine } from '../../ui/liveLog.js';
import { compareLiveRoutes, type RouteComparison } from '../../ui/liveRoutes.js';
import { EmptyState, Panel } from '../components/ui';

function errorLabel(error: LiveMcpSnapshot['errors'][number]): string {
  const where = error.url ? `${error.url}: ` : '';
  const name = error.name && error.name !== 'Error' ? `${error.name}: ` : '';
  return `${where}${name}${error.message}`;
}

export function LivePanel(props: { live: LiveMcpSnapshot | null; logs: string[]; snapshot: ProjectSnapshot }) {
  return (
    <Show
      when={props.live}
      fallback={
        <Panel title="Live" description="Routes, errors, and logs from the Next.js dev server.">
          <EmptyState>No live dev server found. Start next dev, or restart nextdevtool with --target if the server uses a port outside 3000-3010. Routes, errors, and logs appear when /_next/mcp is reachable.</EmptyState>
        </Panel>
      }
    >
      {(live) => <LiveDevServer live={live()} logs={props.logs} snapshot={props.snapshot} />}
    </Show>
  );
}

const ROUTE_STATUS: Record<RouteComparison['status'], string> = {
  confirmed: 'Confirmed',
  'source-only': 'Source only',
  'live-only': 'Live only',
};

function LiveDevServer(props: { live: LiveMcpSnapshot; logs: string[]; snapshot: ProjectSnapshot }) {
  const logLines = createMemo(() => props.logs.map(parseLogLine));
  const logErrors = createMemo(() => logLines().filter(isLogError).length);
  const [routeFilter, setRouteFilter] = createSignal('all');
  const routes = createMemo(() => props.live.routesAvailable === false ? [] : compareLiveRoutes(props.snapshot, props.live.routes));
  const visibleRoutes = createMemo(() => routes().filter((route) => routeFilter() === 'all' || route.status === routeFilter()));

  return (
    <section aria-label="Live dev server" class="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
      <header class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 class="text-sm font-semibold text-slate-900">Live dev server</h2>
        <span class="max-w-md truncate text-xs text-slate-500" title={props.live.targetUrl}>
          {props.live.targetUrl}
        </span>
      </header>
      <div class="grid gap-3 lg:grid-cols-3">
        <div class="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
          <h3 class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Route comparison
          </h3>
          <Show
            when={props.live.routesAvailable !== false}
            fallback={<p class="mt-2 text-sm text-slate-500">The latest MCP poll could not retrieve routes.</p>}
          >
            <p class="mt-1 text-xs text-slate-600">
              {routes().filter((route) => route.status === 'confirmed').length} confirmed ·{' '}
              {routes().filter((route) => route.status === 'source-only').length} source only ·{' '}
              {routes().filter((route) => route.status === 'live-only').length} live only
            </p>
            <select
              class="mt-2 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
              aria-label="Filter route comparison"
              value={routeFilter()}
              onChange={(event) => setRouteFilter(event.currentTarget.value)}
            >
              <option value="all">All routes</option>
              <For each={Object.entries(ROUTE_STATUS)}>
                {([key, label]) => <option value={key}>{label}</option>}
              </For>
            </select>
            <Show when={visibleRoutes().length > 0} fallback={<p class="mt-2 text-xs text-slate-500">No routes in this view.</p>}>
              <ul class="mt-2 max-h-72 divide-y divide-slate-100 overflow-auto" aria-label="Compared routes">
                <For each={visibleRoutes()}>
                  {(route) => (
                    <li class="py-1.5 text-xs">
                      <div class="flex justify-between gap-2">
                        <code class="min-w-0 break-all text-slate-900">{route.path}</code>
                        <span class="shrink-0 text-slate-600">{ROUTE_STATUS[route.status]}</span>
                      </div>
                      <p class="text-[11px] text-slate-500">{route.router === 'app' ? 'App Router' : 'Pages Router'}</p>
                      <For each={route.files}>
                        {(file) => <code class="block break-all text-[11px] text-slate-500">{file}</code>}
                      </For>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </Show>
        </div>
        <div class="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
          <h3 class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Browser errors <span class="tabular-nums">{props.live.errors.length}</span>
          </h3>
          <Show
            when={props.live.errors.length > 0}
            fallback={<p class="mt-2 text-sm text-slate-500">No errors from an open browser page.</p>}
          >
            <ul class="mt-2 flex flex-col gap-2" aria-live="polite">
              <For each={props.live.errors}>
                {(error) => <li class="break-words text-sm text-red-700">{errorLabel(error)}</li>}
              </For>
            </ul>
          </Show>
          <Show when={logErrors() > 0}>
            <p class="mt-2 text-sm text-red-700">
              {logErrors()} {logErrors() === 1 ? 'error' : 'errors'} in the recent server log.
            </p>
          </Show>
          <Show when={props.live.notice}>
            <p class="mt-2 text-xs text-slate-500">{props.live.notice}</p>
          </Show>
        </div>
        <div class="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
          <h3 class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Live logs <span class="tabular-nums">{props.logs.length}</span>
          </h3>
          <Show when={props.live.logFilePath}>
            <p class="mt-1 truncate text-[11px] text-slate-400" title={props.live.logFilePath ?? ''}>
              {props.live.logFilePath}
            </p>
          </Show>
          <Show when={props.logs.length > 0} fallback={<p class="mt-2 text-sm text-slate-500">No log lines yet.</p>}>
            <ol class="mt-2 max-h-48 overflow-auto font-mono text-[11px] leading-5 text-slate-700">
              <For each={logLines()}>
                {(line) => (
                  <li class={`whitespace-pre-wrap break-words ${isLogError(line) ? 'text-red-700' : ''}`}>
                    {[line.time, line.source, line.level, line.message].filter(Boolean).join(' ')}
                  </li>
                )}
              </For>
            </ol>
          </Show>
        </div>
      </div>
      <Show when={(props.live.compilationIssues?.length ?? 0) > 0}>
        <div class="mt-3 min-w-0 rounded-lg border border-slate-200 bg-white p-3">
          <h3 class="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Compilation issues <span class="tabular-nums">{props.live.compilationIssues?.length ?? 0}</span>
          </h3>
          <ul class="mt-2 flex flex-col gap-2" aria-label="Compilation issues">
            <For each={props.live.compilationIssues ?? []}>
              {(issue) => (
                <li class="break-words text-sm text-slate-800">
                  <span class="font-medium text-red-700">{issue.severity}</span>
                  <span class="ml-2">{issue.title}</span>
                  <Show when={issue.filePath}>
                    <span class="mt-0.5 block font-mono text-xs text-slate-500">
                      {issue.filePath}
                      <Show when={typeof issue.line === 'number'}>{`:${issue.line}`}</Show>
                    </span>
                  </Show>
                  <Show when={issue.description}>
                    <p class="mt-0.5 text-xs text-slate-600">{issue.description}</p>
                  </Show>
                  <Show when={issue.detail}>
                    <p class="mt-0.5 text-xs text-slate-600">{issue.detail}</p>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </section>
  );
}
