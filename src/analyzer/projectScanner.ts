import path from 'node:path';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import { glob } from 'glob';
import { pathExists, readJson } from '../files.js';
import { componentBoundary } from '../ui/boundary.js';
import { envFileSide, publishEnvVariables } from '../ui/env.js';
import { dataCallName } from '../ui/dataFetching.js';
import { findRequestApi, type RequestReach } from './requestReach.js';
import { indexSourceLines } from './sourceLines.js';
import { findClientModules } from './clientModules.js';
import { describeBoundary } from '../ui/middleware.js';
import { buildPackageGraph, packageNote, packageUsesFromImports, sortPackages } from '../ui/packages.js';
import {
  classifyAppSegment,
  interceptedRoutePath,
  joinRoute,
  routePathFromAppFile,
  routePathFromPagesFile,
} from '../ui/routes.js';
import type { ApiHandlerFact } from './apiSurface.js';
import { readMetadataCode, readNextConfigLiterals, type ScannedModule, type SourceFacts } from './sourceFacts.js';
import type {
  ApiEndpointInfo,
  ApiInput,
  AppLayoutFileInfo,
  AppLayoutNode,
  AppMetadataFile,
  AppMetadataKind,
  AssetCategory,
  AssetInfo,
  AssetReference,
  AssetSnapshot,
  AssetSummary,
  CacheFunctionSite,
  ComponentDataCall,
  ComponentDependencyGraph,
  ComponentHookCall,
  ComponentImporter,
  ComponentInfo,
  ComponentRouteRender,
  DataFetchingEntry,
  DataFetchSite,
  HookCallSite,
  DataFetcherScope,
  DirectiveHit,
  EnvVariableInfo,
  FetchCallInsight,
  FetchCallKind,
  ComponentRenderKind,
  ComponentRuntimeSummary,
  HttpMethod,
  MiddlewareConfigInfo,
  MiddlewareInfo,
  MiddlewareScope,
  MiddlewareSnapshot,
  MiddlewareSummary,
  MiddlewareUsage,
  PackageInfo,
  PackageSummary,
  PageCacheInsight,
  PageDataFetchingInsight,
  PageInsight,
  PageMatchedSegment,
  PageRenderingInsight,
  PageRouteClassification,
  PageRouteOverview,
  NextConfigSummary,
  RemotePattern,
  SegmentConfig,
  NetworkCall,
  NetworkSnapshot,
  ProjectSnapshot,
  RouteDataFetchingInfo,
  RouteInfo,
  RouteKind,
} from '../types.js';

const PHASE_DEVELOPMENT_SERVER = 'phase-development-server';

interface LoadedNextConfig {
  experimental?: Record<string, unknown>;
  redirects?: unknown;
  rewrites?: unknown;
  headers?: unknown;
  configFileName?: string;
  basePath?: string;
  reactStrictMode?: boolean;
  trailingSlash?: boolean;
  images?: { domains?: unknown };
  typescript?: { ignoreBuildErrors?: boolean };
  output?: string;
  distDir?: string;
  i18n?: {
    locales?: string[];
    defaultLocale?: string;
    domains?: unknown[];
  };
}

type LoadNextConfig = (
  phase: string,
  projectRoot: string,
  options?: {
    silent?: boolean;
    reportExperimentalFeatures?: (features: { key: unknown }[]) => void;
  },
) => Promise<LoadedNextConfig>;

/**
 * The config loader from the project's own Next.js, so the result matches the
 * version the project runs. Throws when Next.js is not installed there.
 */
function projectConfigLoader(projectRoot: string): LoadNextConfig {
  const require = createRequire(path.join(projectRoot, 'package.json'));
  return (require('next/dist/server/config') as { default: LoadNextConfig }).default;
}

/** True when the project's `node_modules` has Next.js, which `--evaluate-config` needs. */
export function hasInstalledNext(projectRoot: string): boolean {
  try {
    createRequire(path.join(projectRoot, 'package.json')).resolve('next/package.json');
    return true;
  } catch {
    return false;
  }
}

type AppRouteKind = Exclude<RouteKind, 'api'>;

interface PackageJson {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean } | undefined>;
}

async function findNextConfigFile(projectRoot: string): Promise<string | undefined> {
  for (const candidate of NEXT_CONFIG_FILES) {
    const absolute = path.join(projectRoot, candidate);
    if (await pathExists(absolute)) {
      return absolute;
    }
  }
  return undefined;
}

async function resolveArrayResult(handler: unknown): Promise<unknown[] | undefined> {
  if (!handler) return undefined;
  try {
    const result = typeof handler === 'function' ? await (handler as () => unknown | Promise<unknown>)() : handler;
    if (Array.isArray(result)) {
      return result;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function resolveRewritesConfigured(rewrites: unknown): Promise<boolean | undefined> {
  if (!rewrites) return undefined;
  try {
    const resolved = typeof rewrites === 'function' ? await (rewrites as () => unknown | Promise<unknown>)() : rewrites;
    if (!resolved) {
      return false;
    }
    if (Array.isArray(resolved)) {
      return resolved.length > 0;
    }
    if (typeof resolved === 'object') {
      const buckets = ['beforeFiles', 'afterFiles', 'fallback'] as const;
      return buckets.some((bucket) => Array.isArray((resolved as Record<string, unknown[]>)[bucket]) && ((resolved as Record<string, unknown[]>)[bucket]!.length > 0));
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function resolveHeadersConfigured(headers: unknown): Promise<boolean | undefined> {
  const result = await resolveArrayResult(headers);
  if (!result) return headers ? undefined : false;
  return result.length > 0;
}

async function resolveRedirectsCount(redirects: unknown): Promise<number | undefined> {
  const result = await resolveArrayResult(redirects);
  if (!result) return undefined;
  return result.length;
}

function formatExperimentalFeatures(features: { key: unknown }[]): string[] {
  const names = new Set<string>();
  for (const feature of features) {
    const key = typeof feature.key === 'string' ? feature.key : String(feature.key);
    names.add(key);
  }
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

export async function analyzeNextConfig(projectRoot: string, evaluate = true): Promise<NextConfigSummary> {
  const baseSummary: NextConfigSummary = {
    hasConfigFile: false,
    experimentalFeatures: [],
  };

  const configPath = await findNextConfigFile(projectRoot);
  if (!configPath) {
    return baseSummary;
  }

  if (!evaluate) {
    return applyConfigLiterals({ ...baseSummary, hasConfigFile: true, evaluation: 'source-only', configFileName: path.basename(configPath) }, await readConfigLiterals(configPath));
  }

  const experimentalReports: string[] = [];

  try {
    const config = await projectConfigLoader(projectRoot)(PHASE_DEVELOPMENT_SERVER, projectRoot, {
      silent: true,
      reportExperimentalFeatures: (features) => {
        experimentalReports.push(...formatExperimentalFeatures(features));
      },
    });

    const experimentalFeatures = experimentalReports.length
      ? experimentalReports
      : Object.entries(config.experimental ?? {})
          .filter(([, value]) => Boolean(value))
          .map(([key]) => key)
          .sort((a, b) => a.localeCompare(b));

    const redirectsCount = await resolveRedirectsCount(config.redirects);
    const rewritesConfigured = await resolveRewritesConfigured(config.rewrites);
    const headersConfigured = await resolveHeadersConfigured(config.headers);

    const summary: NextConfigSummary = {
      hasConfigFile: true,
      evaluation: 'loaded',
      configFileName: config.configFileName ?? path.basename(configPath),
      basePath: config.basePath || undefined,
      reactStrictMode: typeof config.reactStrictMode === 'boolean' ? config.reactStrictMode : undefined,
      trailingSlash: typeof config.trailingSlash === 'boolean' ? config.trailingSlash : undefined,
      imagesDomainsCount: Array.isArray(config.images?.domains) ? config.images.domains.length : undefined,
      redirectsCount,
      rewritesConfigured,
      headersConfigured,
      experimentalFeatures,
      typescriptIgnoreBuildErrors: config.typescript?.ignoreBuildErrors,
      output: config.output as NextConfigSummary['output'],
      distDir: config.distDir && config.distDir !== '.next' ? config.distDir : undefined,
      hasInternationalizedRouting: config.i18n ? true : undefined,
    };

    if (config.i18n) {
      summary.i18n = {
        locales: Array.isArray(config.i18n.locales) ? [...config.i18n.locales] : [],
        defaultLocale: config.i18n.defaultLocale,
        domainsCount: Array.isArray(config.i18n.domains) ? config.i18n.domains.length : undefined,
      };
    }

    return applyConfigLiterals(summary, await readConfigLiterals(configPath));
  } catch {
    return applyConfigLiterals(
      {
        ...baseSummary,
        hasConfigFile: true,
        evaluation: 'unavailable',
        configFileName: path.basename(configPath),
      },
      await readConfigLiterals(configPath),
    );
  }
}

async function readConfigLiterals(configPath: string) {
  try {
    const source = await fs.readFile(configPath, 'utf8');
    return readNextConfigLiterals(configPath, source);
  } catch {
    return { remotePatterns: [] };
  }
}

function applyConfigLiterals(
  summary: NextConfigSummary,
  literals: Pick<NextConfigSummary, 'cacheComponents' | 'partialPrefetching' | 'distDir' | 'basePath'>,
): NextConfigSummary {
  if (literals.cacheComponents !== undefined) summary.cacheComponents = literals.cacheComponents;
  if (literals.partialPrefetching !== undefined) summary.partialPrefetching = literals.partialPrefetching;
  if (summary.evaluation !== 'loaded' && literals.distDir && literals.distDir !== '.next') summary.distDir = literals.distDir;
  if (summary.evaluation !== 'loaded' && literals.basePath) summary.basePath = literals.basePath;
  return summary;
}

function segmentConfigFrom(facts: SourceFacts): SegmentConfig | undefined {
  const config: SegmentConfig = {};
  if (typeof facts.literals.ensureStatic !== 'undefined') config.ensureStatic = facts.literals.ensureStatic;
  if (typeof facts.literals.instant !== 'undefined') config.instant = facts.literals.instant;
  if (typeof facts.literals.prefetch !== 'undefined') config.prefetch = facts.literals.prefetch;
  if (typeof facts.literals.dynamicParams === 'boolean') config.dynamicParams = facts.literals.dynamicParams;
  if (typeof facts.literals.maxDuration === 'number') config.maxDuration = facts.literals.maxDuration;
  return Object.keys(config).length > 0 ? config : undefined;
}

function collectDynamicParams(route: RouteInfo): string[] {
  const matches = route.path.match(/[:*]\w+\??/g);
  if (!matches) return [];
  const normalized = new Set<string>();
  for (const match of matches) {
    const param = match.replace(/^[:*]/, '').replace(/\?$/, '');
    if (param) {
      normalized.add(param);
    }
  }
  return Array.from(normalized).sort();
}

function classifyRoute(route: RouteInfo): PageRouteClassification {
  if (route.segmentType === 'app' && route.kind === 'route') {
    return 'server-route';
  }
  const renderMode = route.dataFetching?.renderMode;
  if (renderMode === 'ssr') return 'dynamic';
  if (renderMode === 'dynamic') return 'dynamic';
  if (renderMode === 'isr') return 'isr';
  return 'static';
}

function collectPageRouteContexts(routes: RouteInfo[], appLayoutTree?: AppLayoutNode): PageRouteContext[] {
  const wrappersByPage = new Map<string, PageMatchedSegment[]>();

  function indexWrappers(node: AppLayoutNode, parentWrappers: PageMatchedSegment[]) {
    const wrappers = [...parentWrappers];
    for (const file of node.files) {
      if (file.kind === 'layout' || file.kind === 'template') {
        wrappers.push({ type: file.kind, path: node.routePath, file: file.file });
      }
    }
    for (const file of node.files) {
      if (file.kind === 'page') wrappersByPage.set(file.file, wrappers);
    }
    for (const child of node.children) indexWrappers(child, wrappers);
    for (const slot of node.slots) indexWrappers(slot, wrappers);
  }

  if (appLayoutTree) indexWrappers(appLayoutTree, []);

  return routes
    .filter((route) => route.kind === 'page' || route.kind === 'route')
    .map((route) => ({
      route,
      matchedSegments: wrappersByPage.get(route.file) ?? [],
    }));
}

function buildRenderingInsight(route: RouteInfo): PageRenderingInsight {
  const renderMode = route.dataFetching?.renderMode;
  const renderKind = route.renderKind;
  const usesClientComponents = renderKind === 'client';

  const isSSROrDynamic = renderMode === 'ssr' || renderMode === 'dynamic';
  const isStaticGenerated = renderMode === 'static';
  const isISR = renderMode === 'isr';

  const dynamicFlag = route.dataFetching?.dynamic;

  return {
    ...(renderMode ? { renderMode } : {}),
    ...(renderKind ? { renderKind } : {}),
    isServerSideRendered: isSSROrDynamic,
    isStaticGenerated,
    isIncrementalStaticRegeneration: isISR,
    usesClientComponents,
    usesStreaming: 'unknown',
    usesDeferred: 'unknown',
    ...(dynamicFlag ? { dynamicFlag } : {}),
  } satisfies PageRenderingInsight;
}

function buildDataFetchingInsight(route: RouteInfo, entries: DataFetchingEntry[]): PageDataFetchingInsight {
  const entry = entries.find((item) => item.target.type === 'route' && item.target.id === route.id);

  return {
    serverSources: entry?.serverSources ?? [],
    clientSources: entry?.clientSources ?? [],
    fetchCalls: entry?.fetchCalls ?? [],
    ...(route.dataFetching?.revalidate ? { revalidate: route.dataFetching.revalidate } : {}),
    ...(route.dataFetching?.dynamic ? { dynamic: route.dataFetching.dynamic } : {}),
  } satisfies PageDataFetchingInsight;
}

function buildCacheInsight(route: RouteInfo): PageCacheInsight {
  const renderMode = route.dataFetching?.renderMode;
  const revalidate = route.dataFetching?.revalidate;
  const dynamic = route.dataFetching?.dynamic;

  if (route.directives?.useCache) {
    return {
      isCacheable: true,
      reason: "Cache Components directive 'use cache'.",
      ...(revalidate ? { revalidate } : {}),
      ...(dynamic ? { cacheHint: `dynamic=${dynamic}` } : {}),
    } satisfies PageCacheInsight;
  }

  if (renderMode === 'dynamic') {
    return {
      isCacheable: false,
      reason: 'Dynamic rendering detected (SSR or no-store).',
      ...(revalidate ? { revalidate } : {}),
      ...(dynamic ? { cacheHint: `dynamic=${dynamic}` } : {}),
    } satisfies PageCacheInsight;
  }

  if (renderMode === 'isr') {
    return {
      isCacheable: true,
      reason: 'Incremental Static Regeneration with revalidate.',
      ...(revalidate ? { revalidate } : {}),
      ...(dynamic ? { cacheHint: `dynamic=${dynamic}` } : {}),
    } satisfies PageCacheInsight;
  }

  if (renderMode === 'static') {
    return {
      isCacheable: true,
      reason: 'Static generation with default caching.',
      ...(revalidate ? { revalidate } : {}),
      ...(dynamic ? { cacheHint: `dynamic=${dynamic}` } : {}),
    } satisfies PageCacheInsight;
  }

  return {
    isCacheable: 'unknown',
    reason: 'Unable to determine cache strategy.',
    ...(revalidate ? { revalidate } : {}),
    ...(dynamic ? { cacheHint: `dynamic=${dynamic}` } : {}),
  } satisfies PageCacheInsight;
}

function buildExplanations(route: RouteInfo, rendering: PageRenderingInsight, dataFetching: PageDataFetchingInsight): string[] {
  const messages: string[] = [];

  if (rendering.isStaticGenerated && !rendering.isIncrementalStaticRegeneration) {
    if (route.dataFetching?.reason) {
      messages.push(route.dataFetching.reason);
    } else if (dataFetching.serverSources.length === 0 || dataFetching.serverSources.every((source) => source.startsWith('fetch'))) {
      messages.push('This page is static because no dynamic data sources were detected.');
    }
  }

  if (rendering.isServerSideRendered) {
    if (dataFetching.serverSources.includes('getServerSideProps')) {
      messages.push('SSR enabled via getServerSideProps.');
    }
    if (route.dataFetching?.reason) messages.push(route.dataFetching.reason);
    if (dataFetching.dynamic === 'force-dynamic' || dataFetching.dynamic === 'error') {
      messages.push(`Dynamic rendering forced with dynamic="${dataFetching.dynamic}".`);
    }
  }

  if (rendering.isIncrementalStaticRegeneration && dataFetching.revalidate) {
    messages.push(`ISR revalidates every ${dataFetching.revalidate.trim()} seconds (if numeric).`);
  }

  if (!messages.length) {
    messages.push('No specific explanations detected for this route.');
  }

  return messages;
}

function analyzePage(routeContext: PageRouteContext, entries: DataFetchingEntry[]): PageAnalysisResult {
  const { route, matchedSegments } = routeContext;
  const classification = classifyRoute(route);
  const dynamicParams = collectDynamicParams(route);

  const overview: PageRouteOverview = {
    path: route.path,
    file: route.file,
    segmentType: route.segmentType,
    originalKind: route.kind,
    classification,
    dynamicParams,
    matchedSegments,
  } satisfies PageRouteOverview;

  const rendering = buildRenderingInsight(route);
  const dataFetching = buildDataFetchingInsight(route, entries);
  const cache = buildCacheInsight(route);
  const explanations = buildExplanations(route, rendering, dataFetching);

  return {
    overview,
    rendering,
    dataFetching,
    cache,
    explanations,
  } satisfies PageAnalysisResult;
}

function buildPageInsights(routes: RouteInfo[], entries: DataFetchingEntry[], appLayoutTree?: AppLayoutNode): PageInsight[] {
  const contexts = collectPageRouteContexts(routes, appLayoutTree);

  return contexts
    .map<PageInsight>(({ route, matchedSegments }) => {
      const analysis = analyzePage({ route, matchedSegments }, entries);
      return {
        routeId: route.id,
        overview: analysis.overview,
        rendering: analysis.rendering,
        dataFetching: analysis.dataFetching,
        cache: analysis.cache,
        explanations: analysis.explanations,
      } satisfies PageInsight;
    })
    .sort((a, b) => a.overview.path.localeCompare(b.overview.path));
}

interface SourceMatch {
  source: string;
  scope: DataFetcherScope;
}

function hasExport(facts: SourceFacts, name: string): boolean {
  return facts.exportNames.includes(name);
}

function detectServerDataSources(facts: SourceFacts): SourceMatch[] {
  const matches: SourceMatch[] = [];
  const serverSources = [
    { present: hasExport(facts, 'getStaticProps'), label: 'getStaticProps' },
    { present: hasExport(facts, 'getServerSideProps'), label: 'getServerSideProps' },
    { present: hasExport(facts, 'getStaticPaths'), label: 'getStaticPaths' },
    { present: hasExport(facts, 'generateStaticParams'), label: 'generateStaticParams' },
    { present: hasExport(facts, 'generateMetadata'), label: 'generateMetadata' },
    { present: Boolean(facts.literals.revalidate) || facts.revalidateProperties.length > 0, label: 'revalidate' },
    { present: Boolean(facts.literals.dynamic), label: 'dynamic' },
    { present: Boolean(facts.literals.runtime), label: 'runtime' },
  ];

  for (const { present, label } of serverSources) {
    if (present) {
      matches.push({ source: label, scope: 'server' });
    }
  }

  if (facts.directives.useServer) {
    matches.push({ source: "'use server'", scope: 'server' });
  }
  if (facts.directives.useCache) {
    matches.push({ source: "'use cache'", scope: 'server' });
  }
  if (facts.calls.fetchNoStore) {
    matches.push({ source: 'fetch cache:"no-store"', scope: 'server' });
  }
  if (facts.calls.fetchRevalidateZero) {
    matches.push({ source: 'fetch revalidate:0', scope: 'server' });
  }
  if (facts.calls.headers) {
    matches.push({ source: 'headers()', scope: 'server' });
  }
  if (facts.calls.cookies) {
    matches.push({ source: 'cookies()', scope: 'server' });
  }
  if (facts.calls.draftMode) {
    matches.push({ source: 'draftMode()', scope: 'server' });
  }

  return matches;
}

function detectClientDataSources(facts: SourceFacts): SourceMatch[] {
  const matches: SourceMatch[] = [];
  if (facts.importsFrom.swr || facts.calls.useSWR) {
    matches.push({ source: 'SWR', scope: 'client' });
  }
  if (facts.importsFrom.reactQuery || facts.calls.reactQuery) {
    matches.push({ source: 'React Query', scope: 'client' });
  }
  if (facts.calls.useEffect) {
    matches.push({ source: 'useEffect', scope: 'client' });
  }
  if (facts.calls.fetch) {
    matches.push({ source: 'fetch()', scope: 'client' });
  }
  return matches;
}

function analyzeFetchCalls(facts: SourceFacts, scope: DataFetcherScope): FetchCallInsight[] {
  const calls: FetchCallInsight[] = [];
  let order = 0;

  const addCall = (kind: FetchCallKind, label: string) => {
    calls.push({
      id: `${scope}-${kind}-${order}`,
      kind,
      scope,
      label,
      order,
    });
    order += 1;
  };

  if (scope === 'server') {
    if (facts.calls.fetchNoStore || facts.calls.fetchRevalidateZero || facts.calls.fetch) {
      addCall('fetch', 'fetch() call');
    }
  } else {
    if (facts.importsFrom.swr || facts.calls.useSWR) {
      addCall('swr', 'useSWR');
    }
    if (facts.importsFrom.reactQuery || facts.calls.reactQuery) {
      addCall('react-query', 'React Query hook');
    }
    if (facts.calls.useEffect && facts.calls.fetch) {
      addCall('use-effect', 'fetch in useEffect');
    } else if (facts.calls.fetch) {
      addCall('fetch', 'fetch() call');
    }
  }

  return calls;
}

const appSegmentFiles = new Set<AppRouteKind>(['page', 'layout', 'template', 'error', 'loading', 'route', 'default', 'not-found', 'forbidden', 'unauthorized', 'global-error', 'global-not-found']);
/** Files that Next.js reads only at the root of the app folder. */
const ROOT_ONLY_FILES = new Set<AppRouteKind>(['global-error', 'global-not-found']);
const HTTP_METHOD_ORDER: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];
const APP_LAYOUT_FILE_EXTENSIONS = new Set(['.tsx', '.ts', '.jsx', '.js']);

const NEXT_CONFIG_FILES = [
  'next.config.js',
  'next.config.ts',
  'next.config.mjs',
  'next.config.cjs',
];

const BOUNDARY_FILE = /^(?:middleware|proxy)\.(?:tsx?|jsx?|mjs|cjs)$/;

interface ComponentRecord {
  info: ComponentInfo;
  absolutePath: string;
  facts: SourceFacts;
  resolvedImports: string[];
  /** Listed in the Components panel. Other records are hooks or helpers reached through imports. */
  listed: boolean;
}

function fileRole(relativePath: string): 'middleware' | 'proxy' | null {
  const base = path.posix.basename(relativePath.replace(/\\/g, '/'));
  if (!BOUNDARY_FILE.test(base)) return null;
  return base.startsWith('proxy.') ? 'proxy' : 'middleware';
}

function inferMiddlewareScope(relativePath: string): MiddlewareScope {
  const normalized = relativePath.replace(/\\/g, '/');
  const base = path.posix.basename(normalized);
  if (normalized === base || normalized === `src/${base}`) {
    return 'global';
  }
  return 'route';
}

function normalizeDirectory(relativePath: string): string {
  const directory = path.dirname(relativePath).replace(/\\/g, '/');
  return directory === '.' ? '' : directory;
}

function detectMiddlewareUsage(facts: SourceFacts): MiddlewareUsage[] {
  const usages = new Set<MiddlewareUsage>(facts.calls.nextResponse);
  if (facts.calls.setHeader) usages.add('setHeader');
  if (facts.calls.setCookie) usages.add('setCookie');
  if (facts.calls.draftMode) usages.add('draftMode');
  return Array.from(usages);
}

function middlewareConfigFromFacts(facts: SourceFacts): {
  hasConfig: boolean;
  config?: MiddlewareConfigInfo;
} {
  if (!facts.middlewareConfig.hasConfig) {
    return { hasConfig: false };
  }
  const config: MiddlewareConfigInfo = {
    matchers: facts.middlewareConfig.matchers,
    ...(facts.middlewareConfig.runtime ? { runtime: facts.middlewareConfig.runtime } : {}),
    ...(facts.middlewareConfig.unstableAllowDynamic.length
      ? { unstableAllowDynamic: facts.middlewareConfig.unstableAllowDynamic }
      : {}),
  } satisfies MiddlewareConfigInfo;
  return { hasConfig: true, config };
}

function discoverMiddleware(modules: ScannedModule[]): MiddlewareSnapshot {
  const items: MiddlewareInfo[] = [];

  for (const mod of modules) {
    const kind = fileRole(mod.relativePath);
    if (!kind) continue;
    const scope = inferMiddlewareScope(mod.relativePath);
    const directory = normalizeDirectory(mod.relativePath);
    const usage = detectMiddlewareUsage(mod.facts);
    const { hasConfig, config } = middlewareConfigFromFacts(mod.facts);
    const configuredRuntime = mod.facts.literals.runtime ?? mod.facts.middlewareConfig.runtime;
    const described = describeBoundary({
      kind,
      file: mod.relativePath,
      ...(configuredRuntime ? { configuredRuntime } : {}),
      hasMatchers: mod.facts.middlewareConfig.matches.length > 0,
      exportNames: mod.facts.exportNames,
      parsed: mod.facts.parsed,
    });

    items.push({
      id: `${kind}:${mod.relativePath}`,
      file: mod.relativePath,
      kind,
      scope,
      directory,
      hasConfig,
      ...(config ? { config } : {}),
      uses: usage,
      runtime: described.runtime,
      matches: mod.facts.middlewareConfig.matches,
      notes: described.notes,
    });
  }

  items.sort((a, b) => a.file.localeCompare(b.file));

  const summary: MiddlewareSummary = {
    total: items.length,
    global: items.filter((item) => item.scope === 'global').length,
    routeScoped: items.filter((item) => item.scope === 'route').length,
    withMatchers: items.filter((item) => item.config && item.config.matchers.length > 0).length,
  } satisfies MiddlewareSummary;

  return { items, summary } satisfies MiddlewareSnapshot;
}

interface ComponentDiscoveryResult {
  components: ComponentInfo[];
  graph: ComponentDependencyGraph;
  summary: ComponentRuntimeSummary;
  dataFetchingEntries: DataFetchingEntry[];
}

interface PackageExtractionResult {
  packages: PackageInfo[];
  summary: PackageSummary;
}

interface PageRouteContext {
  route: RouteInfo;
  matchedSegments: PageMatchedSegment[];
}

interface PageAnalysisResult {
  overview: PageRouteOverview;
  rendering: PageRenderingInsight;
  dataFetching: PageDataFetchingInsight;
  cache: PageCacheInsight;
  explanations: string[];
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif']);
const ICON_EXTENSIONS = new Set(['.ico', '.svg', '.png']);
const FONT_EXTENSIONS = new Set(['.woff', '.woff2', '.ttf', '.otf']);
const SCRIPT_EXTENSIONS = new Set(['.js', '.mjs']);
const STYLE_EXTENSIONS = new Set(['.css']);
const DATA_EXTENSIONS = new Set(['.json', '.xml', '.txt', '.csv', '.yml', '.yaml']);
const MEDIA_EXTENSIONS = new Set(['.mp4', '.webm', '.mp3', '.wav', '.ogv']);

function declaredVersions(record: Record<string, string> | undefined): [string, string][] {
  if (!record) return [];
  const entries: [string, string][] = [];
  for (const [name, version] of Object.entries(record)) {
    if (typeof version === 'string') entries.push([name, version]);
  }
  return entries;
}

function extractPackages(pkg: PackageJson | null): PackageExtractionResult {
  const packages: PackageInfo[] = [];
  const optionalPeers = new Set(
    Object.entries(pkg?.peerDependenciesMeta ?? {})
      .filter(([, meta]) => meta?.optional === true)
      .map(([name]) => name),
  );

  const push = (entries: [string, string][], kind: PackageInfo['kind'], optional: Set<string>) => {
    for (const [name, version] of entries) {
      const note = packageNote(name, kind === 'peer' && optional.has(name));
      packages.push({ name, version, kind, ...(note ? { note } : {}) });
    }
  };

  const dependencies = declaredVersions(pkg?.dependencies);
  const devDependencies = declaredVersions(pkg?.devDependencies);
  const peerDependencies = declaredVersions(pkg?.peerDependencies);
  push(dependencies, 'dependency', new Set());
  push(devDependencies, 'devDependency', new Set());
  push(peerDependencies, 'peer', optionalPeers);

  return {
    packages: sortPackages(packages),
    summary: {
      dependencies: dependencies.length,
      devDependencies: devDependencies.length,
      peerDependencies: peerDependencies.length,
    },
  };
}

function declaredNextVersion(pkg: PackageJson | null): string | undefined {
  const version = pkg?.dependencies?.next ?? pkg?.devDependencies?.next ?? pkg?.peerDependencies?.next;
  return typeof version === 'string' ? version : undefined;
}

function stripRouterPrefix(relativePath: string, prefixes: string[]): string | null {
  const normalized = relativePath.replace(/\\/g, '/');
  for (const prefix of prefixes) {
    if (normalized === prefix.slice(0, -1) || normalized.startsWith(prefix)) {
      return normalized.startsWith(prefix) ? normalized.slice(prefix.length) : '';
    }
  }
  return null;
}


const HOOK_NAME = /^use[A-Z]/;
const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*$/;

function inferComponentKind(mod: ScannedModule, exportedName: string): ComponentInfo['kind'] {
  if (/use[A-Z]/.test(exportedName) || /^use-/.test(exportedName)) return 'hook';
  const named = mod.facts.exportNames.filter((name) => name !== 'default');
  if (!mod.facts.hasJsx && named.length > 0 && named.every((name) => HOOK_NAME.test(name))) return 'hook';
  if (/Provider$|Context$/i.test(exportedName)) return 'utility';
  return isComponentModule(mod) ? 'component' : 'utility';
}

/**
 * Names to show for a source file, main one first: the export that matches the
 * file name, then the default export, then source order. Empty when the file
 * exports nothing with a usable name, such as an anonymous default or a barrel.
 */
function sourceNames(mod: ScannedModule, kind: ComponentInfo['kind'], baseName: string): string[] {
  const { names, defaultName } = mod.facts.components;
  if (kind === 'hook') {
    const hooks = mod.facts.exportNames.filter((name) => HOOK_NAME.test(name));
    const local = mod.facts.callGraph.exports.default;
    if (typeof local === 'string' && HOOK_NAME.test(local) && !hooks.includes(local)) hooks.unshift(local);
    return mainFirst(hooks, baseName, undefined);
  }
  return mainFirst(names, baseName, defaultName);
}

function mainFirst(names: string[], baseName: string, defaultName: string | undefined): string[] {
  const plain = (value: string) => value.replace(/[^a-z0-9]/gi, '').toLowerCase();
  const main = names.find((name) => plain(name) === plain(baseName)) ?? defaultName ?? names[0];
  return main === undefined ? [] : [main, ...names.filter((name) => name !== main)];
}

function normalizeLiteral(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.replace(/["'`]/g, '').trim();
}

function interpretRevalidateValue(value: string | undefined): RouteDataFetchingInfo['renderMode'] | null {
  if (!value) return null;
  const normalized = normalizeLiteral(value);
  if (!normalized) {
    return null;
  }

  const numeric = Number(normalized);
  if (!Number.isNaN(numeric)) {
    if (numeric === 0) {
      return 'dynamic';
    }
    if (numeric > 0) {
      return 'isr';
    }
    return null;
  }

  if (normalized === 'false') {
    return 'static';
  }
  if (normalized === 'true') {
    return 'dynamic';
  }

  return 'isr';
}

function analyzePagesRouteContent(facts: SourceFacts): RouteDataFetchingInfo {
  const sources = new Set<string>();
  let renderMode: RouteDataFetchingInfo['renderMode'] | null = null;
  let revalidate: string | undefined;

  if (hasExport(facts, 'getServerSideProps')) {
    sources.add('getServerSideProps');
    renderMode = 'ssr';
  }

  if (hasExport(facts, 'getStaticProps')) {
    sources.add('getStaticProps');
    if (!renderMode) {
      renderMode = 'static';
    }
  }

  if (hasExport(facts, 'getStaticPaths')) {
    sources.add('getStaticPaths');
  }

  if (hasExport(facts, 'generateMetadata')) {
    sources.add('generateMetadata');
  }

  if (facts.directives.useServer) sources.add("'use server'");
  if (facts.directives.useCache) sources.add("'use cache'");

  const revalidateValue = facts.revalidateProperties[0] ?? facts.literals.revalidate;
  if (revalidateValue) {
    revalidate = revalidateValue;
    sources.add('revalidate');
    const interpreted = interpretRevalidateValue(revalidate);
    if (interpreted && renderMode !== 'ssr') {
      renderMode = interpreted;
    }
  }

  if (!renderMode) {
    renderMode = 'static';
  }

  return {
    renderMode,
    sources: Array.from(sources).sort(),
    ...(revalidate ? { revalidate } : {}),
  } satisfies RouteDataFetchingInfo;
}

function analyzeAppRouteContent(facts: SourceFacts): RouteDataFetchingInfo {
  const sources = new Set<string>();
  let renderMode: RouteDataFetchingInfo['renderMode'] | null = null;
  let revalidate: string | undefined;
  let dynamic: string | undefined;

  const revalidateValue = facts.literals.revalidate ?? facts.revalidateProperties[0];
  if (revalidateValue) {
    revalidate = revalidateValue;
    sources.add('revalidate');
    const interpreted = interpretRevalidateValue(revalidate);
    if (interpreted) {
      renderMode = interpreted;
    }
  }

  if (facts.literals.dynamic) {
    dynamic = facts.literals.dynamic;
    sources.add(`dynamic=${dynamic}`);
    const normalizedDynamic = dynamic.toLowerCase();
    if (normalizedDynamic.includes('force-dynamic')) {
      renderMode = 'dynamic';
    } else if (normalizedDynamic.includes('force-static')) {
      renderMode = renderMode ?? 'static';
    }
  }

  if (facts.literals.runtime) {
    sources.add(`runtime=${facts.literals.runtime}`);
  }

  if (facts.literals.fetchCache) {
    const value = facts.literals.fetchCache;
    sources.add(`fetchCache=${value}`);
    if (value.includes('no-store')) {
      renderMode = 'dynamic';
    }
  }

  if (hasExport(facts, 'generateStaticParams')) {
    sources.add('generateStaticParams');
    if (!renderMode) {
      renderMode = 'static';
    }
  }

  if (hasExport(facts, 'generateMetadata')) {
    sources.add('generateMetadata');
  }

  if (facts.directives.useServer) sources.add("'use server'");
  if (facts.directives.useCache) sources.add("'use cache'");

  if (facts.calls.fetchNoStore) {
    sources.add('fetch cache:"no-store"');
    renderMode = 'dynamic';
  }

  if (facts.calls.fetchRevalidateZero) {
    sources.add('fetch revalidate:0');
    renderMode = 'dynamic';
  }

  if (facts.calls.headers) {
    sources.add('headers()');
    renderMode = 'dynamic';
  }

  if (facts.calls.cookies) {
    sources.add('cookies()');
    renderMode = 'dynamic';
  }

  if (facts.calls.draftMode) {
    sources.add('draftMode()');
    renderMode = 'dynamic';
  }

  if (facts.calls.requestTime) {
    sources.add('connection()');
    renderMode = 'dynamic';
  }

  if (!renderMode) {
    renderMode = 'static';
  }

  return {
    renderMode,
    sources: Array.from(sources).sort(),
    ...(revalidate ? { revalidate } : {}),
    ...(dynamic ? { dynamic } : {}),
  } satisfies RouteDataFetchingInfo;
}

interface AppRouteModule {
  mod: ScannedModule;
  route: RouteInfo;
}

const NON_STATIC_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function numericRevalidate(value: string | undefined): number | undefined {
  const parsed = Number(normalizeLiteral(value) || NaN);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Directory of the deepest `[param]` segment above a route file. */
function deepestDynamicDirectory(file: string): string | undefined {
  const segments = path.posix.dirname(file).split('/');
  while (segments.length && !segments.at(-1)?.includes('[')) segments.pop();
  return segments.length ? segments.join('/') : undefined;
}

function isWithinDirectory(directory: string, parent: string): boolean {
  return directory === parent || directory.startsWith(`${parent}/`);
}

/**
 * Apply the rules one file cannot answer alone: settings and request APIs in
 * the layouts above a page, params without `generateStaticParams`, and the
 * default for route handlers, which changed in Next.js 15.
 */
function resolveAppRenderModes(
  entries: AppRouteModule[],
  nextMajor: number,
  byPath: ReadonlyMap<string, ScannedModule>,
): void {
  const reached = new Map<ScannedModule, RequestReach | undefined>();
  const reach = (entry: AppRouteModule) => {
    if (entry.mod.facts.directives.useClient) return undefined;
    if (!reached.has(entry.mod)) {
      const names = entry.route.kind === 'route' ? ['GET'] : ['default', 'generateMetadata'];
      reached.set(entry.mod, findRequestApi(entry.mod, names, byPath));
    }
    return reached.get(entry.mod);
  };
  const layouts = entries.filter((entry) => entry.route.kind === 'layout');
  for (const { mod, route } of entries) {
    const info = route.dataFetching;
    if (!info || (route.kind !== 'page' && route.kind !== 'route')) continue;
    const directory = path.posix.dirname(route.file);
    const above = route.kind === 'page'
      ? layouts.filter((layout) => isWithinDirectory(directory, path.posix.dirname(layout.route.file)))
      : [];
    const chain: AppRouteModule[] = [...above, { mod, route }];
    const setting = (entry: AppRouteModule) => normalizeLiteral(entry.mod.facts.literals.dynamic);
    const where = (entry: AppRouteModule) => entry.route === route ? '' : ` in ${entry.route.file}`;
    const set = (renderMode: RouteDataFetchingInfo['renderMode'], reason: string) => {
      route.dataFetching = { ...info, renderMode, reason };
    };

    if (route.kind === 'route' && mod.facts.exportNames.some((name) => NON_STATIC_METHODS.has(name))) {
      set('dynamic', 'A route file with a handler for POST, PUT, PATCH or DELETE is never static.');
      continue;
    }
    const forced = chain.find((entry) => setting(entry) === 'force-dynamic');
    if (forced) {
      if (forced.route !== route) set('dynamic', `Dynamic rendering is forced${where(forced)}.`);
      continue;
    }
    const revalidates = chain
      .map((entry) => numericRevalidate(entry.mod.facts.literals.revalidate))
      .filter((value) => value !== undefined);
    const lowestRevalidate = revalidates.length ? Math.min(...revalidates) : undefined;
    const pinned = chain.find((entry) => setting(entry) === 'force-static');
    if (pinned) {
      set(lowestRevalidate ? 'isr' : 'static', `Static rendering is forced${where(pinned)}.`);
      continue;
    }
    if (info.renderMode === 'dynamic') continue;

    if (route.kind === 'page' && mod.facts.calls.searchParams && !mod.facts.directives.useClient) {
      set('dynamic', 'The page reads searchParams, so it renders on each request.');
      continue;
    }
    const requestLayout = above.find((entry) => entry.route.dataFetching?.renderMode === 'dynamic');
    if (requestLayout) {
      set('dynamic', `A layout above this page renders on each request: ${requestLayout.route.file}.`);
      continue;
    }

    const helper = chain.map((entry) => ({ entry, found: reach(entry) })).find((item) => item.found);
    if (helper?.found) {
      const from = helper.entry.route === route ? 'This route' : `The layout ${helper.entry.route.file}`;
      set('dynamic', `${from} reaches ${helper.found.api} in ${helper.found.file}, so it renders on each request.`);
      continue;
    }

    const dynamicDirectory = deepestDynamicDirectory(route.file);
    const listsParams = dynamicDirectory !== undefined && chain.some((entry) =>
      hasExport(entry.mod.facts, 'generateStaticParams') &&
      isWithinDirectory(path.posix.dirname(entry.route.file), dynamicDirectory));
    if (dynamicDirectory !== undefined && !listsParams) {
      set('dynamic', 'The path has dynamic params and no generateStaticParams, so it renders on request.');
      continue;
    }
    if (route.kind === 'route') {
      if (!listsParams && !lowestRevalidate && nextMajor >= 15) {
        set('dynamic', 'Route handlers are not cached by default since Next.js 15.');
      }
      continue;
    }
    if (info.renderMode === 'static' && lowestRevalidate) {
      set('isr', 'A layout above this page sets revalidate.');
    }
  }
}

/** Major version from a declared range. A tag such as `latest` counts as the newest release. */
function declaredNextMajor(version: string | undefined): number {
  const major = version?.match(/\d+/)?.[0];
  return major ? Number(major) : 16;
}

function analyzeRouteDataFetching(facts: SourceFacts, segmentType: 'pages' | 'app'): RouteDataFetchingInfo {
  if (segmentType === 'pages') {
    return analyzePagesRouteContent(facts);
  }
  return analyzeAppRouteContent(facts);
}

function detectComponentRenderKind(facts: SourceFacts): ComponentRenderKind {
  return facts.directives.useClient ? 'client' : 'server';
}

const API_INPUT_ORDER: ApiInput['source'][] = ['path', 'query', 'header', 'cookie', 'body', 'argument'];

function routeParamInputs(routePath: string): ApiInput[] {
  const inputs: ApiInput[] = [];
  for (const segment of routePath.split('/')) {
    if (segment.startsWith(':') && segment.length > 1) {
      inputs.push({ source: 'path', name: segment.slice(1) });
      continue;
    }
    if (segment.startsWith('*') && segment.endsWith('?') && segment.length > 2) {
      inputs.push({ source: 'path', name: segment.slice(1, -1), detail: 'optional catch-all' });
      continue;
    }
    if (segment.startsWith('*') && segment.length > 1) {
      inputs.push({ source: 'path', name: segment.slice(1), detail: 'catch-all' });
    }
  }
  return inputs;
}

function mergeRequest(pathInputs: ApiInput[], proven: ApiInput[]): ApiInput[] {
  const rank = (detail?: string) => (detail?.includes('catch-all') ? 2 : detail ? 1 : 0);
  const merged = new Map<string, ApiInput>();
  for (const input of [...pathInputs, ...proven]) {
    if (!input.name) continue;
    const key = `${input.source}\0${input.name}`;
    const existing = merged.get(key);
    if (!existing || rank(input.detail) > rank(existing.detail)) merged.set(key, input);
  }
  return [...merged.values()].sort((a, b) => {
    const source = API_INPUT_ORDER.indexOf(a.source) - API_INPUT_ORDER.indexOf(b.source);
    return source || a.name.localeCompare(b.name);
  });
}

interface NodeClassification {
  type: AppLayoutNode['type'];
  segment: string;
  label: string;
  pathSegment?: string;
}

function shouldIgnoreAppDirectoryEntry(name: string): boolean {
  if (!name) return true;
  if (name === 'node_modules') return true;
  if (name.startsWith('_')) return true;
  if (name.startsWith('.')) return true;
  return false;
}

function segmentRoutePath(parentRoutePath: string, classification: NodeClassification): string {
  if (classification.type === 'root' || classification.type === 'group' || classification.type === 'slot') {
    return parentRoutePath;
  }
  if (classification.type === 'intercept') {
    return interceptedRoutePath(parentRoutePath, classification.segment) ?? joinRoute(parentRoutePath, classification.segment);
  }
  return joinRoute(parentRoutePath, classification.pathSegment ?? classification.segment);
}

async function traverseAppDirectory(
  dirPath: string,
  classification: NodeClassification,
  parentRoutePath: string,
  appDir: string,
  projectRoot: string
): Promise<AppLayoutNode> {
  const routePath = segmentRoutePath(parentRoutePath, classification);
  const entries = await fs.readdir(dirPath, { withFileTypes: true }).catch(() => []);
  const files: AppLayoutFileInfo[] = [];
  const children: AppLayoutNode[] = [];
  const slots: AppLayoutNode[] = [];

  for (const entry of entries) {
    if (entry.isFile() || entry.isSymbolicLink()) {
      const ext = path.extname(entry.name);
      const kind = path.basename(entry.name, ext) as AppRouteKind;
      if (APP_LAYOUT_FILE_EXTENSIONS.has(ext) && appSegmentFiles.has(kind) && (!ROOT_ONLY_FILES.has(kind) || classification.type === 'root')) {
        const file = path.relative(projectRoot, path.join(dirPath, entry.name)).split(path.sep).join('/');
        files.push({ kind, file });
      }
    }
    if (!entry.isDirectory() || shouldIgnoreAppDirectoryEntry(entry.name)) continue;
    const childClassification = classifyAppSegment(entry.name);
    if (!childClassification) continue;
    const childDir = path.join(dirPath, entry.name);
    const childNode = await traverseAppDirectory(childDir, childClassification, routePath, appDir, projectRoot);
    if (childClassification.type === 'slot') {
      slots.push(childNode);
    } else {
      children.push(childNode);
    }
  }

  files.sort((a, b) => a.kind.localeCompare(b.kind) || a.file.localeCompare(b.file));
  children.sort((a, b) => a.label.localeCompare(b.label));
  slots.sort((a, b) => a.label.localeCompare(b.label));

  const relative = path.relative(appDir, dirPath).replace(/\\/g, '/');

  return {
    id: `app-layout:${relative || 'root'}`,
    segment: classification.segment,
    type: classification.type,
    label: classification.type === 'root' ? '/' : classification.label,
    routePath,
    files,
    children,
    slots,
  } satisfies AppLayoutNode;
}

export async function buildAppLayoutTree(projectRoot: string): Promise<AppLayoutNode | undefined> {
  const rootApp = path.join(projectRoot, 'app');
  const srcApp = path.join(projectRoot, 'src', 'app');
  const appDir = (await pathExists(rootApp)) ? rootApp : (await pathExists(srcApp)) ? srcApp : undefined;
  if (!appDir) {
    return undefined;
  }

  const rootClassification: NodeClassification = {
    type: 'root',
    segment: '',
    label: '/',
  };

  const rootNode = await traverseAppDirectory(appDir, rootClassification, '/', appDir, projectRoot);
  return rootNode;
}

export async function readPackageJson(projectRoot: string): Promise<PackageJson | null> {
  try {
    return await readJson(path.join(projectRoot, 'package.json')) as PackageJson;
  } catch {
    return null;
  }
}

function isPagesModule(relativePath: string): boolean {
  const rest = stripRouterPrefix(relativePath, ['src/pages/', 'pages/']);
  if (rest === null || rest.startsWith('api/') || rest === 'api') return false;
  const base = path.posix.basename(rest, path.posix.extname(rest));
  return !base.startsWith('_') && base !== 'api';
}

function isPagesApiModule(relativePath: string): boolean {
  const rest = stripRouterPrefix(relativePath, ['src/pages/api/', 'pages/api/']);
  if (!rest) return false;
  const base = path.posix.basename(rest, path.posix.extname(rest));
  return Boolean(base) && !base.startsWith('_');
}

function appRouteKind(relativePath: string): AppRouteKind | null {
  const rest = stripRouterPrefix(relativePath, ['src/app/', 'app/']);
  if (rest === null || rest.split('/').slice(0, -1).some(shouldIgnoreAppDirectoryEntry)) return null;
  const base = path.posix.basename(rest, path.posix.extname(rest)) as AppRouteKind;
  return appSegmentFiles.has(base) && (!ROOT_ONLY_FILES.has(base) || !rest.includes('/')) ? base : null;
}

function isSpecialRouteModule(mod: ScannedModule): boolean {
  return isPagesModule(mod.relativePath) || isPagesApiModule(mod.relativePath) || appRouteKind(mod.relativePath) !== null;
}

/** Files that Next.js loads itself. Pages Router files are included because Next.js also renders them on the server. */
export function isServerEntry(mod: ScannedModule): boolean {
  if (mod.workspacePackage) return false;
  return fileRole(mod.relativePath) !== null ||
    stripRouterPrefix(mod.relativePath, ['src/pages/', 'pages/']) !== null ||
    appRouteKind(mod.relativePath) !== null;
}

/**
 * A module counts as a component when it renders JSX and exports a PascalCase
 * or default binding, wherever it is kept. In a `components/` folder either sign
 * is enough, which leaves out barrels, constants and actions stored there.
 */
function isComponentModule(mod: ScannedModule): boolean {
  if (fileRole(mod.relativePath) || isSpecialRouteModule(mod)) return false;
  const relative = mod.relativePath.replace(/\\/g, '/');
  if (relative.startsWith('components/') || relative.includes('/components/')) {
    return mod.facts.hasJsx || mod.facts.components.names.length > 0;
  }
  return mod.facts.hasJsx && mod.facts.exportNames.some((name) => name === 'default' || COMPONENT_NAME.test(name));
}

function discoverRoutes(modules: ScannedModule[], nextMajor: number, cacheComponents: boolean, byPath: ReadonlyMap<string, ScannedModule>): RouteInfo[] {
  const routes: RouteInfo[] = [];
  const appEntries: AppRouteModule[] = [];

  for (const mod of modules) {
    if (isPagesModule(mod.relativePath)) {
      const pathId = routePathFromPagesFile(mod.relativePath);
      const dataFetching = analyzeRouteDataFetching(mod.facts, 'pages');
      const renderKind = detectComponentRenderKind(mod.facts);
      const segmentConfig = segmentConfigFrom(mod.facts);
      routes.push({
        id: `pages:${mod.relativePath}`,
        file: mod.relativePath,
        path: pathId,
        kind: 'page',
        segmentType: 'pages',
        dataFetching,
        renderKind,
        directives: mod.facts.directives,
        ...(segmentConfig ? { segmentConfig } : {}),
      });
      continue;
    }

    const segmentKind = appRouteKind(mod.relativePath);
    if (!segmentKind) continue;
    const routePath = routePathFromAppFile(mod.relativePath);
    const dataFetching = analyzeRouteDataFetching(mod.facts, 'app');
    const renderKind =
      segmentKind === 'page' || segmentKind === 'route' || segmentKind === 'layout' || segmentKind === 'template'
        ? detectComponentRenderKind(mod.facts)
        : undefined;
    const segmentConfig = segmentKind === 'page' || segmentKind === 'layout' ? segmentConfigFrom(mod.facts) : undefined;
    const route: RouteInfo = {
      id: `app:${mod.relativePath}`,
      file: mod.relativePath,
      path: routePath,
      kind: segmentKind,
      segmentType: 'app',
      dataFetching,
      ...(renderKind ? { renderKind } : {}),
      directives: mod.facts.directives,
      ...(segmentConfig ? { segmentConfig } : {}),
    };
    routes.push(route);
    appEntries.push({ mod, route });
  }

  // Cache Components prerenders a static shell for every page, so these rules do not apply.
  if (!cacheComponents) resolveAppRenderModes(appEntries, nextMajor, byPath);

  return routes.sort((a, b) => a.file.localeCompare(b.file) || a.kind.localeCompare(b.kind));
}

function mapHookCalls(facts: SourceFacts): ComponentHookCall[] {
  const byName = new Map<string, ComponentHookCall>();
  for (const call of facts.hookCalls) {
    const existing = byName.get(call.name);
    if (!existing || call.line < existing.line) byName.set(call.name, { name: call.name, line: call.line });
  }
  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name) || a.line - b.line);
}

function mapDataCalls(facts: SourceFacts): ComponentDataCall[] {
  return facts.dataCalls.map((call) => {
    const mapped: ComponentDataCall = { label: call.label, line: call.line };
    if (call.url !== undefined) mapped.url = call.url;
    return mapped;
  });
}

function renderingRouteKind(mod: ScannedModule): RouteKind | null {
  if (isPagesModule(mod.relativePath)) return 'page';
  const kind = appRouteKind(mod.relativePath);
  if (!kind || kind === 'route') return null;
  return kind;
}

function collectImporters(modules: ScannedModule[], idByPath: Map<string, string>): Map<string, ComponentImporter[]> {
  const grouped = new Map<string, Set<string>>();
  for (const mod of modules) {
    for (const absolute of mod.resolvedImports) {
      if (absolute === mod.absolutePath) continue;
      const id = idByPath.get(absolute);
      if (!id) continue;
      const files = grouped.get(id) ?? new Set<string>();
      files.add(mod.relativePath);
      grouped.set(id, files);
    }
  }
  const importers = new Map<string, ComponentImporter[]>();
  for (const [id, files] of grouped) {
    importers.set(
      id,
      Array.from(files)
        .sort((a, b) => a.localeCompare(b))
        .map((file) => ({ file })),
    );
  }
  return importers;
}

function collectRenderedRoutes(
  modules: ScannedModule[],
  byPath: Map<string, ScannedModule>,
  idByPath: Map<string, string>,
): Map<string, ComponentRouteRender[]> {
  const rendered = new Map<string, ComponentRouteRender[]>();
  for (const mod of modules) {
    const kind = renderingRouteKind(mod);
    if (!kind) continue;
    const routePath = isPagesModule(mod.relativePath)
      ? routePathFromPagesFile(mod.relativePath)
      : routePathFromAppFile(mod.relativePath);
    const seen = new Set<string>();
    const queue = [...mod.resolvedImports];
    for (let index = 0; index < queue.length; index += 1) {
      const next = queue[index];
      if (!next || seen.has(next)) continue;
      seen.add(next);
      const id = idByPath.get(next);
      if (id) {
        const list = rendered.get(id) ?? [];
        list.push({ path: routePath, file: mod.relativePath, kind });
        rendered.set(id, list);
      }
      const target = byPath.get(next);
      if (!target) continue;
      for (const dependency of target.resolvedImports) {
        if (!seen.has(dependency)) queue.push(dependency);
      }
    }
  }
  for (const list of rendered.values()) {
    list.sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind) || a.file.localeCompare(b.file));
  }
  return rendered;
}

function discoverComponents(modules: ScannedModule[], clientModules: ReadonlySet<string>, renderedByLimit = Infinity): ComponentDiscoveryResult {
  const byPath = new Map(modules.map((mod) => [mod.absolutePath, mod]));
  const included = new Map<string, ScannedModule>();
  const queue: ScannedModule[] = [];

  for (const mod of modules) {
    if (!mod.workspacePackage && !isComponentModule(mod)) continue;
    included.set(mod.absolutePath, mod);
    queue.push(mod);
  }

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    if (!current) continue;
    for (const dependency of current.resolvedImports) {
      if (included.has(dependency)) continue;
      const target = byPath.get(dependency);
      if (!target || isSpecialRouteModule(target) || fileRole(target.relativePath)) continue;
      included.set(dependency, target);
      queue.push(target);
    }
  }

  const records: ComponentRecord[] = [];
  for (const mod of included.values()) {
    const ext = path.posix.extname(mod.relativePath);
    const baseName = path.posix.basename(mod.relativePath, ext);
    const renderKind = clientModules.has(mod.absolutePath) ? 'client' : 'server';
    const kind = inferComponentKind(mod, baseName);
    const names = sourceNames(mod, kind, baseName);
    records.push({
      info: {
        id: `component:${mod.relativePath}`,
        file: mod.relativePath,
        exportedName: names[0] ?? baseName,
        ...(names.length > 1 ? { names } : {}),
        kind,
        renderKind,
        directives: mod.facts.directives,
      },
      absolutePath: mod.absolutePath,
      facts: mod.facts,
      resolvedImports: mod.resolvedImports,
      listed: kind !== 'hook' && isComponentModule(mod),
    });
  }
  records.sort((a, b) => a.info.file.localeCompare(b.info.file));

  const idByPath = new Map(records.map((record) => [record.absolutePath, record.info.id]));
  const dependencyMap = new Map<string, Set<string>>();
  const runtimeSummary: ComponentRuntimeSummary = { client: 0, server: 0 };

  for (const record of records) {
    if (record.listed) runtimeSummary[record.info.renderKind] += 1;
    const dependencies = new Set<string>();
    for (const absolute of record.resolvedImports) {
      const dependencyId = idByPath.get(absolute);
      if (dependencyId && dependencyId !== record.info.id) dependencies.add(dependencyId);
    }
    dependencyMap.set(record.info.id, dependencies);
  }

  const dependentsMap = new Map<string, Set<string>>();
  for (const [componentId, dependencies] of dependencyMap) {
    for (const dependencyId of dependencies) {
      if (!dependentsMap.has(dependencyId)) {
        dependentsMap.set(dependencyId, new Set());
      }
      dependentsMap.get(dependencyId)!.add(componentId);
    }
  }

  const importedByMap = collectImporters(modules, idByPath);
  const renderedByMap = collectRenderedRoutes(modules, byPath, idByPath);

  const nodes = records.map((record) => {
    const renderedBy = renderedByMap.get(record.info.id) ?? [];
    const dependencies = Array.from(dependencyMap.get(record.info.id) ?? []).sort((a, b) => a.localeCompare(b));
    const dependents = Array.from(dependentsMap.get(record.info.id) ?? []).sort((a, b) => a.localeCompare(b));
    return {
      ...record.info,
      dependencies,
      dependents,
      boundary: componentBoundary(record.info),
      hooksCalled: mapHookCalls(record.facts),
      dataCalls: mapDataCalls(record.facts),
      importedBy: importedByMap.get(record.info.id) ?? [],
      renderedBy: renderedBy.length > renderedByLimit ? renderedBy.slice(0, renderedByLimit) : renderedBy,
      ...(renderedBy.length > renderedByLimit ? { renderedByTotal: renderedBy.length } : {}),
    };
  });

  const components = records
    .filter((record) => record.listed)
    .map((record) => record.info);

  const dataFetchingEntries: DataFetchingEntry[] = [];

  for (const record of records) {
    const serverMatches = detectServerDataSources(record.facts);
    const clientMatches = detectClientDataSources(record.facts);

    const serverSources = Array.from(new Set(serverMatches.filter((match) => match.scope === 'server').map((match) => match.source))).sort();
    const clientSources = Array.from(new Set(clientMatches.filter((match) => match.scope === 'client').map((match) => match.source))).sort();

    const fetchCalls: FetchCallInsight[] = [];
    if (record.info.renderKind === 'server') {
      fetchCalls.push(...analyzeFetchCalls(record.facts, 'server'));
    } else {
      fetchCalls.push(...analyzeFetchCalls(record.facts, 'client'));
    }

    if (!serverSources.length && !clientSources.length && !fetchCalls.length) {
      continue;
    }

    dataFetchingEntries.push({
      target: {
        type: 'component',
        id: record.info.id,
        name: record.info.exportedName,
        file: record.info.file,
        renderKind: record.info.renderKind,
      },
      serverSources,
      clientSources,
      fetchCalls,
    });
  }

  return {
    components,
    graph: {
      nodes,
    },
    summary: runtimeSummary,
    dataFetchingEntries,
  } satisfies ComponentDiscoveryResult;
}

function collectHookCalls(modules: ScannedModule[]): HookCallSite[] {
  const rows: HookCallSite[] = [];
  for (const mod of modules) {
    for (const call of mod.facts.hookCalls) {
      rows.push({
        name: call.name,
        file: mod.relativePath,
        line: call.line,
        ...(call.component ? { component: call.component } : {}),
      });
    }
  }
  return rows.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.name.localeCompare(b.name) ||
      (a.component ?? '').localeCompare(b.component ?? ''),
  );
}

function collectDataFetches(modules: ScannedModule[]): DataFetchSite[] {
  const rows: DataFetchSite[] = [];
  for (const mod of modules) {
    for (const call of mod.facts.dataCalls) {
      rows.push({
        call: dataCallName(call.label),
        file: mod.relativePath,
        line: call.line,
        ...(call.method ? { method: call.method } : {}),
        ...(call.url !== undefined ? { url: call.url } : {}),
        ...(call.cache ? { cache: call.cache } : {}),
        ...(call.tags && call.tags.length > 0 ? { tags: call.tags } : {}),
      });
    }
  }
  return rows.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.call.localeCompare(b.call),
  );
}

function collectCacheFunctions(modules: ScannedModule[]): CacheFunctionSite[] {
  const rows: CacheFunctionSite[] = [];
  for (const mod of modules) {
    for (const fact of mod.facts.cacheFunctions) {
      const row: CacheFunctionSite = { file: mod.relativePath, line: fact.line };
      if (fact.name) row.name = fact.name;
      if (fact.directive) row.directive = fact.directive;
      if (fact.cacheLife.length > 0) row.cacheLife = fact.cacheLife.join(' · ');
      if (fact.cacheTag.length > 0) row.cacheTag = fact.cacheTag.join(', ');
      if (!row.directive && !row.cacheLife && !row.cacheTag) continue;
      rows.push(row);
    }
  }
  return rows.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || (a.name ?? '').localeCompare(b.name ?? '') || (a.directive ?? '').localeCompare(b.directive ?? ''),
  );
}

function discoverApiEndpoints(modules: ScannedModule[]): ApiEndpointInfo[] {
  const endpoints: ApiEndpointInfo[] = [];
  const byPath = new Map(modules.map((mod) => [mod.absolutePath, mod]));

  function followHandler(
    mod: ScannedModule,
    handler: ApiHandlerFact,
    visited = new Set<string>(),
  ): { handler: ApiHandlerFact; file: string }[] {
    const reference = handler.reexport;
    const key = `${mod.absolutePath}:${handler.line}:${handler.name}`;
    if (reference && !visited.has(key)) {
      visited.add(key);
      const targetPath = mod.importTargets?.get(reference.specifier);
      const target = targetPath ? byPath.get(targetPath) : undefined;
      if (target) {
        const matches = target.facts.apiHandlers.filter((entry) =>
          handler.kind === 'pages'
            ? reference.name === 'default' && entry.kind === 'pages'
            : entry.kind === 'http' && entry.name === reference.name);
        if (matches.length) {
          const inspected = matches.flatMap((entry) => followHandler(target, entry, visited))
            .filter((entry) => !entry.handler.inputsUnknown);
          if (inspected.length) return inspected;
        }
      }
    }
    return [{ handler, file: mod.relativePath }];
  }

  for (const mod of modules) {
    const runtime = mod.facts.literals.runtime;
    const described = mod.facts.description;
    const common = {
      file: mod.relativePath,
      ...(runtime ? { runtime } : {}),
      ...(described ? { description: described } : {}),
    };

    const pages = isPagesApiModule(mod.relativePath);
    if (pages || appRouteKind(mod.relativePath) === 'route') {
      const source = pages ? 'pages-api' : 'app-route';
      const routePath = pages ? routePathFromPagesFile(mod.relativePath) : routePathFromAppFile(mod.relativePath);
      const pathInputs = routeParamInputs(routePath);

      const handlers = mod.facts.apiHandlers.filter((handler) => handler.kind === (pages ? 'pages' : 'http'));
      const named = handlers.filter((handler) => handler.name);
      for (const origin of named.length ? named : handlers.slice(0, 1)) {
        for (const { handler, file } of followHandler(mod, origin)) {
          const methodName = pages ? handler.name : origin.name;
          const method = HTTP_METHOD_ORDER.find((candidate) => candidate === methodName);
          endpoints.push({
            ...common,
            id: method ? `${source}:${mod.relativePath}:${method}` : `${source}:${mod.relativePath}`,
            path: routePath,
            source,
            methods: method ? [method] : [],
            request: mergeRequest(pathInputs, handler.inputs),
            ...(method ? {} : { methodsUnknown: true as const }),
            ...(handler.inputsUnknown ? { inputsUnknown: true } : {}),
            ...(file !== mod.relativePath ? { requestSource: { file, line: handler.line } } : {}),
            ...(origin.line > 0 ? { line: origin.line } : {}),
          });
        }
      }
    }

    for (const handler of mod.facts.apiHandlers) {
      if (handler.kind !== 'action' || !handler.name) continue;
      endpoints.push({
        ...common,
        id: `server-action:${mod.relativePath}:${handler.name}:${handler.line}`,
        path: '',
        source: 'server-action',
        methods: [],
        action: handler.name,
        request: mergeRequest([], handler.inputs),
        ...(handler.line > 0 ? { line: handler.line } : {}),
      });
    }
  }

  return endpoints.sort((a, b) => {
    const label = (a.path || a.action || '').localeCompare(b.path || b.action || '');
    if (label !== 0) return label;
    const file = a.file.localeCompare(b.file);
    if (file !== 0) return file;
    const method = (a.methods[0] ?? '').localeCompare(b.methods[0] ?? '');
    if (method !== 0) return method;
    return (a.action ?? '').localeCompare(b.action ?? '');
  });
}

function collectDirectives(modules: ScannedModule[]): DirectiveHit[] {
  return modules
    .filter((mod) => mod.facts.directives.useClient || mod.facts.directives.useServer || mod.facts.directives.useCache)
    .map((mod) => ({
      file: mod.relativePath,
      useClient: mod.facts.directives.useClient,
      useServer: mod.facts.directives.useServer,
      useCache: mod.facts.directives.useCache,
    }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

export function collectEnvVariables(modules: ScannedModule[], clientModules: ReadonlySet<string>): EnvVariableInfo[] {
  const drafts: EnvVariableInfo[] = [];
  for (const mod of modules) {
    const side = envFileSide(mod.relativePath, clientModules.has(mod.absolutePath));
    for (const read of mod.facts.envReads) {
      drafts.push({
        name: read.name,
        file: mod.relativePath,
        line: read.line,
        side,
        exposed: side === 'client',
      });
    }
  }
  return publishEnvVariables(drafts);
}

export interface ProjectMetadata {
  pkg: PackageJson | null;
  assets: AssetSnapshot;
  nextConfig: NextConfigSummary;
  appLayoutTree?: AppLayoutNode;
}

export async function loadProjectMetadata(projectRoot: string, evaluateConfig = true): Promise<ProjectMetadata> {
  const [pkg, assets, nextConfig, appLayoutTree] = await Promise.all([
    readPackageJson(projectRoot),
    discoverAssets(projectRoot),
    analyzeNextConfig(projectRoot, evaluateConfig),
    buildAppLayoutTree(projectRoot),
  ]);
  return {
    pkg,
    assets,
    nextConfig,
    ...(appLayoutTree ? { appLayoutTree } : {}),
  };
}

/** A stylesheet that contains `url()`. */
export interface StyleSource {
  file: string;
  source: string;
}

export interface SnapshotBuildOptions {
  styles?: readonly StyleSource[];
  /**
   * Keep at most this many rendering routes per component graph node and set
   * `renderedByTotal`. The dashboard uses a cap because a shared component in a
   * large app can be rendered by hundreds of routes. `--json` keeps every route.
   */
  renderedByLimit?: number;
}

export function buildSnapshotFromModules(
  projectRoot: string,
  modules: ScannedModule[],
  metadata: ProjectMetadata,
  options: SnapshotBuildOptions = {},
): ProjectSnapshot {
  const appModules = modules.filter((module) => !module.workspacePackage);
  const clientModules = findClientModules(modules, isServerEntry);
  const componentResult = discoverComponents(modules, clientModules, options.renderedByLimit);
  const apiEndpoints = discoverApiEndpoints(modules);
  const middleware = discoverMiddleware(appModules);
  const { pkg, assets, nextConfig } = metadata;
  const nextVersion = declaredNextVersion(pkg);
  const routes = discoverRoutes(appModules, declaredNextMajor(nextVersion), nextConfig.cacheComponents === true, new Map(modules.map((mod) => [mod.absolutePath, mod])));
  const appLayoutTree = metadata.appLayoutTree;

  const projectName = pkg?.name ?? path.basename(projectRoot);
  const packageExtraction = extractPackages(pkg);
  const packageGraph = buildPackageGraph(
    projectName,
    packageExtraction.packages,
    packageUsesFromImports(
      modules.map((mod) => ({
        file: mod.relativePath,
        specifiers: mod.facts.imports.map((entry) => entry.specifier),
      })),
    ),
  );
  const dataFetchingEntries = buildDataFetchingEntries(routes, componentResult.dataFetchingEntries);
  const pages = buildPageInsights(routes, dataFetchingEntries, appLayoutTree);

  return {
    generatedAt: new Date().toISOString(),
    projectName,
    projectRoot,
    hasAppDir: routes.some((route) => route.segmentType === 'app'),
    hasPagesDir: routes.some((route) => route.segmentType === 'pages'),
    routes,
    components: componentResult.components.filter((item) => item.kind !== 'hook'),
    hooks: collectHookCalls(modules),
    apiEndpoints,
    componentGraph: componentResult.graph,
    ...(appLayoutTree ? { appLayoutTree } : {}),
    componentRuntimeSummary: componentResult.summary,
    packages: packageExtraction.packages,
    packageSummary: packageExtraction.summary,
    packageGraph,
    envVariables: collectEnvVariables(modules, clientModules),
    dataFetching: {
      entries: dataFetchingEntries,
      calls: collectDataFetches(modules),
      cacheFunctions: collectCacheFunctions(modules),
    },
    assets: attachAssetReferences(assets, modules, nextConfig.basePath, options.styles),
    middleware,
    ...(nextConfig.hasConfigFile ? { nextConfig } : {}),
    pages,
    directives: collectDirectives(modules),
    network: discoverNetwork(modules),
    ...(nextVersion ? { nextVersion } : {}),
  };
}

function discoverNetwork(modules: ScannedModule[]): NetworkSnapshot {
  const calls: NetworkCall[] = [];
  for (const mod of modules) {
    for (const call of mod.facts.outboundCalls) {
      calls.push({
        id: `${mod.relativePath}:${call.start}`,
        file: mod.relativePath,
        line: call.line,
        protocol: call.protocol,
        library: call.library,
        url: call.url,
        method: call.method,
        status: 'unavailable',
        timing: 'unavailable',
      });
    }
  }
  calls.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id));
  return { calls, runtime: 'unavailable' };
}

function categorizeAsset(ext: string): AssetCategory {
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (FONT_EXTENSIONS.has(ext)) return 'font';
  if (SCRIPT_EXTENSIONS.has(ext)) return 'script';
  if (STYLE_EXTENSIONS.has(ext)) return 'style';
  if (DATA_EXTENSIONS.has(ext)) return 'data';
  if (MEDIA_EXTENSIONS.has(ext)) return 'media';
  if (ICON_EXTENSIONS.has(ext)) return 'icon';
  return 'other';
}

function buildAssetSuggestions(info: { category: AssetCategory; size: number; path: string }): string[] {
  const suggestions: string[] = [];
  const sizeKb = info.size / 1024;

  if (info.category === 'image') {
    if (sizeKb > 500) {
      suggestions.push('Compress image or serve in modern formats');
    }
    if (info.path.endsWith('.png') || info.path.endsWith('.jpg')) {
      suggestions.push('Consider WebP/AVIF alternatives');
    }
  } else if (info.category === 'font') {
    if (sizeKb > 200) {
      suggestions.push('Subset font or use variable font');
    }
  } else if (info.category === 'script' || info.category === 'style') {
    if (sizeKb > 300) {
      suggestions.push('Minify or split for faster delivery');
    }
  } else if (info.category === 'data') {
    if (sizeKb > 150) {
      suggestions.push('Consider lazy loading large data files');
    }
  }

  return suggestions;
}

const EMBEDDED_PUBLIC_PATH = /\/(?:[A-Za-z0-9._~@%+-]+\/)*[A-Za-z0-9._~@%+-]+\.[A-Za-z0-9]{1,12}/g;
const STYLE_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/g;
const PUBLIC_PREFIXED_PATH = /(?:^|\/)public\/([^?\s"'`)<>]+)/g;

function normalizeBasePath(basePath: string | undefined): string {
  if (!basePath) return '';
  let value = basePath.trim();
  if (!value || value === '/') return '';
  if (!value.startsWith('/')) value = `/${value}`;
  if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
  return value === '/' ? '' : value;
}

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripQuery(value: string): string {
  const cut = value.search(/[?#]/);
  return cut === -1 ? value : value.slice(0, cut);
}

/** Drop `..` and absolute escapes so a literal cannot leave the public tree. */
function cleanPublicRelative(value: string): string | undefined {
  const decoded = decodePath(stripQuery(value).trim());
  if (!decoded || decoded.includes('\\') || decoded.includes('\0')) return undefined;
  const normalized = path.posix.normalize(decoded.replace(/^\/+/, ''));
  if (!normalized || normalized === '.' || normalized.startsWith('../') || normalized === '..' || normalized.startsWith('/')) {
    return undefined;
  }
  return normalized;
}

function lookupPublicFile(relative: string, files: Set<string>): string | undefined {
  const cleaned = cleanPublicRelative(relative);
  if (!cleaned || !files.has(cleaned)) return undefined;
  return cleaned;
}

function resolvePublicLiteral(raw: string, files: Set<string>, basePath: string, sourceFile: string): string | undefined {
  const value = raw.trim().replace(/\\/g, '/');
  if (!value || value.startsWith('//') || value.includes('${')) return undefined;

  if (value.startsWith('.')) {
    const joined = path.posix.normalize(path.posix.join(path.posix.dirname(sourceFile), stripQuery(value)));
    if (!joined.startsWith('public/')) return undefined;
    return lookupPublicFile(joined.slice('public/'.length), files);
  }

  const attempts = [value];
  if (basePath && (value === basePath || value.startsWith(`${basePath}/`))) {
    attempts.unshift(value.slice(basePath.length) || '/');
  }

  for (const attempt of attempts) {
    const prefixed = attempt.lastIndexOf('/public/');
    if (prefixed >= 0) {
      const hit = lookupPublicFile(attempt.slice(prefixed + '/public/'.length), files);
      if (hit) return hit;
      continue;
    }
    if (attempt.startsWith('public/')) {
      const hit = lookupPublicFile(attempt.slice('public/'.length), files);
      if (hit) return hit;
      continue;
    }
    if (attempt.startsWith('/')) {
      const hit = lookupPublicFile(attempt.slice(1), files);
      if (hit) return hit;
    }
  }
  return undefined;
}

function publicPathsInLiteral(literal: string, files: Set<string>, basePath: string, sourceFile: string): string[] {
  const found = new Set<string>();
  const add = (hit: string | undefined) => {
    if (hit) found.add(hit);
  };

  add(resolvePublicLiteral(literal.trim(), files, basePath, sourceFile));

  const prefixed = new RegExp(PUBLIC_PREFIXED_PATH.source, 'g');
  let prefixedMatch: RegExpExecArray | null;
  while ((prefixedMatch = prefixed.exec(literal))) {
    const raw = prefixedMatch[1];
    if (raw) add(lookupPublicFile(raw, files));
  }

  const embedded = new RegExp(EMBEDDED_PUBLIC_PATH.source, 'g');
  let embeddedMatch: RegExpExecArray | null;
  while ((embeddedMatch = embedded.exec(literal))) {
    const index = embeddedMatch.index;
    const prev = index > 0 ? literal[index - 1] : '';
    if (prev && /[A-Za-z0-9.@]/.test(prev)) continue;
    add(resolvePublicLiteral(embeddedMatch[0], files, basePath, sourceFile));
  }

  return Array.from(found);
}

export function attachAssetReferences(
  assets: AssetSnapshot,
  modules: ScannedModule[],
  basePath?: string,
  styles: readonly StyleSource[] = [],
): AssetSnapshot {
  const publicFiles = new Set(assets.files.map((file) => file.path));
  const byPath = new Map<string, AssetReference[]>();
  for (const file of assets.files) byPath.set(file.path, []);
  const root = normalizeBasePath(basePath);

  for (const mod of modules) {
    const seen = new Set<string>();
    const record = (literal: string, line: number) => {
      for (const hit of publicPathsInLiteral(literal, publicFiles, root, mod.relativePath)) {
        const key = `${hit}:${line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const list = byPath.get(hit);
        if (list) list.push({ file: mod.relativePath, line });
      }
    };

    for (const literal of mod.facts.assetLiterals) record(literal.value, literal.line);
  }

  for (const style of styles) {
    const seen = new Set<string>();
    const lineAt = indexSourceLines(style.source);
    for (const match of style.source.matchAll(STYLE_URL)) {
      const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
      if (!value || /^(?:data:|#)/.test(value)) continue;
      // A bare name in url() is relative to the stylesheet.
      const literal = /^(?:[./]|[a-z][a-z0-9+.-]*:)/i.test(value) ? value : `./${value}`;
      for (const hit of publicPathsInLiteral(literal, publicFiles, root, style.file)) {
        const line = lineAt(match.index);
        const key = `${hit}:${line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        byPath.get(hit)?.push({ file: style.file, line });
      }
    }
  }

  for (const list of byPath.values()) {
    list.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }

  return {
    ...assets,
    files: assets.files.map((file) => ({
      ...file,
      referencedBy: byPath.get(file.path) ?? [],
    })),
  };
}

const METADATA_STATIC_EXT: Record<AppMetadataKind, readonly string[]> = {
  icon: ['ico', 'jpg', 'jpeg', 'png', 'svg'],
  'apple-icon': ['jpg', 'jpeg', 'png'],
  'opengraph-image': ['jpg', 'jpeg', 'png', 'gif'],
  'twitter-image': ['jpg', 'jpeg', 'png', 'gif'],
  sitemap: ['xml'],
  robots: ['txt'],
  manifest: ['json', 'webmanifest'],
};

const METADATA_CODE_EXT: Record<AppMetadataKind, readonly string[]> = {
  icon: ['js', 'jsx', 'ts', 'tsx'],
  'apple-icon': ['js', 'jsx', 'ts', 'tsx'],
  'opengraph-image': ['js', 'jsx', 'ts', 'tsx'],
  'twitter-image': ['js', 'jsx', 'ts', 'tsx'],
  sitemap: ['js', 'ts'],
  robots: ['js', 'ts'],
  manifest: ['js', 'ts'],
};

function classifyAppMetadata(basename: string): { kind: AppMetadataKind; form: 'static' | 'code'; altFile: boolean } | null {
  const lower = basename.toLowerCase();
  if (lower === 'favicon.ico') return { kind: 'icon', form: 'static', altFile: false };
  const alt = /^(opengraph-image|twitter-image)\.alt\.txt$/.exec(lower);
  if (alt?.[1] === 'opengraph-image' || alt?.[1] === 'twitter-image') {
    return { kind: alt[1], form: 'static', altFile: true };
  }
  const match = /^(icon|apple-icon|opengraph-image|twitter-image|sitemap|robots|manifest)(\d+)?\.([a-z0-9]+)$/.exec(lower);
  const kind = match?.[1] as AppMetadataKind | undefined;
  const ext = match?.[3];
  if (!kind || !ext || !METADATA_STATIC_EXT[kind]) return null;
  if (METADATA_STATIC_EXT[kind].includes(ext)) return { kind, form: 'static', altFile: false };
  if (METADATA_CODE_EXT[kind].includes(ext)) return { kind, form: 'code', altFile: false };
  return null;
}

export function isAppMetadataFile(relativePath: string): boolean {
  return /^(?:src\/)?app\//.test(relativePath) && classifyAppMetadata(path.posix.basename(relativePath)) !== null;
}

async function discoverAppMetadata(projectRoot: string): Promise<AppMetadataFile[]> {
  const found: AppMetadataFile[] = [];
  for (const root of ['app', 'src/app']) {
    const dir = path.join(projectRoot, ...root.split('/'));
    if (!(await pathExists(dir))) continue;
    const matches = await glob('**/*', { cwd: dir, nodir: true, dot: false, absolute: true });
    for (const absolute of matches) {
      const relative = path.relative(projectRoot, absolute).split(path.sep).join('/');
      const classified = classifyAppMetadata(path.posix.basename(relative));
      if (!classified) continue;
      const item: AppMetadataFile = {
        file: relative,
        segment: routePathFromAppFile(relative),
        kind: classified.kind,
        form: classified.form,
      };
      if (classified.form === 'code') {
        try {
          const source = await fs.readFile(absolute, 'utf8');
          const code = readMetadataCode(absolute, source);
          if (code.generateImageMetadata) item.generateImageMetadata = true;
          if (code.generateSitemaps) item.generateSitemaps = true;
          if (code.size) item.size = code.size;
          if (code.contentType) item.contentType = code.contentType;
          if (code.alt) item.alt = code.alt;
        } catch {
          // The file name is still the metadata fact.
        }
      } else if (classified.altFile) {
        try {
          const text = await fs.readFile(absolute, 'utf8');
          if (!text.includes('\0')) {
            const alt = text.trim();
            if (alt && alt.length <= 2000) item.alt = alt;
          }
        } catch {
          // Keep the file when its alt text cannot be read.
        }
      }
      found.push(item);
    }
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.kind.localeCompare(b.kind));
}

async function readProjectRemotePatterns(projectRoot: string): Promise<RemotePattern[]> {
  const configPath = await findNextConfigFile(projectRoot);
  if (!configPath) return [];
  try {
    const source = await fs.readFile(configPath, 'utf8');
    return readNextConfigLiterals(configPath, source).remotePatterns;
  } catch {
    return [];
  }
}

export async function discoverAssets(projectRoot: string): Promise<AssetSnapshot> {
  const appMetadata = await discoverAppMetadata(projectRoot);
  const remotePatterns = await readProjectRemotePatterns(projectRoot);
  const publicDir = path.join(projectRoot, 'public');
  if (!(await pathExists(publicDir))) {
    return {
      files: [],
      summary: {
        totalFiles: 0,
        totalSize: 0,
        categories: [],
        metadataFiles: [],
      },
      appMetadata,
      remotePatterns,
    } satisfies AssetSnapshot;
  }

  const matches = await glob('**/*', {
    cwd: publicDir,
    nodir: true,
    dot: false,
    absolute: true,
  });

  const files: AssetInfo[] = [];
  const metadataFiles: string[] = [];
  let faviconPath: string | undefined;
  let manifestPath: string | undefined;

  for (const absoluteFile of matches) {
    let stats;
    try {
      stats = await fs.stat(absoluteFile);
    } catch {
      continue;
    }

    const relative = path.relative(publicDir, absoluteFile).replace(/\\/g, '/');
    const ext = path.extname(relative).toLowerCase();
    const category = categorizeAsset(ext);
    const suggestions = buildAssetSuggestions({ category, size: stats.size, path: relative });

    files.push({
      path: relative,
      size: stats.size,
      category,
      suggestions,
      referencedBy: [],
    });

    const normalizedName = relative.toLowerCase();
    if (!faviconPath && (normalizedName === 'favicon.ico' || normalizedName.startsWith('favicon.'))) {
      faviconPath = relative;
    }
    if (!manifestPath && (normalizedName === 'manifest.json' || normalizedName.endsWith('site.webmanifest'))) {
      manifestPath = relative;
    }
    if (['robots.txt', 'sitemap.xml', 'humans.txt', 'security.txt'].includes(normalizedName)) {
      metadataFiles.push(relative);
    }
  }

  const categoriesMap = new Map<AssetCategory, { count: number; size: number }>();
  let totalSize = 0;

  for (const file of files) {
    totalSize += file.size;
    if (!categoriesMap.has(file.category)) {
      categoriesMap.set(file.category, { count: 0, size: 0 });
    }
    const bucket = categoriesMap.get(file.category)!;
    bucket.count += 1;
    bucket.size += file.size;
  }

  const categories = Array.from(categoriesMap.entries())
    .map(([category, bucket]) => ({
      category,
      count: bucket.count,
      size: bucket.size,
    }))
    .sort((a, b) => b.size - a.size);

  const summary: AssetSummary = {
    totalFiles: files.length,
    totalSize,
    categories,
    ...(faviconPath ? { favicon: faviconPath } : {}),
    ...(manifestPath ? { manifest: manifestPath } : {}),
    metadataFiles,
  };

  return {
    files: files.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path)),
    summary,
    appMetadata,
    remotePatterns,
  } satisfies AssetSnapshot;
}

function buildDataFetchingEntries(routes: RouteInfo[], componentEntries: DataFetchingEntry[]): DataFetchingEntry[] {
  const entries: DataFetchingEntry[] = [...componentEntries];

  for (const route of routes) {
    const serverSources = route.dataFetching?.sources ?? [];
    const fetchCalls = route.dataFetching
      ? analyzeRouteFetchCalls(route.dataFetching)
      : [];

    if (!serverSources.length && !fetchCalls.length) {
      continue;
    }

    const target: DataFetchingEntry['target'] = {
      type: 'route',
      id: route.id,
      name: route.path,
      file: route.file,
      segmentType: route.segmentType,
      ...(route.dataFetching?.renderMode ? { renderMode: route.dataFetching.renderMode } : {}),
    };

    entries.push({
      target,
      serverSources,
      clientSources: [],
      fetchCalls,
    });
  }

  return entries;
}

function analyzeRouteFetchCalls(info: RouteDataFetchingInfo): FetchCallInsight[] {
  const calls: FetchCallInsight[] = [];
  let order = 0;
  if (info.sources.includes('getServerSideProps')) {
    calls.push({ id: `route-ssr-${order++}`, kind: 'unknown', scope: 'server', label: 'getServerSideProps', order: order - 1 });
  }
  if (info.sources.includes('getStaticProps')) {
    calls.push({ id: `route-gsp-${order++}`, kind: 'unknown', scope: 'server', label: 'getStaticProps', order: order - 1 });
  }
  if (info.sources.some((source) => source.startsWith('dynamic='))) {
    calls.push({ id: `route-dynamic-${order++}`, kind: 'unknown', scope: 'server', label: 'dynamic routing', order: order - 1 });
  }
  if (info.sources.some((source) => source.startsWith('fetchCache='))) {
    calls.push({ id: `route-fetchcache-${order++}`, kind: 'fetch', scope: 'server', label: 'fetch cache override', order: order - 1 });
  }
  if (info.sources.some((source) => source.startsWith('revalidate'))) {
    calls.push({ id: `route-revalidate-${order++}`, kind: 'unknown', scope: 'server', label: 'revalidate hint', order: order - 1 });
  }

  return calls;
}
