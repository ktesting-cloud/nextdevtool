import type { Server as HttpServer } from 'node:http';
import type { Workspace } from './analyzer/workspace.js';

export type RouteKind = 'page' | 'api' | 'layout' | 'route' | 'error' | 'loading' | 'default' | 'template'
  | 'not-found' | 'forbidden' | 'unauthorized' | 'global-error' | 'global-not-found';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS' | 'HEAD';

export type RouteRenderMode = 'static' | 'ssr' | 'isr' | 'dynamic';
export type ComponentRenderKind = 'client' | 'server';
/** Scan boundary for a component file. Client wins over `'use cache'`. */
export type ComponentBoundary = 'client' | 'server' | 'use cache';

export interface SourceDirectives {
  useClient: boolean;
  useServer: boolean;
  useCache: boolean;
}

export interface DirectiveHit extends SourceDirectives {
  file: string;
}

export interface RouteDataFetchingInfo {
  renderMode: RouteRenderMode;
  sources: string[];
  revalidate?: string;
  dynamic?: string;
  /** Why the mode differs from what the route file alone shows. */
  reason?: string;
}

export interface RouteInfo {
  id: string;
  path: string;
  file: string;
  kind: RouteKind;
  segmentType: 'pages' | 'app';
  parentId?: string;
  dataFetching?: RouteDataFetchingInfo;
  renderKind?: ComponentRenderKind;
  directives?: SourceDirectives;
  /** Literal segment config. Present only on a page or layout that writes one. */
  segmentConfig?: SegmentConfig;
}

export type DataFetcherScope = 'server' | 'client';

export type FetchCallKind = 'fetch' | 'swr' | 'react-query' | 'use-effect' | 'unknown';

export interface FetchCallInsight {
  id: string;
  kind: FetchCallKind;
  scope: DataFetcherScope;
  label: string;
  order: number;
  snippet?: string;
}

export type DataFetchingEntryTarget =
  | {
      type: 'route';
      id: string;
      name: string;
      file: string;
      segmentType: 'pages' | 'app';
      renderMode?: RouteRenderMode;
    }
  | {
      type: 'component';
      id: string;
      name: string;
      file: string;
      renderKind: ComponentRenderKind;
    };

export interface DataFetchingEntry {
  target: DataFetchingEntryTarget;
  serverSources: string[];
  clientSources: string[];
  fetchCalls: FetchCallInsight[];
}

/**
 * A function or module whose cache directive, `cacheLife`, or `cacheTag` is a literal.
 * A cached function is listed even when it does not call `fetch`.
 */
export interface CacheFunctionSite {
  file: string;
  line: number;
  /** Named function. Omitted for a module directive. */
  name?: string;
  /** `'use cache'`, `'use cache: private'`, or `'use cache: remote'`. */
  directive?: string;
  /** Literal `cacheLife` arguments, in source order. */
  cacheLife?: string;
  /** String literal `cacheTag` arguments. */
  cacheTag?: string;
}

export interface DataFetchingSummary {
  entries: DataFetchingEntry[];
  /** One row per data call the scan can see. */
  calls: DataFetchSite[];
  /** Cached functions and literal cacheLife or cacheTag calls. */
  cacheFunctions?: CacheFunctionSite[];
}

/** One hook call. Custom hooks use the same shape as React hooks. */
export interface HookCallSite {
  name: string;
  file: string;
  line: number;
  /** Named function that contains the call. Omitted when the scan cannot name one. */
  component?: string;
}

/**
 * One data call.
 * `url` is omitted when the call has no URL, such as `cookies()` and `headers()`.
 * Null means the source builds the URL at runtime.
 */
export interface DataFetchSite {
  call: string;
  file: string;
  line: number;
  /** HTTP method when the call states one. */
  method?: string;
  url?: string | null;
  /** Cache directive or literal fetch cache option visible at this call. */
  cache?: string;
  /** String literals from `fetch` `next.tags`. Omitted when none are literals. */
  tags?: string[];
}

export type MiddlewareScope = 'global' | 'route';

export type MiddlewareUsage =
  | 'rewrite'
  | 'redirect'
  | 'next'
  | 'json'
  | 'setHeader'
  | 'setCookie'
  | 'draftMode';

export interface MiddlewareConfigInfo {
  matchers: string[];
  runtime?: string;
  unstableAllowDynamic?: string[];
}

/** One statically declared matcher. `path` is the request path; `matcher` includes object conditions. */
export interface MiddlewareMatch {
  matcher: string;
  path: string;
}

export interface MiddlewareInfo {
  id: string;
  file: string;
  kind: 'middleware' | 'proxy';
  scope: MiddlewareScope;
  directory: string;
  hasConfig: boolean;
  config?: MiddlewareConfigInfo;
  /** Effective runtime. Proxy is always `nodejs`. Middleware defaults to `edge`. */
  runtime: string;
  /** Constant matchers from this file. Empty when none can be read statically. */
  matches: MiddlewareMatch[];
  uses: MiddlewareUsage[];
  notes: string[];
}

export interface MiddlewareSummary {
  total: number;
  global: number;
  routeScoped: number;
  withMatchers: number;
}

export interface MiddlewareSnapshot {
  items: MiddlewareInfo[];
  summary: MiddlewareSummary;
}

export type AssetCategory = 'image' | 'font' | 'script' | 'style' | 'data' | 'media' | 'icon' | 'other';

/** A scanned source file whose oxc literal or import names this public path. */
export interface AssetReference {
  file: string;
  line: number;
}

export interface AssetInfo {
  path: string;
  size: number;
  category: AssetCategory;
  suggestions: string[];
  /** Empty when no scanned source file references this public file. */
  referencedBy: AssetReference[];
}

export interface AssetCategorySummary {
  category: AssetCategory;
  count: number;
  size: number;
}

export interface AssetSummary {
  totalFiles: number;
  totalSize: number;
  categories: AssetCategorySummary[];
  favicon?: string;
  manifest?: string;
  metadataFiles: string[];
}

export type AppMetadataKind =
  | 'icon'
  | 'apple-icon'
  | 'opengraph-image'
  | 'twitter-image'
  | 'sitemap'
  | 'robots'
  | 'manifest';

/** An app-segment metadata file. Optional fields are omitted when they are not literals. */
export interface AppMetadataFile {
  file: string;
  /** Route segment that owns the file. */
  segment: string;
  kind: AppMetadataKind;
  form: 'static' | 'code';
  generateImageMetadata?: true;
  generateSitemaps?: true;
  size?: { width: number; height: number };
  contentType?: string;
  alt?: string;
}

/** One literal `images.remotePatterns` entry. A field is omitted when it is not a string literal. */
export interface RemotePattern {
  protocol?: string;
  hostname?: string;
  pathname?: string;
}

export interface AssetSnapshot {
  files: AssetInfo[];
  summary: AssetSummary;
  appMetadata?: AppMetadataFile[];
  remotePatterns?: RemotePattern[];
}

export interface NextConfigSummary {
  hasConfigFile: boolean;
  evaluation?: 'source-only' | 'loaded' | 'unavailable';
  configFileName?: string | undefined;
  basePath?: string | undefined;
  reactStrictMode?: boolean | undefined;
  trailingSlash?: boolean | undefined;
  imagesDomainsCount?: number | undefined;
  redirectsCount?: number | undefined;
  rewritesConfigured?: boolean | undefined;
  headersConfigured?: boolean | undefined;
  experimentalFeatures: string[];
  typescriptIgnoreBuildErrors?: boolean | undefined;
  output?: 'standalone' | 'export' | 'app-dir' | 'default' | undefined;
  distDir?: string | undefined;
  i18n?: NextI18nSummary;
  hasInternationalizedRouting?: boolean | undefined;
  /** Boolean literal on the config object. Omitted when the value is not a literal. */
  cacheComponents?: boolean;
  /** Boolean literal on the config object. Omitted when the value is not a literal. */
  partialPrefetching?: boolean;
}

export interface NextI18nSummary {
  locales: string[];
  defaultLocale?: string | undefined;
  domainsCount?: number | undefined;
}

export type PageRouteClassification = 'static' | 'dynamic' | 'isr' | 'client-routed' | 'server-route';

export interface PageMatchedSegment {
  type: 'layout' | 'template';
  path: string;
  file: string;
}

/** Literal segment exports on a page or layout. A key is omitted when the value is not a literal. */
export interface SegmentConfig {
  ensureStatic?: string | boolean;
  instant?: boolean | { level: string };
  prefetch?: string;
  dynamicParams?: boolean;
  maxDuration?: number;
}

export interface PageRouteOverview {
  path: string;
  file: string;
  segmentType: 'app' | 'pages';
  originalKind: RouteKind;
  classification: PageRouteClassification;
  dynamicParams: string[];
  matchedSegments: PageMatchedSegment[];
}

export interface PageRenderingInsight {
  renderMode?: RouteRenderMode;
  renderKind?: ComponentRenderKind;
  isServerSideRendered: boolean;
  isStaticGenerated: boolean;
  isIncrementalStaticRegeneration: boolean;
  usesClientComponents: boolean;
  usesStreaming?: boolean | 'unknown';
  usesDeferred?: boolean | 'unknown';
  dynamicFlag?: string;
}

export interface PageDataFetchingInsight {
  serverSources: string[];
  clientSources: string[];
  fetchCalls: FetchCallInsight[];
  revalidate?: string;
  dynamic?: string;
}

export interface PageCacheInsight {
  isCacheable: boolean | 'unknown';
  reason: string;
  revalidate?: string;
  cacheHint?: string;
}

export interface PageInsight {
  routeId: string;
  overview: PageRouteOverview;
  rendering: PageRenderingInsight;
  dataFetching: PageDataFetchingInsight;
  cache: PageCacheInsight;
  explanations: string[];
}

export type AppLayoutNodeType = 'root' | 'segment' | 'slot' | 'group' | 'intercept';

export interface AppLayoutFileInfo {
  kind: Exclude<RouteKind, 'api'>;
  file: string;
}

export interface AppLayoutNode {
  id: string;
  segment: string;
  type: AppLayoutNodeType;
  label: string;
  routePath: string;
  files: AppLayoutFileInfo[];
  children: AppLayoutNode[];
  slots: AppLayoutNode[];
}

export interface ComponentInfo {
  id: string;
  file: string;
  /** Main component or hook in the file. Falls back to the file name when no export has a name. */
  exportedName: string;
  /** Every component or hook the file exports, main one first. Set when there is more than one. */
  names?: string[];
  kind: 'component' | 'hook' | 'utility';
  renderKind: ComponentRenderKind;
  directives?: SourceDirectives;
}

export interface ComponentHookCall {
  name: string;
  line: number;
}

/**
 * A data call in one component file.
 * `url` is omitted when the call has no URL. Null means the source builds the URL at runtime.
 */
export interface ComponentDataCall {
  label: string;
  line: number;
  url?: string | null;
}

export interface ComponentImporter {
  file: string;
}

export interface ComponentRouteRender {
  path: string;
  file: string;
  kind: RouteKind;
}

export interface ComponentDependencyNode extends ComponentInfo {
  dependencies: string[];
  dependents: string[];
  boundary: ComponentBoundary;
  hooksCalled: ComponentHookCall[];
  dataCalls: ComponentDataCall[];
  importedBy: ComponentImporter[];
  /** Routes that render this node, capped to keep large snapshots small. */
  renderedBy: ComponentRouteRender[];
  /** Total number of rendering routes, set only when `renderedBy` was capped. */
  renderedByTotal?: number;
}

export interface ComponentRuntimeSummary {
  client: number;
  server: number;
}

export type PackageKind = 'dependency' | 'devDependency' | 'peer';

export interface PackageInfo {
  name: string;
  version: string;
  kind: PackageKind;
  /** Set for Next.js itself, a known framework package, or an optional peer. */
  note?: string;
}

/** A bare import specifier already recorded by the single-file oxc parse. */
export interface PackageUse {
  file: string;
  specifier: string;
}

export interface PackageGraphNode {
  id: string;
  role: 'project' | 'package';
  name: string;
  version?: string;
  kind?: PackageKind;
  note?: string;
  importedBy: PackageUse[];
}

export interface PackageGraphEdge {
  id: string;
  source: string;
  target: string;
  /** `same-name` links one package declared in more than one package.json field. */
  relation: PackageKind | 'same-name';
}

export interface PackageGraph {
  nodes: PackageGraphNode[];
  edges: PackageGraphEdge[];
}

export interface PackageSummary {
  dependencies: number;
  devDependencies: number;
  peerDependencies: number;
}

export type EnvReadSide = 'server' | 'client';

/** One static `process.env` read. The value is never included. */
export interface EnvVariableInfo {
  name: string;
  file: string;
  line: number;
  side: EnvReadSide;
  /** True when this name is read in a client file. */
  exposed: boolean;
}

export interface ComponentDependencyGraph {
  nodes: ComponentDependencyNode[];
}

export type ApiInputSource = 'path' | 'query' | 'header' | 'cookie' | 'body' | 'argument';

/** One request field a handler's source actually reads. */
export interface ApiInput {
  source: ApiInputSource;
  name: string;
  /** Written type or other literal detail. Omitted when the source does not state one. */
  detail?: string;
}

export interface ApiEndpointInfo {
  id: string;
  /** URL path for a route handler. Empty for a server action, which has no proven URL. */
  path: string;
  file: string;
  source: 'pages-api' | 'app-route' | 'server-action';
  /** HTTP methods the source names. Empty when a pages handler checks none, and for server actions. */
  methods: HttpMethod[];
  /** The handler does not name the methods it accepts. Not set for server actions. */
  methodsUnknown?: true;
  /** Server action name. Present only for a server action. */
  action?: string;
  /** `export const runtime` string literal. Omitted when the file does not set one. */
  runtime?: string;
  /** Fields the handler source proves. */
  request: ApiInput[];
  /** Static analysis could not inspect the handler implementation. */
  inputsUnknown?: true;
  /** Implementation inspected through a local re-export. */
  requestSource?: { file: string; line: number };
  description?: string;
  line?: number;
}

export type NetworkProtocol = 'rest' | 'websocket' | 'sse';

export type NetworkLibrary = 'fetch' | 'axios' | 'ky' | 'websocket' | 'eventsource' | 'xhr' | 'beacon';

/** One outbound call site found in source. Status and timing are runtime-only. */
export interface NetworkCall {
  id: string;
  file: string;
  line: number;
  protocol: NetworkProtocol;
  library: NetworkLibrary;
  /** Literal URL or path. Null when the source builds it at runtime. */
  url: string | null;
  /** HTTP method when the call or a library default makes it definite. */
  method: string | null;
  /** Response status is not in the source scan or the polled MCP tools. */
  status: 'unavailable';
  /** Elapsed time is not in the source scan or the polled MCP tools. */
  timing: 'unavailable';
}

export interface NetworkSnapshot {
  calls: NetworkCall[];
  /** No runtime request log is available from the scan or `/_next/mcp`. */
  runtime: 'unavailable';
}

export interface ProjectSnapshot {
  generatedAt: string;
  projectName: string;
  projectRoot: string;
  workspace?: {
    root: string;
    app: string;
    sharedPackages: string[];
    /** Source references to resolved shared packages, including undeclared transitive packages. */
    packageUses?: Record<string, PackageUse[]>;
  };
  nextVersion?: string;
  scan?: {
    kind: 'initial' | 'update';
    durationMs: number;
    indexedFiles: number;
    parsedFiles: number;
  };
  hasAppDir: boolean;
  hasPagesDir: boolean;
  routes: RouteInfo[];
  components: ComponentInfo[];
  hooks: HookCallSite[];
  apiEndpoints: ApiEndpointInfo[];
  componentGraph: ComponentDependencyGraph;
  appLayoutTree?: AppLayoutNode;
  componentRuntimeSummary: ComponentRuntimeSummary;
  packages: PackageInfo[];
  packageSummary: PackageSummary;
  packageGraph: PackageGraph;
  envVariables: EnvVariableInfo[];
  dataFetching: DataFetchingSummary;
  assets: AssetSnapshot;
  middleware: MiddlewareSnapshot;
  nextConfig?: NextConfigSummary;
  pages: PageInsight[];
  directives: DirectiveHit[];
  network: NetworkSnapshot;
}

/** Top-level snapshot fields that changed since the last event, sent as `snapshot-patch`. */
export interface SnapshotPatch {
  set: Partial<ProjectSnapshot>;
  remove: string[];
}

export interface DevServerHint {
  url: string;
  source: 'flag' | 'probe';
  mcpReachable: boolean;
  /** True when that origin accepted a connection. */
  reachable: boolean;
}

export interface DevServerStatus {
  url: string | null;
  source: 'flag' | 'probe' | 'none';
  mcpReachable: boolean;
  /** False when no dev server answered. Never guessed. */
  reachable: boolean;
}

export interface LiveRouteLists {
  appRouter: string[];
  pagesRouter: string[];
}

export interface LiveDevError {
  source: 'config' | 'session' | 'mcp';
  message: string;
  name?: string;
  url?: string;
}

/** One Turbopack compilation issue from `get_compilation_issues`. No status or timing. */
export interface CompilationIssue {
  severity: string;
  filePath: string;
  title: string;
  description?: string;
  detail?: string;
  line?: number;
  column?: number;
}

/** Routes and errors from one successful `/_next/mcp` poll. */
export interface LiveMcpSnapshot {
  updatedAt: string;
  targetUrl: string;
  routes: LiveRouteLists;
  /** Whether the latest poll returned a usable route inventory. */
  routesAvailable?: boolean;
  errors: LiveDevError[];
  notice: string | null;
  logFilePath: string | null;
  /**
   * Present after `get_compilation_issues` returns.
   * Omitted when the tool is missing or the call fails, including on webpack.
   */
  compilationIssues?: CompilationIssue[];
}

/** Log lines read from the file path returned by `get_logs`. */
export interface LiveLogEvent {
  filePath: string;
  lines: string[];
  reset: boolean;
}

export interface VisualizerOptions {
  projectRoot: string;
  authenticatedProxyOrigin?: string;
  workspace?: Workspace;
  evaluateConfig?: boolean;
  port: number;
  openBrowser: boolean;
  host?: string;
  /** Next.js dev server origin. When omitted, the project's running dev server and ports 3000–3010 are probed. */
  targetUrl?: string;
  /** Accept a `targetUrl` on another machine. The API explorer then sends requests to it. */
  allowRemoteTarget?: boolean;
  /** How often to poll `/_next/mcp`. Defaults to 2 seconds. */
  mcpPollIntervalMs?: number;
  /** How often to read new dev-log bytes. Defaults to 500 milliseconds. */
  logPollIntervalMs?: number;
}

export interface VisualizerServer {
  httpServer: HttpServer;
  port: number;
  target: DevServerHint | null;
  close: () => Promise<void>;
}
