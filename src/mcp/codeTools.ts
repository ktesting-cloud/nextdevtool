import path from 'node:path';
import { TEST_FILE } from '../analyzer/clientModules.js';
import { discoverWorkspace, selectWorkspaceApp, type Workspace, type WorkspacePackage } from '../analyzer/workspace.js';
import { CodeIndex, type IndexedFile, type Reference } from '../search/codeIndex.js';
import { checkEdit, takeBaseline, type Baseline } from '../search/editCheck.js';
import type { CodeScope, Definition, Token } from '../search/fileIndex.js';
import { findCommit, GitError, ignoredFiles, scanCommit } from '../search/gitBaseline.js';
import { findImpact, type Dependent } from '../search/impact.js';
import { describeRoute, type RouteUse } from '../search/routeContext.js';
import {
  describeEndpointPlace, dynamicMatchNote, endpointLabel, factLabel, findDefinitions, functionName, handlerPlace, KINDS, lineStart, packageReferences, referencesTo,
  SearchError, searchCode, traceApi, type Hit, type SearchOptions, type SymbolPlace,
} from '../search/search.js';
import { Translations } from '../search/translations.js';
import { maskSecrets } from './secrets.js';
import type { McpTool } from './stdio.js';

const MAX_LIMIT = 100;
const MAX_LINE = 160;
const MAX_SOURCE_LINES = 200;
/** Rows per section of a route's context. */
const MAX_CONTEXT_ROWS = 25;
/** Env names in a route's context. They share one line. */
const MAX_ENV_NAMES = 40;
/** Longest line of source that read_symbol prints. */
const MAX_SOURCE_LINE = 500;
/** Longest answer of any tool. Agents cut or refuse much longer ones. */
const MAX_ANSWER = 30_000;
const MOCK_FILE = /(?:^|[/._-])mocks?(?:[/._-]|$)|(?:^|\/)tests?\//i;
const IMPACT_LISTS = ['pages', 'layouts', 'api', 'components', 'other', 'tests'] as const;

const limit = { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: 'How many results to return. Default 20.' };
const offset = { type: 'integer', minimum: 0, description: 'Results to skip, to read the next page.' };

export const INSTRUCTIONS = 'Search the source of this Next.js app by meaning. Results give a file and line, so read_symbol or a short read of the file is enough after a search. ' +
  'It covers the app and the workspace packages it imports, not node_modules. Files changed on disk are picked up on the next call. No dev server is needed. ' +
  '[masked] stands for a credential written in the source, so read the file itself before you edit that line.';

const app = { type: 'string', description: 'Next.js app to use, by package name or folder such as apps/web. Needed only when the workspace has several.' };

const APP_TOOLS: readonly McpTool[] = [
  {
    name: 'search_code',
    title: 'Search code',
    description: 'Find names, on-screen text, hooks, requests, API handlers, env reads or any line of code. Results are sorted by what they are: definitions first, then uses, text, types, strings and comments. ' +
      'Partial and shortened names work ("usr card" finds UserCard). Text from translation files leads to the t() call that shows it. Filters combine, and the query can be left out when kind, url or inside is set. ' +
      'Examples: {"query":"Save changes","kind":"text"}; {"kind":"fetch","url":"/api/users","in":"client"}; {"kind":"hook","query":"useEffect","route":"/dashboard"}; {"kind":"fetch","inside":"useEffect"}.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A name, words, screen text, a path such as /api/users, or a piece of code.' },
        kind: {
          type: 'string',
          enum: [...KINDS],
          description: 'definition: any declaration. component: component declarations. usage: calls, elements and other uses. type: type declarations and uses. text: text people see on screen. ' +
            'string: other strings. hook: hook calls. fetch: requests (fetch, axios, ky, SWR, React Query, WebSocket). handler: route handlers and server actions. route: pages and layouts. ' +
            'env: process.env reads. cache: "use cache", cacheLife and cacheTag. code: literal text on any line.',
        },
        in: { type: 'string', enum: ['client', 'server'], description: 'Only files that run in the browser, or only files that run on the server.' },
        route: { type: 'string', description: 'Only code that this page or handler uses, layouts included. For example /dashboard or /users/[id].' },
        url: { type: 'string', description: 'Only requests, handlers and pages at or below this URL path. A host such as api.stripe.com also works.' },
        inside: { type: 'string', description: 'Only code inside a function, a call or an element with this name, such as useEffect, UserCard or Dialog.' },
        path: { type: 'string', description: 'Only files whose path contains this text or fits this glob, such as components/ or **/*.test.ts.' },
        limit,
        offset,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'find_references',
    title: 'Find references',
    description: 'List every use of a component, function, hook, type or variable across files. Follows imports, so uses under another name, through index files and through next/dynamic are included, and other things with the same name are not. Also works for names from packages, such as useRouter.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact name.' },
        file: { type: 'string', description: 'File that declares it. Needed when more than one file declares the name.' },
        limit,
        offset,
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'trace_api',
    title: 'Trace an API path',
    description: 'Show the handlers behind an API path and every place in the app that calls it, including URLs built with a template such as `/api/users/${id}` and calls through the project\'s own API client.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'A path such as /api/users/123 or /api/users/[id].' },
        limit,
        offset,
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'route_context',
    title: 'Describe a route',
    description: 'Get what one page or API route is made of in a single short answer: its files and layouts, how it renders, the components it shows, its requests with the handlers behind them, server actions, cached functions and env variables. Use it first when asked to change a page.',
    inputSchema: {
      type: 'object',
      properties: {
        route: { type: 'string', description: 'A path such as /dashboard, /users/[id] or /api/users.' },
      },
      required: ['route'],
      additionalProperties: false,
    },
  },
  {
    name: 'change_impact',
    title: 'See what a change affects',
    description: 'Before editing a component, function, hook, type or file, list what depends on it, directly and through other code: components, pages, layouts, API routes and tests. ' +
      'Each row gives the line that uses it and what it is reached through. Pass a name, a file, or both.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact name.' },
        file: { type: 'string', description: 'File that declares it. Alone, it covers everything the file declares.' },
        list: { type: 'string', enum: [...IMPACT_LISTS], description: 'Return only this list, to page through a long one with limit and offset.' },
        limit: { ...limit, description: 'Rows to return from the list. Default 25.' },
        offset: { ...offset, description: 'Rows of the list to skip.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'check_edit',
    title: 'Check an edit',
    description: 'After editing, compare the source with the last git commit, uncommitted and new files included. Warns when a page or API route is gone, a static page now renders on each request, ' +
      'an env variable that is not public can reach the browser, a request has no handler, or a file has a syntax error. It reads source only, so still run the type check, tests and build.',
    inputSchema: {
      type: 'object',
      properties: {
        against: { type: 'string', description: 'What to compare with: a git commit or branch such as HEAD, HEAD~1 or main, or "checkpoint". Default: the last checkpoint you set, or else HEAD. Outside git, the state when this server started.' },
        checkpoint: { type: 'boolean', description: 'After this check, remember the project as it is now, to compare later edits with it. Set one before you start when there is uncommitted work that is not yours. It is lost when the server restarts.' },
        limit: { ...limit, description: 'Warnings to return. Default 25.' },
        offset: { ...offset, description: 'Warnings to skip.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_symbol',
    title: 'Read one symbol',
    description: `Return the source of one function, component, type or variable with line numbers, instead of the whole file. Give a name, or a file and line to get the function around that line. Up to ${MAX_SOURCE_LINES} lines.`,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact name.' },
        file: { type: 'string', description: 'File path, as shown in results.' },
        line: { type: 'integer', minimum: 1, description: 'Line inside the function to read. Needs file.' },
      },
      additionalProperties: false,
    },
  },
];

export const TOOLS: readonly McpTool[] = APP_TOOLS.map((tool) => {
  const schema = tool.inputSchema as { properties: object };
  return { ...tool, inputSchema: { ...schema, properties: { ...schema.properties, app } } };
});

export interface CodeToolsOptions {
  /** Folder the server was started for. */
  directory: string;
  app?: string;
  /** Folder that paths in results start from. */
  displayRoot: string;
}

interface Project {
  index: CodeIndex;
  translations: Translations;
  /** State that `check_edit` can compare with: from when the app was first scanned, or set by the agent. */
  checkpoint?: { state: Baseline; at: number; set: boolean };
  /** The last commit that was scanned. */
  commit?: { id: string; state: Baseline };
}

/** The search tools for the Next.js apps in a folder. An app is found and scanned on its first call, or by `warmUp`. */
export class CodeTools {
  private readonly opened = new Map<string | undefined, Promise<Project>>();
  private readonly projects = new Map<string, Project>();

  constructor(private readonly options: CodeToolsOptions) {}

  async warmUp(): Promise<void> {
    await this.open(this.options.app);
  }

  async call(name: string, args: Record<string, unknown>): Promise<string> {
    checkArguments(name, args);
    const { app: selected, ...rest } = args;
    const project = await this.open((selected as string | undefined) ?? this.options.app);
    return capAnswer(maskSecrets(await this.answer(name, rest, project)));
  }

  private async answer(name: string, args: Record<string, unknown>, project: Project): Promise<string> {
    const { index, translations } = project;
    if (name === 'search_code') return search(index, translations, args as SearchOptions);
    if (name === 'find_references') return references(index, args as unknown as ReferenceArguments);
    if (name === 'trace_api') return trace(index, args as unknown as TraceArguments);
    if (name === 'route_context') return routeContext(index, args as unknown as { route: string });
    if (name === 'change_impact') return changeImpact(index, args as ImpactArguments);
    if (name === 'check_edit') return editReport(project, args as EditArguments);
    return readSymbol(index, args as SymbolArguments);
  }

  private async open(selector: string | undefined): Promise<Project> {
    let opening = this.opened.get(selector);
    if (!opening) {
      // A failed start is not kept, so the next call tries again after the project is fixed.
      opening = this.create(selector).catch((error: unknown) => {
        this.opened.delete(selector);
        throw error;
      });
      this.opened.set(selector, opening);
    }
    const project = await opening;
    await project.index.refresh();
    project.checkpoint ??= { state: takeBaseline(project.index), at: Date.now(), set: false };
    return project;
  }

  private async create(selector: string | undefined): Promise<Project> {
    const workspace = await discoverWorkspace(this.options.directory);
    const { directory } = chooseApp(workspace, this.options.directory, selector);
    let project = this.projects.get(directory);
    if (!project) {
      project = { index: new CodeIndex(directory, workspace, this.options.displayRoot), translations: new Translations(directory) };
      this.projects.set(directory, project);
    }
    return project;
  }
}

/** Like the command line, but an agent cannot add a flag, so the message names the argument it can pass. */
function chooseApp(workspace: Workspace, directory: string, selector: string | undefined): WorkspacePackage {
  try {
    return selectWorkspaceApp(workspace, directory, selector);
  } catch (error) {
    if (!workspace.apps.length || (selector === undefined && workspace.apps.length === 1)) throw error;
    throw new SearchError([
      selector === undefined ? `This workspace has ${workspace.apps.length} Next.js apps. Call the tool again with "app" set to one of them, and pass it on every call:`
        : `No single Next.js app matches "${selector}". Set "app" to one of these:`,
      ...workspace.apps.map((item) => `  ${item.relativePath} (${item.name})`),
    ].join('\n'));
  }
}

/** Cut a very long answer at the end of a line. */
function capAnswer(text: string): string {
  if (text.length <= MAX_ANSWER) return text;
  const end = text.lastIndexOf('\n', MAX_ANSWER);
  return `${text.slice(0, end > MAX_ANSWER / 2 ? end : MAX_ANSWER)}\n… The answer was cut at ${MAX_ANSWER.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')} characters. Ask for less, with limit and offset or a narrower question.`;
}

interface Paging { limit?: number; offset?: number }
interface ReferenceArguments extends Paging { name: string; file?: string }
interface TraceArguments extends Paging { url: string }
interface SymbolArguments { name?: string; file?: string; line?: number }
interface ImpactArguments extends Paging { name?: string; file?: string; list?: typeof IMPACT_LISTS[number] }
interface EditArguments extends Paging { against?: string; checkpoint?: boolean }

interface PropertySchema { type: string; enum?: string[]; minimum?: number; maximum?: number }

/** Check a call against the tool's own schema, so the agent gets a message it can act on. */
function checkArguments(name: string, args: Record<string, unknown>): void {
  const schema = TOOLS.find((tool) => tool.name === name)!.inputSchema as { properties: Record<string, PropertySchema>; required?: string[] };
  for (const [key, value] of Object.entries(args)) {
    const property = Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
    if (!property) throw new SearchError(`Unknown argument "${key}". ${name} takes ${Object.keys(schema.properties).join(', ')}.`);
    if (value === undefined || value === null) {
      delete args[key];
      continue;
    }
    if (property.type === 'integer') {
      const { minimum = -Infinity, maximum = Infinity } = property;
      if (!Number.isInteger(value) || (value as number) < minimum || (value as number) > maximum) {
        throw new SearchError(`"${key}" must be a whole number${maximum === Infinity ? ` of at least ${minimum}` : ` from ${minimum} to ${maximum}`}.`);
      }
    } else if (property.type === 'boolean') {
      if (typeof value !== 'boolean') throw new SearchError(`"${key}" must be true or false.`);
    } else if (typeof value !== 'string') throw new SearchError(`"${key}" must be a string.`);
    else if (property.enum && !property.enum.includes(value)) throw new SearchError(`"${key}" must be one of ${property.enum.join(', ')}.`);
  }
  for (const key of schema.required ?? []) {
    if (typeof args[key] !== 'string' || !(args[key] as string).trim()) throw new SearchError(`"${key}" is required.`);
  }
}

async function search(index: CodeIndex, translations: Translations, args: SearchOptions): Promise<string> {
  const { hits, total, counts, note } = await searchCode(index, translations, args);
  const routeWarning = args.route ? dynamicMatchNote(index, args.route) : undefined;
  if (!total) return `No matches. Try fewer words, another kind, or fewer filters.${routeWarning ? `\n${routeWarning}` : ''}`;
  const summary = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${count} ${kind}`).join(', ');
  return [
    `${total} ${total === 1 ? 'match' : 'matches'} (${summary})${pageNote(hits.length, total, args.offset)}`,
    ...(routeWarning ? [routeWarning] : []),
    ...(note ? [note] : []),
    '',
    ...hits.map((hit) => printHit(index, hit)),
  ].join('\n');
}

function references(index: CodeIndex, args: ReferenceArguments): string {
  const places = findDefinitions(index, args.name, args.file);
  if (!places.length) return packageUses(index, args);
  // A mock in a test or a key of an object is rarely what is meant when files import the name from a package.
  const minor = places.every(({ file, definition }) => !definition.topLevel || TEST_FILE.test(file.appPath) || MOCK_FILE.test(file.appPath));
  if (minor && !args.file && packageReferences(index, args.name).size) {
    const files = [...new Set(places.map(({ file }) => file.path))];
    return `${packageUses(index, args)}\n\nThe name is also declared in tests, mocks or inside other code: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more files` : ''}. Pass file to list the uses of one.`;
  }
  if (places.length > 1) {
    const rows = places.slice(0, 15).map((place) => {
      const count = referencesTo(index, place).filter(({ token }) => token.role !== 'import').length;
      return `${placeOf(place.file, place.definition.start)}  ${place.definition.kind} ${args.name} · ${count} ${count === 1 ? 'use' : 'uses'}`;
    });
    const sameFile = places.every((place) => place.file === places[0]!.file);
    return [
      `${places.length} declarations are named ${args.name}. ${sameFile ? 'They are in one file, so use search_code with inside to pick one.' : 'Pass file to list the uses of one.'}`,
      ...rows,
      ...(places.length > rows.length ? [`${places.length - rows.length} more are not shown.`] : []),
    ].join('\n');
  }
  const place = places[0]!;
  const found = referencesTo(index, place);
  const { definition, file } = place;
  const heading = `${definition.kind} ${args.name} is declared at ${placeOf(file, definition.start)}${definition.member ? '. Uses are matched by member name, so another object with the same key can appear' : ''}`;
  return printReferences(heading, found, args);
}

function packageUses(index: CodeIndex, args: ReferenceArguments): string {
  if (args.file) throw new SearchError(`${args.name} is not declared in ${args.file}.`);
  const packages = packageReferences(index, args.name);
  if (!packages.size) throw new SearchError(`Nothing in the scanned files declares or imports ${args.name}. Names are case-sensitive here. search_code also finds partial names.`);
  const names = [...packages.keys()].sort();
  return printReferences(`${args.name} comes from ${names.join(', ')}`, names.flatMap((name) => packages.get(name)!), args);
}

function printReferences(heading: string, found: Reference[], args: Paging): string {
  const uses = found.filter(({ token }) => token.role !== 'import');
  const imports = found.filter(({ token }) => token.role === 'import');
  const files = new Set(uses.map(({ file }) => file)).size;
  const rank = (token: Token) => token.role === 'type' ? 1 : 0;
  uses.sort((a, b) => rank(a.token) - rank(b.token) || (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : a.token.start - b.token.start));
  const from = args.offset ?? 0;
  const page = uses.slice(from, from + (args.limit ?? 20));
  const lines = page.map(({ file, token }) => {
    const parts = [token.role === 'type' ? 'type' : token.detail === 'element' ? `<${token.name}>` : token.detail === 'call' ? `${token.name}()` : `${token.name}${token.detail ? ` (${token.detail})` : ''}`];
    const around = functionName(token.scope);
    if (around) parts.push(`in ${around}`);
    parts.push(file.side);
    return `${placeOf(file, token.start)}  ${parts.join(' · ')}\n    ${lineText(file, token.start)}`;
  });
  const summary = uses.length ? `${uses.length} ${uses.length === 1 ? 'use' : 'uses'} in ${files} ${files === 1 ? 'file' : 'files'}` : 'No uses found';
  const importFiles = [...new Set(imports.map(({ file }) => file))].filter((file) => !uses.some((use) => use.file === file));
  return [
    `${heading}.`,
    `${summary}${pageNote(page.length, uses.length, args.offset)}`,
    ...(lines.length ? ['', ...lines] : []),
    ...(importFiles.length ? ['', `Imported or re-exported without another use in: ${importFiles.slice(0, 10).map((file) => file.path).join(', ')}${importFiles.length > 10 ? ` and ${importFiles.length - 10} more` : ''}`] : []),
  ].join('\n');
}

function trace(index: CodeIndex, args: TraceArguments): string {
  const { handlers, callers, elsewhere } = traceApi(index, args.url);
  const from = args.offset ?? 0;
  const page = callers.slice(from, from + (args.limit ?? 20));
  return [
    handlers.length ? 'Handlers' : `No handler in this app answers ${args.url}. A rewrite or another service may.`,
    ...handlers.map((item) => {
      const inputs = item.request.map((input) => `${input.source} ${input.name}`);
      return `${describeEndpointPlace(index, item)}  ${endpointLabel(item).replace(/^handler /, '')}${inputs.length ? ` · reads ${inputs.join(', ')}` : ''}`;
    }),
    '',
    callers.length ? `Callers: ${callers.length}${pageNote(page.length, callers.length, args.offset)}` : 'No request in the scanned files goes to this path. Requests through a custom client, or to a URL the source does not show, are not counted.',
    ...page.map(({ hit, site, missingMethod }) => {
      const extra = missingMethod ? `\n    ! no ${site.method} handler at this path` : '';
      return `${printHit(index, hit)}${extra}`;
    }),
    ...(elsewhere ? ['', `${count(elsewhere, 'more request')} ${elsewhere === 1 ? 'goes' : 'go'} to the same handler under another path. Pass the route itself, ${[...new Set(handlers.map((item) => item.path))].join(', ')}, to list all.`] : []),
  ].join('\n');
}

/** One line with a count and the first few names. */
function listNames(what: string, names: string[]): string[] {
  const unique = [...new Set(names)];
  if (!unique.length) return [];
  return [`${what} (${unique.length}): ${unique.slice(0, 8).join(', ')}${unique.length > 8 ? ', …' : ''}`];
}

function routeContext(index: CodeIndex, { route }: { route: string }): string {
  const { main, around, own, shared } = describeRoute(index, route);
  const shownPath = (file: string) => index.byAppPath(file)?.path ?? file;
  const warning = dynamicMatchNote(index, route);
  const lines = main.map((item) => {
    const data = item.dataFetching;
    const isPage = item.kind === 'page';
    const endpoints = isPage ? [] : index.snapshot.apiEndpoints.filter((endpoint) => endpoint.file === item.file && endpoint.path);
    const parts = [
      `${isPage ? 'page' : 'handler'} ${endpoints.length ? `${[...new Set(endpoints.flatMap((endpoint) => endpoint.methods))].join(', ') || 'any method'} ` : ''}${item.path}`,
      ...(data?.renderMode ? [`renders ${data.renderMode}${data.revalidate ? `, revalidate ${data.revalidate}` : ''}`] : []),
    ];
    return `${shownPath(item.file)}  ${parts.join(' · ')}${data?.reason ? `\n    ${data.reason}` : ''}`;
  });
  const section = (title: string, rows: string[], more: string) => {
    if (!rows.length) return;
    lines.push('', `${title}: ${rows.length}`, ...rows.slice(0, MAX_CONTEXT_ROWS));
    if (rows.length > MAX_CONTEXT_ROWS) lines.push(`${rows.length - MAX_CONTEXT_ROWS} more. ${more}`);
  };
  if (warning) lines.unshift(warning, '');
  const filter = main[0]!.path;
  section('Files around it, outermost first', around.map((item) => `${shownPath(item.file)}  ${item.kind}`), '');
  const requestsIn = (use: RouteUse) => use.facts.filter(({ site }) => site.kind === 'fetch' && !site.forwards);
  const envIn = (use: RouteUse) => [...new Set(use.facts.filter(({ site }) => site.kind === 'env').map(({ site }) => site.name))].sort();

  section('Components, nearest first', own.components.map(({ file, definition }) => `${placeOf(file, definition.start)}  ${definition.name} · ${file.side}`),
    `Use search_code with kind "component" and route "${filter}".`);
  section('Requests', requestsIn(own).map(({ file, site }) => {
    const inside = enclosing(site.scope);
    const handler = handlerPlace(index, site);
    return `${placeOf(file, site.start)}  ${factLabel(site).replace(/^request /, '')}${inside ? ` · in ${inside}` : ''}${handler ? ` → ${handler}` : ''}`;
  }), `Use search_code with kind "fetch" and route "${filter}".`);
  section('Server actions', own.actions.map((item) => `${describeEndpointPlace(index, item)}  ${item.action}`), 'Use search_code with kind "handler".');
  section('Cached functions', own.facts.filter(({ site }) => site.kind === 'cache').map(({ file, site }) => `${placeOf(file, site.start)}  ${site.name}`), 'Use search_code with kind "cache".');
  const env = envIn(own);
  if (env.length) {
    lines.push('', `Env variables: ${env.length}`, env.slice(0, MAX_ENV_NAMES).join(', '));
    if (env.length > MAX_ENV_NAMES) lines.push(`${env.length - MAX_ENV_NAMES} more. Use search_code with kind "env" and route "${filter}".`);
  }

  const extra = [
    ...listNames('Components', shared.components.map(({ definition }) => definition.name)),
    ...listNames('Requests', requestsIn(shared).map(({ site }) => site.url ?? site.name)),
    ...listNames('Server actions', shared.actions.map((item) => item.action!)),
    ...listNames('Env variables', envIn(shared).filter((name) => !env.includes(name))),
  ];
  if (extra.length) lines.push('', 'Used only by the files around it', ...extra);
  return lines.join('\n');
}

function changeImpact(index: CodeIndex, { name, file, list, limit: size, offset: from = 0 }: ImpactArguments): string {
  if (!list && (size !== undefined || from)) throw new SearchError(`Pass list together with limit or offset: ${IMPACT_LISTS.join(', ')}.`);
  if (!name && !file) throw new SearchError('Pass a name, a file, or both.');
  let places: SymbolPlace[];
  if (name) {
    places = findDefinitions(index, name, file);
    if (!places.length) throw new SearchError(`Nothing in the scanned files declares ${name}. Names are case-sensitive here. search_code also finds partial names.`);
    if (places.length > 1) {
      return [`${places.length} declarations are named ${name}. Pass file to pick one.`,
        ...places.slice(0, 15).map((place) => `${placeOf(place.file, place.definition.start)}  ${place.definition.kind}`),
        ...(places.length > 15 ? [`${places.length - 15} more are not shown.`] : [])].join('\n');
    }
  } else {
    const found = findFile(index, file!);
    places = found.definitions.filter((definition) => definition.topLevel).map((definition) => ({ file: found, definition }));
    if (!places.length) return `${found.path} declares nothing by name${found.reExports.length ? '. It only passes on names from other files, so ask about one of those' : ''}.`;
  }

  const first = places[0]!;
  let note = '';
  if (name && !first.definition.topLevel) {
    const { definition } = first;
    const outer = first.file.definitions.find((item) => item.topLevel && definition.start >= item.from && definition.start < item.end);
    if (outer) {
      places = [{ file: first.file, definition: outer }];
      note = ` inside ${outer.name}, so this lists what depends on ${outer.name}`;
    }
  }
  const { dependents, pages, around, handlers, middleware, tests } = findImpact(index, places);
  const heading = name ? `${first.definition.kind} ${name} is declared at ${placeOf(first.file, first.definition.start)}${note}.`
    : `${first.file.path} declares ${places.slice(0, 8).map(({ definition }) => definition.name).join(', ')}${places.length > 8 ? ` and ${places.length - 8} more` : ''}.`;
  const code = dependents.filter((item): item is Dependent & { definition: Definition } => item.definition !== undefined && !tests.includes(item.file));
  // What a route file declares is already listed as the route.
  const routeFiles = new Set([...[...pages, ...around].map(({ route }) => route.file), ...handlers.map(({ endpoint }) => endpoint.file)]);
  const inside = code.filter(({ file }) => !routeFiles.has(file.appPath));
  const components = inside.filter(({ definition }) => definition.kind === 'component');
  const other = inside.filter(({ definition }) => definition.kind !== 'component');
  const endpoints = [...new Map(handlers.map((item) => [item.endpoint.file, item])).values()];
  const onlyLayouts = around.every(({ route }) => route.kind === 'layout');
  const below = new Set(around.flatMap((item) => item.pages));
  for (const { route } of pages) below.delete(route);
  if (!dependents.length && !pages.length && !around.length && !endpoints.length && !middleware.length) {
    return `${heading}\nNothing else in the scanned files uses it.`;
  }

  const lines = [heading, `A change can affect ${[
    count(pages.length, 'page'), count(around.length, onlyLayouts ? 'layout' : 'layout or similar file'), count(endpoints.length, 'API route'),
    count(components.length, 'component'), count(other.length, 'other declaration'), count(tests.length, 'test file'),
  ].filter((text) => !text.startsWith('0 ')).join(', ')}.${below.size ? ` ${count(below.size, 'more page')} ${below.size === 1 ? 'sits' : 'sit'} below ${around.length === 1 ? 'that layout' : 'those layouts'}.` : ''}`];
  const section = (key: typeof IMPACT_LISTS[number] | undefined, title: string, rows: string[], most = MAX_CONTEXT_ROWS) => {
    if (list ? list !== key : !rows.length) return;
    const page = list ? rows.slice(from, from + (size ?? MAX_CONTEXT_ROWS)) : rows.slice(0, most);
    lines.push('', `${title}: ${rows.length}${list ? pageNote(page.length, rows.length, from) : ''}`, ...page);
    if (!list && rows.length > most) lines.push(`${rows.length - most} more. Pass list "${key}" with offset ${most}.`);
  };
  const row = (item: Dependent, label: string) => `${placeOf(item.file, item.start)}  ${label}${throughNote(item)}`;
  section('pages', 'Pages', pages.map(({ route, by }) => row(by, route.path)));
  section('layouts', onlyLayouts ? 'Layouts' : 'Layouts and similar files', around.map((item) => row(item.by, `${item.route.kind} ${item.route.path} · ${count(item.pages.length, 'page')} below it`)));
  section('api', 'API routes', endpoints.map(({ endpoint, by }) => {
    const callers = traceApi(index, endpoint.path).callers.length;
    return `${row(by, endpoint.path)} · ${callers ? `requested from ${count(callers, 'place')}` : 'no request to it found'}`;
  }));
  section(undefined, 'Runs before requests', middleware.map(({ file, by }) => row(by, file)));
  section('components', 'Components, nearest first', components.map((item) => row(item, item.definition.name)), 12);
  section('other', 'Other code, nearest first', other.map((item) => row(item, `${item.definition.kind} ${item.definition.name}`)), 12);
  section('tests', 'Tests', tests.map((file) => file.path));
  return lines.join('\n');
}

/** The names between a dependent and the edited code. A direct use has none. */
function throughNote(item: Dependent): string {
  const names: string[] = [];
  for (let step = item.through; step?.through; step = step.through) names.push(step.definition?.name ?? path.posix.basename(step.file.path));
  if (!names.length) return '';
  return ` · through ${names.length > 4 ? `${names.slice(0, 2).join(' > ')} > … > ${names.at(-1)}` : names.join(' > ')}`;
}

async function editReport(project: Project, { against, checkpoint = false, limit: size = MAX_CONTEXT_ROWS, offset: from = 0 }: EditArguments): Promise<string> {
  const { index } = project;
  const { state: before, name } = await earlierState(project, against?.trim());
  // A commit has no generated files, so the ones on disk would all look new.
  const added = [...index.files.values()].filter((file) => !before.sources.has(file.path));
  const ignored = await ignoredFiles(index.projectRoot, added.map((file) => file.absolutePath)).catch(() => new Set<string>());
  const result = checkEdit(index, before, new Set(added.filter((file) => ignored.has(file.absolutePath)).map((file) => file.path)));
  if (checkpoint) project.checkpoint = { state: takeBaseline(index), at: Date.now(), set: true };
  const again = checkpoint ? ['', 'Checkpoint set. Later checks compare with the project as it is now, until this server restarts.'] : [];
  const { changed, removed, warnings, notes, older } = result;
  if (![changed, result.added, removed, warnings, notes].some((rows) => rows.length)) return [`No scanned source file differs from ${name}.`, ...again].join('\n');
  const list = (what: string, files: string[]) => files.length ? [`${what}: ${files.slice(0, 10).join(', ')}${files.length > 10 ? ` and ${files.length - 10} more` : ''}`] : [];
  const page = warnings.slice(from, from + size);
  return [
    `Compared with ${name}.`,
    ...list('Changed', changed), ...list('Added', result.added), ...list('Removed', removed),
    '',
    ...(warnings.length ? [`Warnings: ${warnings.length}${pageNote(page.length, warnings.length, from)}`, ...page.map(({ place, text }) => `${place}  ${text}`)] : ['No warnings from these changes.']),
    ...(notes.length ? ['', `Also changed: ${notes.length}`, ...notes.slice(0, MAX_CONTEXT_ROWS), ...(notes.length > MAX_CONTEXT_ROWS ? [`${notes.length - MAX_CONTEXT_ROWS} more.`] : [])] : []),
    ...(older ? ['', `${count(older, 'similar problem')} ${older === 1 ? 'was' : 'were'} there before and ${older === 1 ? 'is' : 'are'} not listed.`] : []),
    ...again,
  ].join('\n');
}

/** The state that an edit is compared with, and what to call it. */
async function earlierState(project: Project, against: string | undefined): Promise<{ state: Baseline; name: string }> {
  const { index } = project;
  const { state, at, set } = project.checkpoint!;
  const minutes = Math.round((Date.now() - at) / 60_000);
  const ago = `${minutes < 1 ? 'less than a minute' : minutes < 120 ? count(minutes, 'minute') : `${Math.round(minutes / 60)} hours`} ago`;
  const kept = { state, name: set ? `the checkpoint from ${ago}` : `the state when this server first scanned the app, ${ago}` };
  if (against === 'checkpoint' || (!against && set)) return kept;
  const ref = against || 'HEAD';
  let id: string;
  try {
    id = await findCommit(index.projectRoot, ref);
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
    if (against) throw new SearchError(`Git finds no commit named "${against}" here. Pass another one, or "checkpoint".`);
    return { ...kept, name: `${kept.name}, because git has no commit to compare with here` };
  }
  try {
    if (project.commit?.id !== id) project.commit = { id, state: await scanCommit(index, id) };
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    if (against) throw new SearchError(`The project could not be scanned as it was in ${ref}: ${reason}`);
    return { ...kept, name: `${kept.name}, because the last commit could not be scanned (${reason})` };
  }
  return { state: project.commit.state, name: `${ref === 'HEAD' ? 'the last commit' : ref} (${id.slice(0, 7)})` };
}

function count(number: number, one: string, many = `${one}s`): string {
  return `${number} ${number === 1 ? one : many}`;
}

function findFile(index: CodeIndex, name: string): IndexedFile {
  const wanted = name.replace(/\\/g, '/').replace(/^\.\//, '');
  const all = [...index.files.values()];
  const matches = all.filter((file) => file.path === wanted || file.appPath === wanted || file.absolutePath === name);
  const found = matches.length ? matches : all.filter((file) => file.path.endsWith(`/${wanted}`));
  if (!found.length) throw new SearchError(`No scanned file is at ${name}.`);
  if (found.length > 1) throw new SearchError(`More than one file ends in ${name}:\n${found.slice(0, 10).map((file) => `  ${file.path}`).join('\n')}`);
  return found[0]!;
}

function readSymbol(index: CodeIndex, args: SymbolArguments): string {
  if (args.line !== undefined) {
    if (!args.file) throw new SearchError('Pass file together with line.');
    const file = findFile(index, args.file);
    const lines = file.source.replace(/\n$/, '').split('\n').length;
    if (args.line > lines) throw new SearchError(`${file.path} has ${lines} ${lines === 1 ? 'line' : 'lines'}.`);
    const start = lineStart(file, args.line);
    const newline = file.source.indexOf('\n', start);
    const end = newline === -1 ? file.source.length : newline;
    // The smallest named function or top-level statement that covers the line.
    const around = file.definitions
      .filter((item) => item.from <= end && item.end > start && (item.topLevel || item.kind !== 'variable'))
      .sort((a, b) => (a.end - a.from) - (b.end - b.from))[0];
    if (!around) {
      return `No function or declaration covers line ${args.line} of ${file.path}. The lines around it:\n${numbered(file, lineStart(file, Math.max(1, args.line - 10)), lineStart(file, Math.min(lines, args.line + 10)) + 1)}`;
    }
    return printSymbol(index, { file, definition: around });
  }
  if (!args.name) throw new SearchError('Pass a name, or a file and line.');
  const places = findDefinitions(index, args.name, args.file);
  if (!places.length) throw new SearchError(`Nothing in the scanned files declares ${args.name}. Names are case-sensitive here. search_code also finds partial names.`);
  if (places.length > 1) {
    return [`${places.length} declarations are named ${args.name}. Pass file, or file and line, to read one.`,
      ...places.slice(0, 15).map(({ file, definition }) => `${placeOf(file, definition.start)}  ${definition.kind}`),
      ...(places.length > 15 ? [`${places.length - 15} more are not shown.`] : [])].join('\n');
  }
  return printSymbol(index, places[0]!);
}

function printSymbol(index: CodeIndex, { file, definition }: SymbolPlace): string {
  const routes = definition.kind === 'component' ? routeNote(index, file) : '';
  return `${file.path}  ${definition.kind} ${definition.name} · ${file.side}${routes}\n${numbered(file, definition.from, definition.end)}`;
}

function numbered(file: IndexedFile, start: number, end: number): string {
  const first = file.lineAt(start);
  const from = file.source.lastIndexOf('\n', start - 1) + 1;
  const newline = file.source.indexOf('\n', Math.max(start, end - 1));
  const lines = maskSecrets(file.source.slice(from, newline === -1 ? undefined : newline)).split(/\r?\n/);
  const shown = lines.slice(0, MAX_SOURCE_LINES).map((line, at) => `${first + at}\t${line.length > MAX_SOURCE_LINE ? `${line.slice(0, MAX_SOURCE_LINE)}… ${line.length - MAX_SOURCE_LINE} more characters` : line}`);
  if (lines.length > MAX_SOURCE_LINES) shown.push(`… ${lines.length - MAX_SOURCE_LINES} more lines, up to line ${first + lines.length - 1}. Pass file and line to read an inner function.`);
  return shown.join('\n');
}

function printHit(index: CodeIndex, hit: Hit): string {
  const parts = [hit.label];
  const around = enclosing(hit.scope);
  if (around) parts.push(`in ${around}`);
  if (hit.kind !== 'handler' && hit.kind !== 'route') parts.push(hit.file.side);
  const routes = hit.kind === 'text' || hit.kind === 'component' || (hit.kind === 'definition' && hit.label.startsWith('component')) ? routeNote(index, hit.file) : '';
  const line = hit.kind === 'route' ? '' : `\n    ${lineText(hit.file, hit.start)}`;
  return `${placeOf(hit.file, hit.start)}  ${parts.join(' · ')}${routes}${line}${hit.note ? `\n    ${hit.note}` : ''}`;
}

/** `UserCard > useEffect`: the named function, and the call inside it when there is one. */
function enclosing(scope: CodeScope | undefined): string | undefined {
  const owner = functionName(scope);
  for (let current = scope; current && current.kind !== 'function'; current = current.parent) {
    if (current.kind === 'call') return owner ? `${owner} > ${current.name}` : current.name;
  }
  return owner;
}

function routeNote(index: CodeIndex, file: IndexedFile): string {
  const routes = index.routesOf(file.absolutePath);
  const pages = routes.filter((route) => route.kind === 'page');
  const names = [...new Set((pages.length ? pages : routes.filter((route) => route.kind !== 'route' && route.kind !== 'api')).map((route) => pages.length ? route.path : `${route.path} (${route.kind})`))];
  if (!names.length) return '';
  return ` · on ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more pages` : ''}`;
}

function placeOf(file: IndexedFile, start: number): string {
  return `${file.path}:${file.lineAt(start)}`;
}

function lineText(file: IndexedFile, start: number): string {
  const from = file.source.lastIndexOf('\n', start - 1) + 1;
  const newline = file.source.indexOf('\n', start);
  const line = file.source.slice(from, newline === -1 ? undefined : newline);
  // Masked before it is cut, because a part of a credential no longer looks like one.
  const text = maskSecrets(line.trim());
  if (text.length <= MAX_LINE) return text;
  // Keep the match in view on a long line.
  const at = start - from - (line.length - line.trimStart().length);
  const first = Math.max(0, Math.min(at - 40, text.length - MAX_LINE));
  return `${first ? '…' : ''}${text.slice(first, first + MAX_LINE)}${first + MAX_LINE < text.length ? '…' : ''}`;
}

function pageNote(shown: number, total: number, from = 0): string {
  if (shown === total) return '';
  if (!shown) return `. None from ${from} on`;
  const more = from + shown < total ? `. Pass offset ${from + shown} for more` : '';
  return `. Showing ${from + 1} to ${from + shown}${more}`;
}

/** Folder that result paths start from: where the agent works, unless that is outside the project. */
export function chooseDisplayRoot(cwd: string, directory: string): string {
  const relative = path.relative(cwd, directory);
  const outside = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  const above = path.relative(directory, cwd);
  const inside = above !== '..' && !above.startsWith(`..${path.sep}`) && !path.isAbsolute(above);
  return outside && !inside ? directory : cwd;
}
