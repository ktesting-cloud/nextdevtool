import type {
  AssetCategory,
  DataFetcherScope,
  FetchCallKind,
  LiveMcpSnapshot,
  MiddlewareUsage,
  NetworkLibrary,
  NetworkProtocol,
  PageRouteClassification,
  ProjectSnapshot,
  RouteKind,
} from '../types.js';
import type { SectionId } from './sections.js';
import { countLogErrors } from './liveLog.js';
import { formatBytes, summarizeLayout } from './format.js';
import { DASHBOARD_SECTIONS, sectionCount } from './sections.js';

export interface OverviewKvRow {
  label: string;
  value: string;
}

export interface OverviewCountRow {
  label: string;
  count: string;
  detail: string;
  section: SectionId | null;
}

export interface OverviewModel {
  project: OverviewKvRow[];
  inventory: OverviewCountRow[];
  routes: OverviewKvRow[];
  components: OverviewKvRow[];
  packages: OverviewKvRow[];
  env: OverviewKvRow[];
  middleware: OverviewKvRow[];
  network: OverviewKvRow[];
  assets: OverviewKvRow[];
  pages: OverviewKvRow[];
  api: OverviewKvRow[];
  dataFetching: OverviewKvRow[];
  config: OverviewKvRow[];
  live: OverviewKvRow[] | null;
}

const ROUTE_KINDS: readonly RouteKind[] = ['page', 'api', 'layout', 'route', 'error', 'loading', 'default', 'template', 'not-found', 'forbidden', 'unauthorized', 'global-error', 'global-not-found'];

const KIND_LABEL: Record<RouteKind, string> = {
  page: 'Page',
  api: 'API',
  layout: 'Layout',
  route: 'Route',
  error: 'Error',
  loading: 'Loading',
  default: 'Default',
  template: 'Template',
  'not-found': 'Not found',
  forbidden: 'Forbidden',
  unauthorized: 'Unauthorized',
  'global-error': 'Global error',
  'global-not-found': 'Global not found',
};

const RENDER_MODES = ['static', 'isr', 'ssr', 'dynamic', 'unknown'] as const;

const MODE_LABEL: Record<(typeof RENDER_MODES)[number], string> = {
  static: 'Static',
  isr: 'ISR',
  ssr: 'SSR',
  dynamic: 'Dynamic',
  unknown: 'Unknown render',
};

const PAGE_CLASSES: readonly PageRouteClassification[] = ['static', 'dynamic', 'isr', 'client-routed', 'server-route'];

const PAGE_CLASS_LABEL: Record<PageRouteClassification, string> = {
  static: 'Static',
  dynamic: 'Dynamic',
  isr: 'ISR',
  'client-routed': 'Client routed',
  'server-route': 'Server route',
};

const ASSET_LABEL: Record<AssetCategory, string> = {
  image: 'Images',
  font: 'Fonts',
  script: 'Scripts',
  style: 'Styles',
  data: 'Data',
  media: 'Media',
  icon: 'Icons',
  other: 'Other',
};

const PROTOCOLS: readonly NetworkProtocol[] = ['rest', 'websocket', 'sse'];

const PROTOCOL_LABEL: Record<NetworkProtocol, string> = {
  rest: 'REST',
  websocket: 'WebSocket',
  sse: 'SSE',
};

const LIBRARIES: readonly NetworkLibrary[] = ['fetch', 'axios', 'ky', 'websocket', 'eventsource', 'xhr', 'beacon'];

const LIBRARY_LABEL: Record<NetworkLibrary, string> = {
  fetch: 'fetch',
  axios: 'axios',
  ky: 'ky',
  websocket: 'WebSocket',
  eventsource: 'EventSource',
  xhr: 'XMLHttpRequest',
  beacon: 'sendBeacon',
};

const FETCH_KINDS: readonly FetchCallKind[] = ['fetch', 'swr', 'react-query', 'use-effect', 'unknown'];

const FETCH_KIND_LABEL: Record<FetchCallKind, string> = {
  fetch: 'fetch',
  swr: 'SWR',
  'react-query': 'React Query',
  'use-effect': 'useEffect',
  unknown: 'Unknown fetch',
};

const USAGES: readonly MiddlewareUsage[] = ['rewrite', 'redirect', 'next', 'json', 'setHeader', 'setCookie', 'draftMode'];

const USAGE_LABEL: Record<MiddlewareUsage, string> = {
  rewrite: 'Rewrites',
  redirect: 'Redirects',
  next: 'Next',
  json: 'JSON',
  setHeader: 'Set header',
  setCookie: 'Set cookie',
  draftMode: 'Draft mode',
};

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'] as const;

function kv(label: string, value: string | number): OverviewKvRow {
  return { label, value: String(value) };
}

function addCount(rows: OverviewKvRow[], label: string, count: number): void {
  if (count > 0) rows.push(kv(label, count));
}

function sectionLabel(id: SectionId): string {
  const section = DASHBOARD_SECTIONS.find((entry) => entry.id === id);
  return section ? section.label : id;
}

function count(snapshot: ProjectSnapshot, section: SectionId, live: LiveMcpSnapshot | null = null): number {
  return sectionCount(snapshot, section, live) ?? 0;
}

function sectionRow(section: SectionId, count: number, detail: string): OverviewCountRow {
  return { section, label: sectionLabel(section), count: String(count), detail };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function joinCounts(parts: { count: number; label: string }[], includeZeros: boolean): string {
  return parts
    .filter((part) => includeZeros || part.count > 0)
    .map((part) => `${part.count} ${part.label}`)
    .join(' · ');
}

function configRows(config: ProjectSnapshot['nextConfig']): OverviewKvRow[] {
  const rows: OverviewKvRow[] = [
    kv('Config file', config?.hasConfigFile ? (config.configFileName ?? 'Detected') : 'Not found'),
  ];
  if (!config) return rows;
  if (config.evaluation === 'source-only') rows.push(kv('Config analysis', 'Source only'));
  if (config.evaluation === 'unavailable') rows.push(kv('Config analysis', 'Evaluation failed'));
  if (config.basePath) rows.push(kv('basePath', config.basePath));
  if (typeof config.reactStrictMode !== 'undefined') {
    rows.push(kv('React strict mode', config.reactStrictMode ? 'Enabled' : 'Disabled'));
  }
  if (typeof config.trailingSlash !== 'undefined') {
    rows.push(kv('trailingSlash', config.trailingSlash ? 'Enabled' : 'Disabled'));
  }
  if (config.output) rows.push(kv('Output', config.output));
  if (config.distDir) rows.push(kv('distDir', config.distDir));
  if (typeof config.redirectsCount !== 'undefined') rows.push(kv('Redirect rules', config.redirectsCount));
  if (typeof config.rewritesConfigured !== 'undefined') {
    rows.push(kv('Rewrites', config.rewritesConfigured ? 'Configured' : 'None'));
  }
  if (typeof config.headersConfigured !== 'undefined') {
    rows.push(kv('Custom headers', config.headersConfigured ? 'Configured' : 'None'));
  }
  if (typeof config.imagesDomainsCount !== 'undefined') rows.push(kv('Image domains', config.imagesDomainsCount));
  if (typeof config.typescriptIgnoreBuildErrors !== 'undefined') {
    rows.push(kv('TS ignore build errors', config.typescriptIgnoreBuildErrors ? 'Yes' : 'No'));
  }
  if (config.i18n && (config.i18n.locales.length > 0 || config.i18n.defaultLocale)) {
    const locales = config.i18n.locales.join(', ');
    const suffix = config.i18n.defaultLocale ? ` (default ${config.i18n.defaultLocale})` : '';
    rows.push(kv('Locales', `${locales}${suffix}`.trim()));
    if (typeof config.i18n.domainsCount !== 'undefined') rows.push(kv('Locale domains', config.i18n.domainsCount));
  }
  if (typeof config.cacheComponents === 'boolean') rows.push(kv('cacheComponents', String(config.cacheComponents)));
  if (typeof config.partialPrefetching === 'boolean') rows.push(kv('partialPrefetching', String(config.partialPrefetching)));
  if (config.experimentalFeatures.length > 0) {
    rows.push(kv('Experimental', config.experimentalFeatures.join(', ')));
  }
  return rows;
}

function liveRows(live: LiveMcpSnapshot | null, logErrors: number): OverviewKvRow[] | null {
  if (!live) return null;
  const rows = [
    kv('Target', live.targetUrl),
    kv('Updated', live.updatedAt),
    kv('App routes', live.routes.appRouter.length),
    kv('Pages routes', live.routes.pagesRouter.length),
    kv('Browser errors', live.errors.length),
    kv('Errors in recent server log', logErrors),
    kv('Compilation issues', live.compilationIssues?.length ?? 'Not reported'),
  ];
  if (live.notice) rows.push(kv('Notice', live.notice));
  if (live.logFilePath) rows.push(kv('Log file', live.logFilePath));
  return rows;
}

export function buildOverview(snapshot: ProjectSnapshot, live: LiveMcpSnapshot | null, logs: readonly string[] = []): OverviewModel {
  const logErrors = countLogErrors(logs);
  let appRoutes = 0;
  let pagesRoutes = 0;
  let clientRoutes = 0;
  let serverRoutes = 0;
  const kindCounts = new Map<RouteKind, number>();
  const modeCounts = new Map<string, number>();
  for (const route of snapshot.routes) {
    if (route.segmentType === 'app') appRoutes += 1;
    else pagesRoutes += 1;
    kindCounts.set(route.kind, (kindCounts.get(route.kind) ?? 0) + 1);
    const mode = route.dataFetching?.renderMode ?? 'unknown';
    modeCounts.set(mode, (modeCounts.get(mode) ?? 0) + 1);
    if (route.renderKind === 'client') clientRoutes += 1;
    if (route.renderKind === 'server') serverRoutes += 1;
  }

  const routes: OverviewKvRow[] = [];
  if (snapshot.routes.length > 0) {
    routes.push(kv('App router', appRoutes), kv('Pages router', pagesRoutes));
    for (const kind of ROUTE_KINDS) addCount(routes, KIND_LABEL[kind], kindCounts.get(kind) ?? 0);
    for (const mode of RENDER_MODES) addCount(routes, MODE_LABEL[mode], modeCounts.get(mode) ?? 0);
    addCount(routes, 'Client routes', clientRoutes);
    addCount(routes, 'Server routes', serverRoutes);
  }

  let useClient = 0;
  let useServer = 0;
  let useCache = 0;
  for (const hit of snapshot.directives) {
    if (hit.useClient) useClient += 1;
    if (hit.useServer) useServer += 1;
    if (hit.useCache) useCache += 1;
  }

  let links = 0;
  for (const node of snapshot.componentGraph.nodes) links += node.dependencies.length;
  const graphNodes = snapshot.componentGraph.nodes.length;
  const { client, server } = snapshot.componentRuntimeSummary;

  const components: OverviewKvRow[] = [];
  if (snapshot.components.length > 0) components.push(kv('Components', snapshot.components.length));
  if (client > 0 || server > 0) components.push(kv('Client', client), kv('Server', server));
  addCount(components, 'Hooks', snapshot.hooks.length);
  addCount(components, 'Graph nodes', graphNodes);
  addCount(components, 'Links', links);
  addCount(components, "Files with 'use client', routes included", useClient);
  addCount(components, "Files with 'use server'", useServer);
  addCount(components, "Files with 'use cache'", useCache);

  const { dependencies, devDependencies } = snapshot.packageSummary;
  const peerDependencies = snapshot.packageSummary.peerDependencies ?? 0;
  const sharedOnly = count(snapshot, 'packages') - new Set(snapshot.packages.map((pkg) => pkg.name)).size;
  const packages: OverviewKvRow[] =
    snapshot.packages.length === 0 && dependencies === 0 && devDependencies === 0 && peerDependencies === 0
      ? []
      : [
          kv('In package.json', snapshot.packages.length),
          ...(sharedOnly > 0 ? [kv('Shared workspace packages not listed there', sharedOnly)] : []),
          kv('Runtime', dependencies),
          kv('Dev', devDependencies),
          ...(peerDependencies > 0 ? [kv('Peer', peerDependencies)] : []),
        ];

  let exposedEnv = 0;
  for (const variable of snapshot.envVariables) {
    if (variable.side === 'client') exposedEnv += 1;
  }
  const serverEnv = Math.max(snapshot.envVariables.length - exposedEnv, 0);
  const env: OverviewKvRow[] = [];
  if (snapshot.envVariables.length > 0) {
    env.push(kv('Total', snapshot.envVariables.length), kv('Exposed', exposedEnv), kv('Server', serverEnv));
  }

  const middlewareSummary = snapshot.middleware.summary;
  let middlewareFiles = 0;
  let proxyFiles = 0;
  const usageCounts = new Map<MiddlewareUsage, number>();
  const matchers: string[] = [];
  const seenMatchers = new Set<string>();
  const runtimes = new Set<string>();
  let allowDynamic = 0;
  for (const item of snapshot.middleware.items) {
    if (item.kind === 'proxy') proxyFiles += 1;
    else middlewareFiles += 1;
    for (const usage of item.uses) usageCounts.set(usage, (usageCounts.get(usage) ?? 0) + 1);
    for (const matcher of item.config?.matchers ?? []) {
      if (seenMatchers.has(matcher)) continue;
      seenMatchers.add(matcher);
      matchers.push(matcher);
    }
    if (item.config?.runtime) runtimes.add(item.config.runtime);
    allowDynamic += item.config?.unstableAllowDynamic?.length ?? 0;
  }
  const middleware: OverviewKvRow[] = [];
  if (middlewareSummary.total > 0 || snapshot.middleware.items.length > 0) {
    middleware.push(
      kv('Total', middlewareSummary.total),
      kv('Global', middlewareSummary.global),
      kv('Route-scoped', middlewareSummary.routeScoped),
      kv('Files with matchers', middlewareSummary.withMatchers),
    );
    if (snapshot.middleware.items.length > 0) {
      middleware.push(kv('Middleware files', middlewareFiles), kv('Proxy files', proxyFiles));
    }
    for (const usage of USAGES) addCount(middleware, USAGE_LABEL[usage], usageCounts.get(usage) ?? 0);
    if (matchers.length > 0) middleware.push(kv('Matchers', matchers.join(', ')));
    if (runtimes.size > 0) middleware.push(kv('Runtime', [...runtimes].sort((a, b) => a.localeCompare(b)).join(', ')));
    addCount(middleware, 'Allow dynamic', allowDynamic);
  }

  const protocolCounts = new Map<NetworkProtocol, number>();
  const libraryCounts = new Map<NetworkLibrary, number>();
  let withUrl = 0;
  let withoutUrl = 0;
  let withMethod = 0;
  let withoutMethod = 0;
  for (const call of snapshot.network.calls) {
    protocolCounts.set(call.protocol, (protocolCounts.get(call.protocol) ?? 0) + 1);
    libraryCounts.set(call.library, (libraryCounts.get(call.library) ?? 0) + 1);
    if (call.url !== null) withUrl += 1;
    else withoutUrl += 1;
    if (call.method !== null) withMethod += 1;
    else withoutMethod += 1;
  }
  const network: OverviewKvRow[] = [
    kv('Calls', snapshot.network.calls.length),
    kv('Runtime', snapshot.network.runtime === 'unavailable' ? 'Unavailable' : snapshot.network.runtime),
  ];
  if (snapshot.network.calls.length > 0) {
    for (const protocol of PROTOCOLS) addCount(network, PROTOCOL_LABEL[protocol], protocolCounts.get(protocol) ?? 0);
    for (const library of LIBRARIES) addCount(network, LIBRARY_LABEL[library], libraryCounts.get(library) ?? 0);
    network.push(kv('With URL', withUrl), kv('Without URL', withoutUrl), kv('With method', withMethod), kv('Without method', withoutMethod));
  }

  const classCounts = new Map<PageRouteClassification, number>();
  let ssr = 0;
  let staticGenerated = 0;
  let incremental = 0;
  let pageClient = 0;
  let cacheable = 0;
  let notCacheable = 0;
  let cacheUnknown = 0;
  let streaming = 0;
  let streamingUnknown = 0;
  let deferred = 0;
  let deferredUnknown = 0;
  const dynamicFlags = new Map<string, number>();
  for (const page of snapshot.pages) {
    const classification = page.overview.classification;
    classCounts.set(classification, (classCounts.get(classification) ?? 0) + 1);
    if (page.rendering.isServerSideRendered) ssr += 1;
    if (page.rendering.isStaticGenerated) staticGenerated += 1;
    if (page.rendering.isIncrementalStaticRegeneration) incremental += 1;
    if (page.rendering.usesClientComponents) pageClient += 1;
    if (page.cache.isCacheable === true) cacheable += 1;
    else if (page.cache.isCacheable === false) notCacheable += 1;
    else cacheUnknown += 1;
    if (page.rendering.usesStreaming === true) streaming += 1;
    else if (page.rendering.usesStreaming === 'unknown') streamingUnknown += 1;
    if (page.rendering.usesDeferred === true) deferred += 1;
    else if (page.rendering.usesDeferred === 'unknown') deferredUnknown += 1;
    if (page.rendering.dynamicFlag) {
      dynamicFlags.set(page.rendering.dynamicFlag, (dynamicFlags.get(page.rendering.dynamicFlag) ?? 0) + 1);
    }
  }
  const pages: OverviewKvRow[] = [];
  if (snapshot.pages.length > 0) {
    pages.push(kv('Pages', snapshot.pages.length));
    for (const classification of PAGE_CLASSES) addCount(pages, PAGE_CLASS_LABEL[classification], classCounts.get(classification) ?? 0);
    addCount(pages, 'SSR', ssr);
    addCount(pages, 'Static generated', staticGenerated);
    addCount(pages, 'ISR pages', incremental);
    addCount(pages, 'Uses client components', pageClient);
    addCount(pages, 'Cacheable', cacheable);
    addCount(pages, 'Not cacheable', notCacheable);
    addCount(pages, 'Cache unknown', cacheUnknown);
    addCount(pages, 'Streaming', streaming);
    addCount(pages, 'Streaming unknown', streamingUnknown);
    addCount(pages, 'Deferred', deferred);
    addCount(pages, 'Deferred unknown', deferredUnknown);
    for (const flag of [...dynamicFlags.keys()].sort((a, b) => a.localeCompare(b))) {
      pages.push(kv(`Dynamic ${flag}`, dynamicFlags.get(flag) ?? 0));
    }
  }

  let pagesApi = 0;
  let appApi = 0;
  let serverActions = 0;
  const methodCounts = new Map<string, number>();
  for (const endpoint of snapshot.apiEndpoints) {
    if (endpoint.source === 'pages-api') pagesApi += 1;
    else if (endpoint.source === 'app-route') appApi += 1;
    else if (endpoint.source === 'server-action') serverActions += 1;
    for (const method of endpoint.methods) methodCounts.set(method, (methodCounts.get(method) ?? 0) + 1);
  }
  const api: OverviewKvRow[] = [];
  if (snapshot.apiEndpoints.length > 0) {
    api.push(kv('Endpoints', snapshot.apiEndpoints.length), kv('Pages API', pagesApi), kv('App routes', appApi));
    addCount(api, 'Server actions', serverActions);
    for (const method of METHODS) addCount(api, method, methodCounts.get(method) ?? 0);
  }

  let routeTargets = 0;
  let componentTargets = 0;
  let serverSources = 0;
  let clientSources = 0;
  let fetchCalls = 0;
  const fetchKindCounts = new Map<FetchCallKind, number>();
  const fetchScopes = new Map<DataFetcherScope, number>();
  for (const entry of snapshot.dataFetching.entries) {
    if (entry.target.type === 'route') routeTargets += 1;
    else componentTargets += 1;
    serverSources += entry.serverSources.length;
    clientSources += entry.clientSources.length;
    for (const call of entry.fetchCalls) {
      fetchCalls += 1;
      fetchKindCounts.set(call.kind, (fetchKindCounts.get(call.kind) ?? 0) + 1);
      fetchScopes.set(call.scope, (fetchScopes.get(call.scope) ?? 0) + 1);
    }
  }
  const dataFetching: OverviewKvRow[] = [];
  if (snapshot.dataFetching.calls?.length) dataFetching.push(kv('Calls', snapshot.dataFetching.calls.length));
  addCount(dataFetching, 'Cached functions', snapshot.dataFetching.cacheFunctions?.length ?? 0);
  if (snapshot.dataFetching.entries.length > 0) {
    dataFetching.push(
      kv('Routes and components with data code', snapshot.dataFetching.entries.length),
      kv('Route targets', routeTargets),
      kv('Component targets', componentTargets),
      kv('Server sources', serverSources),
      kv('Client sources', clientSources),
      kv('Fetch calls', fetchCalls),
    );
    for (const kind of FETCH_KINDS) addCount(dataFetching, FETCH_KIND_LABEL[kind], fetchKindCounts.get(kind) ?? 0);
    if (fetchCalls > 0) {
      dataFetching.push(kv('Server calls', fetchScopes.get('server') ?? 0), kv('Client calls', fetchScopes.get('client') ?? 0));
    }
  }

  const assetSummary = snapshot.assets.summary;
  const appMetadata = snapshot.assets.appMetadata ?? [];
  const remotePatterns = snapshot.assets.remotePatterns ?? [];
  const assets: OverviewKvRow[] = [];
  const hasAssets =
    assetSummary.totalFiles > 0 ||
    assetSummary.totalSize > 0 ||
    Boolean(assetSummary.favicon) ||
    Boolean(assetSummary.manifest) ||
    assetSummary.metadataFiles.length > 0 ||
    appMetadata.length > 0 ||
    remotePatterns.length > 0 ||
    assetSummary.categories.some((category) => category.count > 0);
  if (hasAssets) {
    assets.push(kv('Public files', assetSummary.totalFiles), kv('App metadata files', appMetadata.length), kv('Public size', formatBytes(assetSummary.totalSize)));
    for (const category of assetSummary.categories) {
      if (category.count > 0) assets.push(kv(ASSET_LABEL[category.category], `${category.count} · ${formatBytes(category.size)}`));
    }
    if (assetSummary.favicon) assets.push(kv('Favicon', assetSummary.favicon));
    if (assetSummary.manifest) assets.push(kv('Manifest', assetSummary.manifest));
    if (assetSummary.metadataFiles.length > 0) assets.push(kv('Metadata files', assetSummary.metadataFiles.join(', ')));
    if (appMetadata.length > 0) assets.push(kv('App metadata list', appMetadata.map((file) => file.file).join(', ')));
    if (remotePatterns.length > 0) {
      assets.push(
        kv(
          'Remote patterns',
          remotePatterns
            .map((pattern) => [pattern.protocol, pattern.hostname, pattern.pathname].filter((part) => Boolean(part)).join(' '))
            .join(' · '),
        ),
      );
    }
  }

  const layout = summarizeLayout(snapshot.appLayoutTree);
  const routeDetail =
    snapshot.routes.length === 0 ? '' : joinCounts([{ count: appRoutes, label: 'app' }, { count: pagesRoutes, label: 'pages' }], true);
  const pageDetail =
    snapshot.pages.length === 0
      ? ''
      : joinCounts(
          PAGE_CLASSES.map((classification) => ({
            count: classCounts.get(classification) ?? 0,
            label: PAGE_CLASS_LABEL[classification].toLowerCase(),
          })),
          false,
        );
  const layoutDetail =
    layout.total === 0
      ? ''
      : `${layout.segments} segments · ${layout.slots} slots · ${layout.groups} groups · ${layout.intercepts} intercepts`;
  const componentDetail =
    snapshot.components.length === 0 && client === 0 && server === 0 ? '' : joinCounts([{ count: client, label: 'client' }, { count: server, label: 'server' }], true);
  const graphDetail = graphNodes === 0 ? '' : `${links} links`;
  const hookDetail = snapshot.hooks.length === 0
    ? ''
    : `${plural(new Set(snapshot.hooks.map((hook) => hook.name)).size, 'different hook')} · ${plural(new Set(snapshot.hooks.map((hook) => hook.file)).size, 'file')}`;
  const listedCalls = snapshot.dataFetching.calls;
  let dynamicCalls = 0;
  let cachedCalls = 0;
  if (Array.isArray(listedCalls)) {
    for (const call of listedCalls) {
      if (call.url === null) dynamicCalls += 1;
      if (call.cache) cachedCalls += 1;
    }
  }
  const fetchDetail = Array.isArray(listedCalls)
    ? joinCounts(
        [
          { count: dynamicCalls, label: 'dynamic' },
          { count: cachedCalls, label: 'cached' },
        ],
        false,
      )
    : snapshot.dataFetching.entries.length === 0
      ? ''
      : `${fetchCalls} fetch calls`;
  const networkDetail =
    snapshot.network.calls.length === 0
      ? ''
      : joinCounts(
          PROTOCOLS.map((protocol) => ({ count: protocolCounts.get(protocol) ?? 0, label: PROTOCOL_LABEL[protocol] })),
          false,
        );
  const apiParts = [
    { count: pagesApi, label: 'pages' },
    { count: appApi, label: 'app' },
  ];
  if (serverActions > 0) apiParts.push({ count: serverActions, label: 'actions' });
  const apiDetail = snapshot.apiEndpoints.length === 0 ? '' : joinCounts(apiParts, true);
  const middlewareDetail =
    middlewareSummary.total === 0
      ? ''
      : `${middlewareSummary.global} global · ${middlewareSummary.routeScoped} route · ${plural(matchers.length, 'matcher')}`;
  const packageParts = [
    { count: dependencies, label: 'runtime' },
    { count: devDependencies, label: 'dev' },
    ...(peerDependencies > 0 ? [{ count: peerDependencies, label: 'peer' }] : []),
  ];
  const packageDetail =
    snapshot.packages.length === 0 && dependencies === 0 && devDependencies === 0 && peerDependencies === 0
      ? ''
      : joinCounts(packageParts, true);
  const envDetail = snapshot.envVariables.length === 0 ? '' : joinCounts([{ count: exposedEnv, label: 'exposed' }, { count: serverEnv, label: 'server' }], true);
  const directiveDetail =
    snapshot.directives.length === 0
      ? ''
      : `${useClient} use client · ${useServer} use server · ${useCache} use cache`;

  const project: OverviewKvRow[] = [kv('Name', snapshot.projectName)];
  if (snapshot.nextVersion) project.push(kv('Next.js', snapshot.nextVersion));
  if (snapshot.workspace) {
    project.push(kv('Workspace app', snapshot.workspace.app));
    project.push(kv('Shared workspace packages', snapshot.workspace.sharedPackages.length));
  }
  if (snapshot.scan) {
    const { kind, durationMs, indexedFiles, parsedFiles } = snapshot.scan;
    project.push(
      kv(kind === 'initial' ? 'Initial scan' : 'Last refresh', `${durationMs} ms`),
      kv('Source files indexed', indexedFiles),
      ...(kind === 'initial' ? [] : [kv('Files changed in last refresh', parsedFiles)]),
    );
  }
  project.push(
    kv('Root', snapshot.projectRoot),
    kv('Generated', snapshot.generatedAt),
    kv('App router', snapshot.hasAppDir ? 'Detected' : 'Not found'),
    kv('Pages router', snapshot.hasPagesDir ? 'Detected' : 'Not found'),
  );

  const inventory: OverviewCountRow[] = [
    sectionRow('routes', count(snapshot, 'routes'), routeDetail),
    sectionRow('pages', count(snapshot, 'pages'), pageDetail),
    sectionRow('layout', count(snapshot, 'layout'), layoutDetail),
    sectionRow('components', count(snapshot, 'components'), componentDetail),
    sectionRow('component-graph', count(snapshot, 'component-graph'), graphDetail),
    sectionRow('hooks', count(snapshot, 'hooks'), hookDetail),
    sectionRow('data-fetching', count(snapshot, 'data-fetching'), fetchDetail),
    sectionRow('network', count(snapshot, 'network'), networkDetail),
    sectionRow('api', count(snapshot, 'api'), apiDetail),
    sectionRow('middleware', count(snapshot, 'middleware'), middlewareDetail),
    sectionRow('packages', count(snapshot, 'packages'), packageDetail),
    sectionRow('env', count(snapshot, 'env'), envDetail),
    sectionRow('assets', count(snapshot, 'assets'), formatBytes(assetSummary.totalSize)),
  ];
  if (live) {
    inventory.push(sectionRow('live', count(snapshot, 'live', live), joinCounts([
      { count: live.errors.length, label: 'browser errors' },
      { count: logErrors, label: 'log errors' },
      { count: live.compilationIssues?.length ?? 0, label: 'compilation issues' },
    ], true)));
  }
  inventory.push({
    section: null,
    label: 'Directives',
    count: String(snapshot.directives.length),
    detail: directiveDetail,
  });

  return {
    project,
    inventory,
    routes,
    components,
    packages,
    env,
    middleware,
    network,
    assets,
    pages,
    api,
    dataFetching,
    config: configRows(snapshot.nextConfig),
    live: liveRows(live, logErrors),
  };
}
