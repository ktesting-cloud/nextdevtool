import { createSignal, Match, Show, Switch } from 'solid-js';
import type { LiveMcpSnapshot, ProjectSnapshot } from '../types.js';
import { summarizeLayout } from '../ui/format.js';
import { type SectionId } from '../ui/sections.js';
import { Sidebar } from './components/Sidebar';
import { ApiPanel } from './panels/ApiPanel';
import { AssetsPanel } from './panels/AssetsPanel';
import { ComponentsPanel } from './panels/ComponentsPanel';
import { DataFetchingPanel } from './panels/DataFetchingPanel';
import { EnvPanel } from './panels/EnvPanel';
import { ComponentRelationshipsPanel } from './panels/ComponentRelationshipsPanel';
import { HooksPanel } from './panels/HooksPanel';
import { LayoutPanel } from './panels/LayoutPanel';
import { LivePanel } from './panels/LivePanel';
import { MiddlewarePanel } from './panels/MiddlewarePanel';
import { NetworkPanel } from './panels/NetworkPanel';
import { OverviewPanel } from './panels/OverviewPanel';
import { PackagesPanel } from './panels/PackagesPanel';
import { PagesPanel } from './panels/PagesPanel';
import { RoutesPanel } from './panels/RoutesPanel';
import { createProjectSnapshot } from './snapshot';

function sectionCount(snapshot: ProjectSnapshot, id: SectionId, live: LiveMcpSnapshot | null): number | undefined {
  switch (id) {
    case 'overview':
      return undefined;
    case 'routes':
      return snapshot.routes.length;
    case 'pages':
      return snapshot.routes.length;
    case 'layout':
      return summarizeLayout(snapshot.appLayoutTree).total;
    case 'components':
      return snapshot.components.length;
    case 'component-graph':
      return snapshot.componentGraph.nodes.length;
    case 'hooks':
      return snapshot.hooks.length;
    case 'data-fetching':
      return snapshot.dataFetching.calls.length + (snapshot.dataFetching.cacheFunctions?.length ?? 0);
    case 'network':
      return snapshot.network.calls.length;
    case 'api':
      return snapshot.apiEndpoints.length;
    case 'middleware':
      return snapshot.middleware.summary.total;
    case 'packages':
      return new Set([...snapshot.packages.map((pkg) => pkg.name), ...(snapshot.workspace?.sharedPackages ?? [])]).size;
    case 'assets':
      return snapshot.assets.summary.totalFiles + (snapshot.assets.appMetadata?.length ?? 0);
    case 'env':
      return snapshot.envVariables.length;
    case 'live':
      if (!live) return undefined;
      return live.routes.appRouter.length + live.routes.pagesRouter.length;
  }
}

export function App() {
  const { snapshot, loading, error, live, logs } = createProjectSnapshot();
  const [section, setSection] = createSignal<SectionId>('overview');

  return (
    <div class="min-h-screen bg-white font-sans text-slate-900 antialiased">
      <Show
        when={snapshot()}
        fallback={
          <div class="grid min-h-screen place-items-center p-8">
            <div class="text-center">
              <Show when={loading()}>
                <p class="text-sm text-slate-600">Loading snapshot…</p>
              </Show>
              <Show when={error()}>
                <p class="mt-2 text-sm text-red-700">{error()}</p>
              </Show>
            </div>
          </div>
        }
      >
        {(current) => (
          <div class="flex min-h-screen">
            <Sidebar
              projectName={current().projectName}
              projectRoot={current().projectRoot}
              nextVersion={current().nextVersion}
              live={live() !== null}
              section={section()}
              onSelect={setSection}
              count={(id) => sectionCount(current(), id, live())}
            />
            <div class="min-w-0 flex-1">
              <main class="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-6 sm:px-6" data-section={section()}>
                <Show when={error()}>
                  <p class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error()}</p>
                </Show>
                <Switch>
                  <Match when={section() === 'overview'}>
                    <OverviewPanel snapshot={current()} live={live()} onOpen={setSection} />
                  </Match>
                  <Match when={section() === 'routes'}>
                    <RoutesPanel routes={current().routes} layout={current().appLayoutTree} />
                  </Match>
                  <Match when={section() === 'pages'}>
                    <PagesPanel routes={current().routes} layout={current().appLayoutTree} />
                  </Match>
                  <Match when={section() === 'layout'}>
                    <LayoutPanel root={current().appLayoutTree} />
                  </Match>
                  <Match when={section() === 'components'}>
                    <ComponentsPanel components={current().components} />
                  </Match>
                  <Match when={section() === 'component-graph'}>
                    <ComponentRelationshipsPanel graph={current().componentGraph} />
                  </Match>
                  <Match when={section() === 'hooks'}>
                    <HooksPanel hooks={current().hooks} />
                  </Match>
                  <Match when={section() === 'data-fetching'}>
                    <DataFetchingPanel calls={current().dataFetching.calls} cacheFunctions={current().dataFetching.cacheFunctions} />
                  </Match>
                  <Match when={section() === 'network'}>
                    <NetworkPanel calls={current().network.calls} />
                  </Match>
                  <Match when={section() === 'api'}>
                    <ApiPanel endpoints={current().apiEndpoints} projectRoot={current().projectRoot} />
                  </Match>
                  <Match when={section() === 'middleware'}>
                    <MiddlewarePanel snapshot={current().middleware} />
                  </Match>
                  <Match when={section() === 'packages'}>
                    <PackagesPanel snapshot={current()} />
                  </Match>
                  <Match when={section() === 'assets'}>
                    <AssetsPanel assets={current().assets} />
                  </Match>
                  <Match when={section() === 'env'}>
                    <EnvPanel envVariables={current().envVariables} />
                  </Match>
                  <Match when={section() === 'live'}>
                    <LivePanel live={live()} logs={logs()} snapshot={current()} />
                  </Match>
                </Switch>
              </main>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
