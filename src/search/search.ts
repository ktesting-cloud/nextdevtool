import path from 'node:path';
import { TEST_FILE } from '../analyzer/clientModules.js';
import type { ApiEndpointInfo, RouteInfo } from '../types.js';
import type { CodeIndex, IndexedFile, Origin, Reference } from './codeIndex.js';
import { UNNAMED_DEFAULT, type CodeScope, type Definition, type FactKind, type FactSite } from './fileIndex.js';
import { editDistance, pathFilter, readQuery, scoreFuzzy, scoreName, scoreText, type TextQuery } from './matching.js';
import type { Translations } from './translations.js';
import { canReach, fitPath, fitRoute, readRequestPath, readRoutePattern, sameRoute, type RequestPath } from './urls.js';

export const KINDS = ['definition', 'component', 'usage', 'type', 'import', 'text', 'string', 'comment',
  'hook', 'fetch', 'handler', 'route', 'env', 'cache', 'code'] as const;
export type Kind = typeof KINDS[number];

/** A request the caller can fix, such as a filter with no match. The message is shown as it is. */
export class SearchError extends Error {}

export interface SearchOptions {
  query?: string;
  kind?: Kind;
  in?: 'client' | 'server';
  route?: string;
  url?: string;
  inside?: string;
  path?: string;
  limit?: number;
  offset?: number;
}

export interface Hit {
  kind: Kind;
  file: IndexedFile;
  start: number;
  /** Short description, such as `component UserCard`. */
  label: string;
  scope?: CodeScope;
  score: number;
  /** Extra line under the code, such as the handler behind a request. */
  note?: string;
}

export interface SearchResult {
  hits: Hit[];
  total: number;
  counts: Partial<Record<Kind, number>>;
  /** Set when nothing matched as typed and the results are looser. */
  note?: string;
}

const WEIGHT: Record<Kind, number> = {
  definition: 20, component: 20, handler: 18, route: 18, text: 12, fetch: 12, hook: 10, env: 10, cache: 10,
  usage: 8, type: 4, string: 2, comment: 1, code: 1, import: 0,
};
const FACT_KIND: Record<FactKind, Kind> = { hook: 'hook', fetch: 'fetch', env: 'env', cache: 'cache' };
/** Scores that shortened names get. Better matches hide them. */
const FUZZY_MAX = 40;

export async function searchCode(index: CodeIndex, translations: Translations, options: SearchOptions): Promise<SearchResult> {
  const query = options.query?.trim() ? readQuery(options.query) : undefined;
  if (!query && !options.kind && !options.url && !options.inside) {
    throw new SearchError('Pass a query, or one of kind, url and inside.');
  }
  if (!query && options.kind === 'code') throw new SearchError('kind "code" needs a query.');

  const accepts = fileFilter(index, options);
  const insideName = options.inside?.replace(/^<|\/?>$|\(\)$/g, '').toLowerCase();
  const wantedUrl = options.url === undefined ? undefined : urlFilter(index, options.url);
  const wants = (kind: Kind) => options.kind ? options.kind === kind : wantedUrl ? kind === 'fetch' || kind === 'handler' || kind === 'route' : true;
  const hits: Hit[] = [];
  const add = (hit: Hit) => {
    if (insideName && !isInside(hit.scope, insideName)) return;
    const penalty = TEST_FILE.test(hit.file.appPath) ? 15 : 0;
    hits.push({ ...hit, score: hit.score + WEIGHT[hit.kind] - penalty });
  };

  const names = new Map<string, number>();
  const nameScore = (name: string) => {
    if (!query) return 100;
    let score = names.get(name);
    if (score === undefined) names.set(name, score = scoreName(query, name));
    return score;
  };
  const pathQuery = query && /^\/|^https?:/.test(query.raw) ? urlFilter(index, query.raw) : undefined;
  const fuzzy: Hit[] = [];

  for (const file of index.files.values()) {
    if (!accepts(file)) continue;
    if (wants('definition') || wants('component') || wants('type')) {
      for (const definition of file.definitions) {
        const kind: Kind = options.kind === 'component' ? 'component' : options.kind === 'type' ? 'type' : 'definition';
        if (options.kind === 'component' && definition.kind !== 'component') continue;
        if (options.kind === 'type' && definition.kind !== 'type') continue;
        const hit = definitionHit(file, definition, kind);
        // Among types, the declaration comes before its uses.
        const score = nameScore(definition.name) && nameScore(definition.name) - (definition.topLevel ? 0 : 12) + (kind === 'type' ? 16 : 0);
        if (score > 0) add({ ...hit, score });
        else if (query && definition.topLevel) {
          const loose = scoreFuzzy(query, definition.name);
          if (loose) fuzzy.push({ ...hit, score: loose });
        }
      }
    }
    if (!options.kind || ['usage', 'type', 'import', 'text', 'string', 'comment'].includes(options.kind)) {
      for (const token of file.tokens) {
        const kind = token.role;
        if (kind === 'definition' || !wants(kind)) continue;
        const written = kind === 'text' || kind === 'string' || kind === 'comment';
        const score = !query ? 50 : written ? scoreText(query, token.name) : nameScore(token.name);
        if (!score) continue;
        add({
          kind, file, start: token.start, score,
          label: written ? `${kind}${token.detail ? ` (${token.detail})` : ''}` : `${kind} ${tokenLabel(token.name, token.detail)}`,
          ...(token.scope ? { scope: token.scope } : {}),
        });
      }
    }
    for (const site of file.facts) {
      const kind = FACT_KIND[site.kind];
      if (options.kind ? options.kind !== kind : !wantedUrl && !pathQuery) continue;
      if (!wants(kind)) continue;
      let score = !query ? 50 : pathQuery ? 0 : Math.max(nameScore(site.name), scoreText(query, `${site.name} ${site.url ?? ''}`), site.scope ? scoreName(query, functionName(site.scope) ?? '') - 10 : 0);
      if (kind === 'fetch') {
        for (const filter of [wantedUrl, pathQuery]) {
          if (!filter) continue;
          const fit = site.url === undefined ? 0 : filter(site.url);
          score = fit && (filter === pathQuery || score) ? Math.max(score, fit) : 0;
          if (!score) break;
        }
      } else if (wantedUrl || pathQuery) continue;
      if (score <= 0) continue;
      add({ kind, file, start: site.start, score, label: factLabel(site), ...(site.scope ? { scope: site.scope } : {}) });
    }
  }

  if (wants('handler') && !insideName) {
    for (const endpoint of index.snapshot.apiEndpoints) {
      const file = index.byAppPath(endpoint.file);
      if (!file || !accepts(file)) continue;
      const score = endpointScore(endpoint, query, wantedUrl, pathQuery);
      if (score) add({ kind: 'handler', file, start: lineStart(file, endpoint.line ?? 1), label: endpointLabel(endpoint), score });
    }
  }
  if (wants('route') && !insideName && (options.kind || wantedUrl || pathQuery)) {
    for (const route of index.snapshot.routes) {
      const file = index.byAppPath(route.file);
      if (!file || route.kind === 'route' || route.kind === 'api' || !accepts(file)) continue;
      const own = wantedUrl ? wantedUrl(route.path) : 50;
      const score = own && (!query ? own : pathQuery ? pathQuery(route.path) : scoreText(query, route.path));
      if (score) add({ kind: 'route', file, start: 0, label: `${route.kind} ${route.path}`, score });
    }
  }

  let note: string | undefined;
  if (query && (options.kind === 'text' || !options.kind) && !wantedUrl) {
    for (const hit of await translationHits(index, translations, query)) {
      if (accepts(hit.file)) add(hit);
    }
  }
  const symbols = query !== undefined && /[^\p{L}\p{N}_$\s'’-]/u.test(query.raw) && !pathQuery;
  if (query && !wantedUrl && (options.kind === 'code' || (!options.kind && (symbols || !hits.length)))) {
    const taken = new Set(hits.map((hit) => `${hit.file.absolutePath}:${hit.file.lineAt(hit.start)}`));
    for (const hit of codeHits(index, query, accepts)) {
      if (!taken.has(`${hit.file.absolutePath}:${hit.file.lineAt(hit.start)}`)) add(hit);
    }
  }
  if (fuzzy.length && !hits.some((hit) => (hit.kind === 'definition' || hit.kind === 'component' || hit.kind === 'type') && hit.score > FUZZY_MAX + WEIGHT.definition)) {
    if (!hits.length) note = `Nothing is named "${query!.raw}". These names are close.`;
    fuzzy.forEach(add);
  }

  const unique = new Map<string, Hit>();
  for (const hit of hits) {
    // One result per line, for the best reason the line matched.
    const key = `${hit.file.absolutePath}\0${hit.file.lineAt(hit.start)}`;
    const other = unique.get(key);
    if (!other || other.score < hit.score) unique.set(key, hit);
  }
  const sorted = [...unique.values()].sort((a, b) => b.score - a.score || compareHits(a, b));
  const counts: Partial<Record<Kind, number>> = {};
  for (const hit of sorted) counts[hit.kind] = (counts[hit.kind] ?? 0) + 1;
  const offset = options.offset ?? 0;
  const page = sorted.slice(offset, offset + (options.limit ?? 20));
  for (const hit of page) if (hit.kind === 'fetch') attachHandler(index, hit);
  return { hits: page, total: sorted.length, counts, ...(note ? { note } : {}) };
}

function compareHits(a: Hit, b: Hit): number {
  return a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : a.start - b.start;
}

function definitionHit(file: IndexedFile, definition: Definition, kind: Kind = 'definition'): Omit<Hit, 'score'> {
  return {
    kind, file, start: definition.start,
    label: `${definition.topLevel ? '' : 'local '}${definition.kind} ${definition.name}`,
    ...(definition.scope ? { scope: definition.scope } : {}),
  };
}

function tokenLabel(name: string, detail: string | undefined): string {
  if (detail === 'element') return `<${name}>`;
  if (detail === 'call') return `${name}()`;
  return detail ? `${name} (${detail})` : name;
}

export function factLabel(site: FactSite): string {
  if (site.kind === 'hook') return `hook ${site.name}()`;
  if (site.kind === 'env') return `env ${site.name}`;
  if (site.kind === 'cache') return `cache ${site.name}`;
  return `request ${site.name}${site.url ? ` ${site.url}` : site.name.includes('Query') || site.name.includes('Mutation') ? '' : ' (URL built at runtime)'}`;
}

export function endpointLabel(endpoint: ApiEndpointInfo): string {
  if (endpoint.source === 'server-action') return `server action ${endpoint.action}`;
  return `handler ${endpoint.methods.join(', ') || 'any method'} ${endpoint.path}`;
}

function endpointScore(endpoint: ApiEndpointInfo, query: TextQuery | undefined, wanted: UrlTest | undefined, pathQuery: UrlTest | undefined): number {
  const own = wanted ? endpoint.path && wanted(endpoint.path) : 50;
  if (!own) return 0;
  if (!query) return own;
  if (pathQuery) return endpoint.path ? pathQuery(endpoint.path) : 0;
  return endpoint.action ? scoreName(query, endpoint.action) : scoreText(query, `${endpoint.methods.join(' ')} ${endpoint.path}`);
}

/** Nearest named function around a place. */
export function functionName(scope: CodeScope | undefined): string | undefined {
  for (let current = scope; current; current = current.parent) if (current.kind === 'function') return current.name;
  return undefined;
}

function isInside(scope: CodeScope | undefined, wanted: string): boolean {
  for (let current = scope; current; current = current.parent) {
    const name = current.name.toLowerCase();
    if (name === wanted || name.endsWith(`.${wanted}`)) return true;
  }
  return false;
}

export function lineStart(file: IndexedFile, line: number): number {
  let start = 0;
  for (let current = 1; current < line; current += 1) {
    const next = file.source.indexOf('\n', start);
    if (next === -1) break;
    start = next + 1;
  }
  return start;
}

type FileTest = (file: IndexedFile) => boolean;
type UrlTest = (url: string) => number;

function fileFilter(index: CodeIndex, options: SearchOptions): FileTest {
  const tests: FileTest[] = [];
  if (options.in) tests.push((file) => file.side === options.in);
  if (options.path) {
    const test = pathFilter(options.path);
    tests.push((file) => test(file.path) || test(file.appPath));
  }
  if (options.route) {
    const routes = routeFiles(index, options.route);
    tests.push((file) => index.routesOf(file.absolutePath).some((route) => routes.has(route)));
  }
  return (file) => tests.every((test) => test(file));
}

/** The page or handler at a path, with the layouts and other files that wrap it. */
export function routeFiles(index: CodeIndex, wanted: string): Set<RouteInfo> {
  const { routes } = index.snapshot;
  const pattern = readRoutePattern(wanted);
  const main = routes.filter((route) => route.kind === 'page' || route.kind === 'route' || route.kind === 'api');
  let found = main.filter((route) => sameRoute(readRoutePattern(route.path), pattern));
  if (!found.length) {
    const fits = main.map((route) => ({ route, fit: fitRoute(route.path, pattern) })).filter((item) => item.fit !== undefined);
    const best = Math.max(...fits.map((item) => item.fit!));
    found = fits.filter((item) => item.fit === best).map((item) => item.route);
  }
  if (!found.length) {
    const query = readQuery(wanted);
    const near = [...new Set(main.map((route) => route.path))]
      .map((route) => ({ route, hits: query.words.filter((word) => route.toLowerCase().includes(word)).length }))
      .filter((item) => item.hits).sort((a, b) => b.hits - a.hits || a.route.length - b.route.length).slice(0, 8);
    throw new SearchError(`No route matches ${wanted}.${near.length ? ` Similar routes:\n${near.map((item) => `  ${item.route}`).join('\n')}` : ' Search with kind "route" to list the routes.'}`);
  }
  const result = new Set(found);
  for (const page of found) {
    if (page.segmentType !== 'app' || page.kind !== 'page') continue;
    for (const route of routes) {
      if (route.segmentType !== 'app' || route.kind === 'page' || route.kind === 'route') continue;
      const folder = path.posix.dirname(route.file);
      if (page.file.startsWith(`${folder}/`)) result.add(route);
    }
  }
  return result;
}

/** Says so when a path is no route of its own and only fills in a parameter, which a mistyped path does too. */
export function dynamicMatchNote(index: CodeIndex, wanted: string): string | undefined {
  const main = [...routeFiles(index, wanted)].filter((route) => route.kind === 'page' || route.kind === 'route' || route.kind === 'api');
  const pattern = readRoutePattern(wanted);
  if (!main.length || main.some((route) => sameRoute(readRoutePattern(route.path), pattern))) return undefined;
  const text = `/${pattern.join('/')}`;
  const near = [...new Set(index.snapshot.routes.filter((route) => route.kind === 'page' || route.kind === 'route' || route.kind === 'api').map((route) => route.path))]
    .map((route) => ({ route, distance: editDistance(text.toLowerCase(), route.toLowerCase()) }))
    .filter((item) => item.distance <= Math.max(1, Math.min(3, Math.floor(text.length / 4))))
    .sort((a, b) => a.distance - b.distance).slice(0, 5);
  return `! No route is written as ${text}. It only matches ${[...new Set(main.map((route) => route.path))].join(', ')} through a parameter.${near.length ? ` Did you mean ${near.map((item) => item.route).join(', ')}?` : ''}`;
}

/** 0 when a URL does not fall under the wanted path. */
function urlFilter(index: CodeIndex, wanted: string): UrlTest {
  const basePath = index.snapshot.nextConfig?.basePath;
  const target = wanted.startsWith('/') || wanted.includes('://') ? readRequestPath(wanted, basePath) : undefined;
  const text = wanted.toLowerCase();
  if (!target) return (url) => url.toLowerCase().includes(text) ? 65 : 0;
  const segments = readRoutePattern(`/${target.segments.join('/')}`);
  return (url) => {
    const own = readRequestPath(url, basePath);
    if (!own || own.host !== target.host) return 0;
    const fit = fitPath(segments, own.segments);
    // `/` names one page. Everything is below it.
    if (!segments.length && fit === 'below') return 0;
    return fit === 'exact' ? 90 : fit === 'below' ? 60 : 0;
  };
}

function* codeHits(index: CodeIndex, query: TextQuery, accepts: FileTest): Generator<Hit> {
  for (const file of index.files.values()) {
    if (!accepts(file)) continue;
    const lower = file.source.toLowerCase();
    // Lower-casing can change the length of a few letters, which would shift every position after them.
    const text = lower.length === file.source.length ? lower : file.source;
    const wanted = text === lower ? query.lower : query.raw;
    let at = text.indexOf(wanted);
    while (at !== -1) {
      const scope = scopeAt(file, at);
      yield { kind: 'code', file, start: at, label: 'code', score: 60, ...(scope ? { scope } : {}) };
      const next = file.source.indexOf('\n', at);
      at = next === -1 ? -1 : text.indexOf(wanted, next);
    }
  }
}

/** Innermost scope around a position, read from the nearest token before it. */
function scopeAt(file: IndexedFile, position: number): CodeScope | undefined {
  let low = 0;
  let high = file.tokens.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (file.tokens[middle]!.start <= position) low = middle + 1;
    else high = middle;
  }
  for (const token of [file.tokens[low - 1], file.tokens[low]]) {
    for (let scope = token?.scope; scope; scope = scope.parent) {
      if (scope.start <= position && scope.end > position) return scope;
    }
  }
  return undefined;
}

/** Find where the code asks for a translation whose message fits the query. */
async function translationHits(index: CodeIndex, translations: Translations, query: TextQuery): Promise<Hit[]> {
  const matches = await translations.find(query);
  if (!matches.length) return [];
  const byLast = new Map<string, typeof matches>();
  for (const match of matches) {
    const last = match.key.split('.').pop()!;
    const list = byLast.get(last);
    if (list) list.push(match);
    else byLast.set(last, [match]);
  }
  const hits: Hit[] = [];
  for (const file of index.files.values()) {
    const candidates = file.tokens.filter((token) => token.callee !== undefined && byLast.has(token.name.split(/[.:]/).pop()!));
    if (!candidates.length) continue;
    const namespaces = file.tokens.filter((token) => token.callee && /^(?:useTranslations?|getTranslations?|useScopedI18n|getScopedI18n)$/.test(token.callee)).map((token) => token.name);
    for (const token of candidates) {
      if (namespaces.includes(token.name) && /ranslation|I18n/.test(token.callee!)) continue;
      const match = byLast.get(token.name.split(/[.:]/).pop()!)!.find(({ key, namespace }) =>
        namespaces.some((prefix) => key === `${prefix}.${token.name}`) ||
        token.name === `${namespace}:${key}` ||
        (key === token.name && (key.includes('.') || /^(?:t|i18n|translate|formatMessage)(?:\.|$)|\.t$/.test(token.callee!)) && !namespaces.some((prefix) => prefix !== namespace)));
      if (!match) continue;
      hits.push({
        kind: 'text', file, start: token.start, label: `text through ${token.callee}('${token.name}')`, score: match.score,
        note: `"${match.value}" is ${match.key} in ${path.relative(index.projectRoot, match.file).split(path.sep).join('/')}`,
        ...(token.scope ? { scope: token.scope } : {}),
      });
    }
  }
  return hits;
}

/** Handlers in this app that would answer a request. */
export function handlersFor(index: CodeIndex, request: RequestPath | undefined): ApiEndpointInfo[] {
  if (!request || request.host) return [];
  let best = -1;
  let found: ApiEndpointInfo[] = [];
  for (const endpoint of index.snapshot.apiEndpoints) {
    if (!endpoint.path) continue;
    const fit = fitRoute(endpoint.path, request.segments);
    if (fit === undefined || fit < best) continue;
    if (fit > best) found = [];
    best = fit;
    found.push(endpoint);
  }
  return found;
}

/** The handler behind a request, as `file:line`, or undefined when none in this app answers it. */
export function handlerPlace(index: CodeIndex, site: FactSite): string | undefined {
  if (!site.url) return undefined;
  const handlers = handlersFor(index, readRequestPath(site.url, index.snapshot.nextConfig?.basePath));
  if (!handlers.length) return undefined;
  // SWR reads data, so a request without a method is a GET when the route has one.
  const reads = !site.method && site.name.startsWith('useSWR') && handlers.some((item) => item.methods.includes('GET'));
  const method = reads ? 'GET' : site.method;
  const own = handlers.filter((item) => !method || !item.methods.length || item.methods.some((name) => name === method));
  const shown = own.length ? own : handlers.slice(0, 1);
  return `${shown.map((item) => describeEndpointPlace(index, item)).join(', ')}${own.length ? '' : ` has no ${site.method} handler`}`;
}

function siteAt(hit: Hit): FactSite | undefined {
  return hit.file.facts.find((site) => site.kind === 'fetch' && site.start === hit.start);
}

function attachHandler(index: CodeIndex, hit: Hit): void {
  const site = siteAt(hit);
  const place = site && handlerPlace(index, site);
  if (place) hit.note = `→ ${place}`;
}

export function describeEndpointPlace(index: CodeIndex, endpoint: ApiEndpointInfo): string {
  const file = index.byAppPath(endpoint.requestSource?.file ?? endpoint.file);
  return `${file?.path ?? endpoint.file}:${endpoint.requestSource?.line ?? endpoint.line ?? 1}`;
}

export interface ApiTrace {
  handlers: ApiEndpointInfo[];
  callers: { hit: Hit; site: FactSite; missingMethod: boolean }[];
  /** Requests to the same handlers under a path other than the one asked for. */
  elsewhere: number;
}

/** Handlers at an API path, and every request in the app that reaches them. */
export function traceApi(index: CodeIndex, url: string): ApiTrace {
  const basePath = index.snapshot.nextConfig?.basePath;
  const request = readRequestPath(url, basePath);
  if (!request || !request.segments.length) throw new SearchError('Pass a path that starts with "/", such as /api/users or /api/users/[id].');
  const pattern = readRoutePattern(`/${request.segments.join('/')}`);
  let handlers = index.snapshot.apiEndpoints.filter((item) => item.path && sameRoute(readRoutePattern(item.path), pattern));
  if (!handlers.length) handlers = handlersFor(index, request);
  const paths = new Set(handlers.map((item) => item.path));
  const fits = handlers.length ? undefined : urlFilter(index, url);
  const callers: ApiTrace['callers'] = [];
  let elsewhere = 0;
  for (const file of index.files.values()) {
    for (const site of file.facts) {
      if (site.kind !== 'fetch' || !site.url) continue;
      const reached = handlersFor(index, readRequestPath(site.url, basePath));
      if (fits ? !fits(site.url) : !reached.some((item) => paths.has(item.path))) continue;
      if (!fits && !canReach(pattern, readRequestPath(site.url, basePath)!.segments)) {
        elsewhere += 1;
        continue;
      }
      const missingMethod = Boolean(site.method) && handlers.length > 0 &&
        handlers.every((item) => item.methods.length > 0 && !item.methods.some((method) => method === site.method));
      callers.push({
        site, missingMethod,
        hit: { kind: 'fetch', file, start: site.start, label: factLabel(site), score: 0, ...(site.scope ? { scope: site.scope } : {}) },
      });
    }
  }
  callers.sort((a, b) => compareHits(a.hit, b.hit));
  return { handlers, callers, elsewhere };
}

export interface SymbolPlace {
  file: IndexedFile;
  definition: Definition;
}

/** Declarations with exactly this name. Top-level ones win over names declared inside functions. */
export function findDefinitions(index: CodeIndex, name: string, file?: string): SymbolPlace[] {
  const test = file ? pathFilter(file) : undefined;
  const files = [...index.files.values()].filter((item) => !test || item.absolutePath === file || test(item.path) || test(item.appPath));
  if (file && !files.length) throw new SearchError(`No scanned file matches ${file}.`);
  const exact = files.filter((item) => item.path === file || item.appPath === file || item.absolutePath === file);
  const all = (exact.length ? exact : files).flatMap((item) => item.definitions.filter((definition) => definition.name === name && !isLazyAlias(index, item, definition)).map((definition) => ({ file: item, definition })));
  const top = all.filter((item) => item.definition.topLevel);
  return (top.length ? top : all).sort((a, b) => a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : a.definition.start - b.definition.start);
}

/** `const Chart = dynamic(() => import('./chart'))` is another name for the component in that file. */
function isLazyAlias(index: CodeIndex, file: IndexedFile, definition: Definition): boolean {
  if (!definition.topLevel) return false;
  const binding = file.imports.find((item) => item.local === definition.name);
  return binding !== undefined && index.target(file.absolutePath, binding.specifier) !== undefined;
}

export function originOf({ file, definition }: SymbolPlace): Origin {
  return { file: file.absolutePath, local: definition.unnamed ? UNNAMED_DEFAULT : definition.name };
}

/** Uses of a declaration. A name declared inside a function is only looked up inside that function. */
export function referencesTo(index: CodeIndex, place: SymbolPlace): Reference[] {
  const { file, definition } = place;
  if (definition.topLevel) return index.references(originOf(place));
  if (definition.member) {
    return [...index.files.values()].flatMap((item) => item.tokens
      .filter((token) => token.binding === 'member' && token.name === definition.name && !(item === file && token.start === definition.start))
      .map((token) => ({ file: item, token })));
  }
  const around = definition.scope;
  return file.tokens
    .filter((token) => token.binding === 'local' && token.name === definition.name && token.start !== definition.start &&
      (!around || (token.start >= around.start && token.start < around.end)))
    .map((token) => ({ file, token }));
}

/** Uses of a name that comes from a package, by the package it is imported from. */
export function packageReferences(index: CodeIndex, name: string): Map<string, Reference[]> {
  const found = new Map<string, Reference[]>();
  for (const file of index.files.values()) {
    for (const binding of file.imports) {
      if (binding.imported !== name && !(binding.local === name && (binding.imported === 'default' || binding.imported === '*'))) continue;
      if (index.target(file.absolutePath, binding.specifier)) continue;
      const list = found.get(binding.specifier) ?? [];
      for (const token of file.tokens) {
        if (token.role === 'import' ? token.start === binding.start : token.binding === 'module' && token.name === binding.local) list.push({ file, token });
      }
      found.set(binding.specifier, list);
    }
  }
  return found;
}
