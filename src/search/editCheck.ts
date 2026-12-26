import { createHash } from 'node:crypto';
import type { RouteInfo } from '../types.js';
import { hashDeclarations } from './changedCode.js';
import type { CodeIndex, IndexedFile } from './codeIndex.js';
import { describeEndpointPlace, factLabel, functionName, handlerPlace, handlersFor } from './search.js';
import { readRequestPath } from './urls.js';

/** What `checkEdit` compares later. It holds plain values, because the index changes in place. */
export interface Baseline {
  /** A hash of each file's source. */
  sources: Map<string, string>;
  /** Hashes of the declarations in each file. */
  declarations: Map<string, Map<string, string>>;
  sides: Map<string, IndexedFile['side']>;
  pages: Map<string, RouteInfo[]>;
  /** Methods by API path. */
  handlers: Map<string, { place: string; methods: string[] }>;
  /** Where each request is made, and the API paths that answer it. */
  requests: Map<string, { place: string; paths: string[] }>;
  problems: Map<string, Problem>;
}

interface Problem { place: string; text: string }

export interface EditCheck {
  changed: string[];
  added: string[];
  removed: string[];
  warnings: Problem[];
  notes: string[];
  /** Problems that were there before the edit. */
  older: number;
}

/** Set by Next.js or the host, and not secret. */
const OPEN_ENV = /^(?:NEXT_PUBLIC_.*|NODE_ENV|NEXT_RUNTIME|CI|PORT|TZ|VERCEL|VERCEL_(?:ENV|URL|REGION|TARGET_ENV|BRANCH_URL|PROJECT_PRODUCTION_URL|GIT_\w+))$/;
const SECRET_NAME = /SECRET|PASSWORD|PRIVATE_KEY|SERVICE_ROLE/;
/** The value itself follows, so it is not tested, compared or passed to a function. */
const VALUE_BEFORE = /(?:[{:?]|\?\?|\|\|)\s*$/;
const API_FILE = /(?:^|\/)(?:route\.[cm]?[jt]sx?$|pages\/api\/)/;
const TEST_AFTER = /^!?\s*(?:[=!]==?|&&|\?(?!\?)|\)|\.)/;

export function takeBaseline(index: CodeIndex): Baseline {
  const files = [...index.files.values()];
  const pages = new Map<string, RouteInfo[]>();
  for (const route of index.snapshot.routes) {
    if (route.kind === 'page') pages.set(route.path, [...pages.get(route.path) ?? [], route]);
  }
  const handlers: Baseline['handlers'] = new Map();
  for (const endpoint of index.snapshot.apiEndpoints) {
    if (!endpoint.path) continue;
    const known = handlers.get(endpoint.path);
    handlers.set(endpoint.path, {
      place: known?.place ?? describeEndpointPlace(index, endpoint),
      methods: [...known?.methods ?? [], ...endpoint.methods],
    });
  }
  const requests: Baseline['requests'] = new Map();
  for (const file of files) {
    for (const site of file.facts) {
      if (site.kind !== 'fetch' || !site.url || site.forwards) continue;
      const paths = handlersFor(index, readRequestPath(site.url, index.snapshot.nextConfig?.basePath)).map((endpoint) => endpoint.path);
      if (paths.length) requests.set(`${file.path}\0${factLabel(site)}`, { place: `${file.path}:${file.lineAt(site.start)}`, paths });
    }
  }
  return {
    sources: new Map(files.map((file) => [file.path, hash(file.source)])),
    declarations: new Map(files.map((file) => [file.path, hashDeclarations(file)])),
    sides: new Map(files.map((file) => [file.path, file.side])),
    pages, handlers, requests,
    problems: new Map(files.flatMap((file) => findProblems(index, file))),
  };
}

/** Git can store other line endings than the ones on disk. */
function hash(source: string): string {
  return createHash('sha1').update(source.replace(/\r\n/g, '\n')).digest('base64');
}

/** Compare the project with an earlier state of it. Files in `skip` are left out. */
export function checkEdit(index: CodeIndex, before: Baseline, skip: ReadonlySet<string> = new Set()): EditCheck {
  const now = takeBaseline(index);
  for (const file of skip) {
    now.sources.delete(file);
    for (const key of now.problems.keys()) if (key.startsWith(`${file}\0`)) now.problems.delete(key);
  }
  const result: EditCheck = { changed: [], added: [], removed: [], warnings: [], notes: [], older: 0 };
  for (const [file, source] of now.sources) {
    const old = before.sources.get(file);
    if (old === undefined) result.added.push(file);
    else if (old !== source) result.changed.push(file);
  }
  for (const file of before.sources.keys()) if (!now.sources.has(file)) result.removed.push(file);
  // A file that does not parse seems to export and call nothing, so what it makes of its routes is unknown.
  const broken = [...index.files.values()].filter((file) => file.syntaxError);
  const unsure = new Set(broken.flatMap((file) => index.routesOf(file.absolutePath)));
  const unread = (place: string) => broken.some((file) => place.startsWith(`${file.path}:`));
  const handlersUnknown = broken.some((file) => API_FILE.test(file.appPath));
  const shown = (route: RouteInfo) => index.byAppPath(route.file)?.path ?? route.file;

  for (const [key, problem] of now.problems) {
    if (before.problems.has(key)) result.older += 1;
    else if (handlersUnknown && key.includes('\0request ')) continue;
    else result.warnings.push(problem);
  }
  for (const [url, routes] of before.pages) {
    const current = now.pages.get(url);
    if (!current) {
      result.warnings.push({ place: shown(routes[0]!), text: `page ${url} is gone` });
      continue;
    }
    for (const route of current) {
      const old = routes.find((item) => item.file === route.file) ?? (routes.length === 1 && current.length === 1 ? routes[0] : undefined);
      const from = old?.dataFetching?.renderMode;
      const to = route.dataFetching?.renderMode;
      if (!from || !to || from === to || unsure.has(route)) continue;
      const reason = route.dataFetching?.reason ?? route.dataFetching?.sources.filter((source) => !old?.dataFetching?.sources.includes(source)).join(', ');
      const cached = (mode: string) => mode === 'static' || mode === 'isr';
      if (cached(from) && !cached(to)) {
        result.warnings.push({ place: shown(route), text: `page ${url} was ${from} and now renders on each request${reason ? `\n    ${reason}` : ''}` });
      } else result.notes.push(`page ${url} was ${from} and is now ${to}`);
    }
  }
  for (const [url, { place, methods }] of before.handlers) {
    const current = now.handlers.get(url);
    if (unread(current?.place ?? place)) continue;
    if (!current) {
      // Another route such as /api/tags/[id] may answer these requests now, which is rarely what they need.
      const callers = [...now.requests].filter(([key]) => before.requests.get(key)?.paths.includes(url)).map(([, request]) => request.place);
      const listed = `${callers.slice(0, 5).join(', ')}${callers.length > 5 ? ` and ${callers.length - 5} more` : ''}`;
      result.warnings.push({ place, text: `API route ${url} is gone${callers.length ? `\n    still requested from ${listed}` : ''}` });
    }
    else if (current.methods.length) {
      const lost = methods.filter((method) => !current.methods.includes(method));
      if (lost.length) result.warnings.push({ place: current.place, text: `API route ${url} no longer handles ${lost.join(', ')}` });
    }
  }
  for (const [url, routes] of now.pages) if (!before.pages.has(url)) result.notes.push(`new page ${url}${routes[0]!.dataFetching ? `, ${routes[0]!.dataFetching.renderMode}` : ''}`);
  for (const url of now.handlers.keys()) if (!before.handlers.has(url)) result.notes.push(`new API route ${url}`);
  for (const [file, side] of now.sides) {
    const old = before.sides.get(file);
    if (old && old !== side && (!broken.length || result.changed.includes(file))) result.notes.push(`${file} now runs ${side === 'client' ? 'in the browser' : 'on the server'}`);
  }
  return result;
}

/** Problems in one file, with a key that stays the same when lines move. */
function findProblems(index: CodeIndex, file: IndexedFile): [string, Problem][] {
  const found: [string, Problem][] = [];
  const add = (start: number, key: string, text: string) => {
    found.push([`${file.path}\0${key}`, { place: `${file.path}:${file.lineAt(start)}`, text }]);
  };
  if (file.syntaxError) {
    add(file.syntaxError.start, 'syntax', `syntax error, so results for this file are not reliable: ${file.syntaxError.message}`);
  }
  for (const site of file.facts) {
    if (site.kind === 'env') {
      const { name } = site;
      if (name.startsWith('NEXT_PUBLIC_') && SECRET_NAME.test(name)) {
        add(site.start, `public ${name}`, `${name} is sent to the browser because of its NEXT_PUBLIC_ prefix, and its name sounds secret`);
      }
      if (OPEN_ENV.test(name)) continue;
      if (file.side === 'client') {
        add(site.start, `client ${name}`, `${name} is read in browser code. It is undefined there, or public if next.config lists it under env`);
      } else if (reachesMarkup(file, site.start, site.scope?.kind === 'element')) {
        add(site.start, `markup ${name} ${site.scope!.name}`, `${name} is written into <${site.scope!.name}>, so its value can reach the browser`);
      }
    } else if (site.kind === 'fetch' && site.url && !site.forwards) {
      const request = readRequestPath(site.url, index.snapshot.nextConfig?.basePath);
      if (request?.host || request?.segments[0] !== 'api') continue;
      const handler = handlerPlace(index, site);
      const around = functionName(site.scope);
      const label = `${factLabel(site).replace(/^request /, '')}${around ? ` in ${around}` : ''}`;
      if (!handlersFor(index, request).length) add(site.start, `request ${label}`, `${label} has no handler in this app. A rewrite or another service may answer it`);
      else if (handler?.endsWith(' handler')) add(site.start, `request ${label}`, `${label} → ${handler}`);
    }
  }
  return found;
}

/** An env read whose value goes straight into an element of a server component, as a prop or as text. */
function reachesMarkup(file: IndexedFile, start: number, inElement: boolean): boolean {
  if (!inElement) return false;
  const before = /^([^]*?)process\s*\??\.\s*env\s*(?:\??\.\s*|(?:\?\.)?\[\s*['"`])$/.exec(file.source.slice(Math.max(0, start - 80), start))?.[1];
  const after = /^\w+(?:['"`]\s*\])?([^]*)$/.exec(file.source.slice(start, start + 120))?.[1];
  return before !== undefined && after !== undefined && VALUE_BEFORE.test(before) && !TEST_AFTER.test(after);
}
