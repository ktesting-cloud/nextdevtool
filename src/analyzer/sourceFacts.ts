import { indexSourceLines, type LineLookup } from './sourceLines.js';
import path from 'node:path';
import { parseSync as oxcParseSync, rawTransferSupported, visitorKeys, type Comment, type ParserOptions, type ParseResult } from 'oxc-parser';
import type { HttpMethod, MiddlewareMatch, MiddlewareUsage, NetworkLibrary, NetworkProtocol, RemotePattern, SourceDirectives } from '../types.js';
import { collectComponentNames, type ComponentNames } from './componentNames.js';
import { emptyCallGraph, MODULE_SCOPE, type CallGraphFacts } from './requestReach.js';
import { collectApiSurface, type ApiHandlerFact } from './apiSurface.js';

const HTTP_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const HTTP_METHOD_ORDER: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

export type ImportKind = 'static' | 'dynamic' | 'export-from' | 'require';

export interface ImportFact {
  specifier: string;
  kind: ImportKind;
}

export interface MiddlewareConfigFact {
  hasConfig: boolean;
  matchers: string[];
  matches: MiddlewareMatch[];
  runtime?: string;
  unstableAllowDynamic: string[];
}

export interface CallFacts {
  fetch: boolean;
  fetchNoStore: boolean;
  fetchRevalidateZero: boolean;
  headers: boolean;
  cookies: boolean;
  draftMode: boolean;
  /** `connection()` from `next/server` or `noStore()` from `next/cache`. */
  requestTime: boolean;
  /** A function takes `searchParams`, or reads it from `props`. */
  searchParams: boolean;
  useSWR: boolean;
  reactQuery: boolean;
  useEffect: boolean;
  nextResponse: MiddlewareUsage[];
  setHeader: boolean;
  setCookie: boolean;
}

export interface ExportedLiterals {
  revalidate?: string;
  dynamic?: string;
  runtime?: string;
  fetchCache?: string;
  dynamicParams?: boolean;
  ensureStatic?: string | boolean;
  instant?: boolean | { level: string };
  prefetch?: string;
  maxDuration?: number;
}

export type OutboundLibrary = Extract<NetworkLibrary, 'axios' | 'ky'>;

export interface OutboundCallFact {
  protocol: NetworkProtocol;
  library: NetworkLibrary;
  url: string | null;
  method: string | null;
  start: number;
  line: number;
  /** `'use cache'` or a literal fetch cache option, when one is visible at this call. */
  cache?: string;
  /** String literals from `fetch` `next.tags`. */
  tags?: string[];
}

export interface HookCallFact {
  name: string;
  line: number;
  start: number;
  /** Named function that contains the call. Omitted when the call is not inside one. */
  component?: string;
}

/** `url` is omitted when the call has no URL argument. Null means the argument is not a literal. */
export interface DataCallFact {
  label: string;
  line: number;
  start: number;
  url?: string | null;
  /** HTTP method when this call states one. */
  method?: string;
  /** Cache directive or literal fetch cache option visible at this call. */
  cache?: string;
  /** String literals from `fetch` `next.tags`. */
  tags?: string[];
}

/** One cached function, or a module directive, plus literal cacheLife and cacheTag arguments. */
export interface CacheFunctionFact {
  line: number;
  start: number;
  name?: string;
  directive?: 'use cache' | 'use cache: private' | 'use cache: remote';
  cacheLife: string[];
  cacheTag: string[];
}

/** A string or static template that might name a file in public/. */
export interface AssetLiteralFact {
  value: string;
  line: number;
}

export interface SourceFacts {
  directives: SourceDirectives;
  imports: ImportFact[];
  exportNames: string[];
  literals: ExportedLiterals;
  revalidateProperties: string[];
  middlewareConfig: MiddlewareConfigFact;
  calls: CallFacts;
  callGraph: CallGraphFacts;
  importsFrom: {
    swr: boolean;
    reactQuery: boolean;
  };
  pagesApiMethods: HttpMethod[];
  apiHandlers: ApiHandlerFact[];
  outboundCalls: OutboundCallFact[];
  hookCalls: HookCallFact[];
  dataCalls: DataCallFact[];
  cacheFunctions: CacheFunctionFact[];
  envReads: EnvReadFact[];
  assetLiterals: AssetLiteralFact[];
  /** The file renders JSX somewhere. */
  hasJsx: boolean;
  components: ComponentNames;
  description?: string;
  parsed: boolean;
}

/** A static `process.env` name read in one file. */
export interface EnvReadFact {
  name: string;
  line: number;
  start: number;
}

export interface ScannedModule {
  absolutePath: string;
  relativePath: string;
  facts: SourceFacts;
  resolvedImports: string[];
  importTargets?: ReadonlyMap<string, string>;
  workspacePackage?: string;
}

interface AstNode {
  type: string;
  directive?: string | null;
  [key: string]: unknown;
}

const RESPONSE_ORDER: MiddlewareUsage[] = ['rewrite', 'redirect', 'next', 'json'];

export function emptyFacts(): SourceFacts {
  return {
    directives: { useClient: false, useServer: false, useCache: false },
    imports: [],
    exportNames: [],
    literals: {},
    revalidateProperties: [],
    middlewareConfig: { hasConfig: false, matchers: [], matches: [], unstableAllowDynamic: [] },
    calls: {
      fetch: false,
      fetchNoStore: false,
      fetchRevalidateZero: false,
      headers: false,
      cookies: false,
      draftMode: false,
      requestTime: false,
      searchParams: false,
      useSWR: false,
      reactQuery: false,
      useEffect: false,
      nextResponse: [],
      setHeader: false,
      setCookie: false,
    },
    importsFrom: { swr: false, reactQuery: false },
    callGraph: emptyCallGraph(),
    pagesApiMethods: [],
    apiHandlers: [],
    outboundCalls: [],
    hookCalls: [],
    dataCalls: [],
    cacheFunctions: [],
    envReads: [],
    assetLiterals: [],
    hasJsx: false,
    components: { names: [] },
    parsed: false,
  };
}

export function langFor(filename: string): 'js' | 'jsx' | 'ts' | 'tsx' {
  const ext = path.extname(filename);
  if (ext === '.tsx') return 'tsx';
  if (ext === '.jsx') return 'jsx';
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') return 'ts';
  return 'js';
}

// Raw transfer hands the AST to JS through shared memory instead of JSON,
// which roughly halves deserialization time. It needs a 64-bit platform.
// The option is not in oxc-parser's public types yet, so it is added here.
let rawTransfer = rawTransferSupported();

function parseSync(filename: string, source: string, options: ParserOptions): ParseResult {
  if (rawTransfer) {
    try {
      return oxcParseSync(filename, source, { ...options, experimentalRawTransfer: true } as ParserOptions);
    } catch {
      // Fall back to the JSON transfer for the rest of the process.
      rawTransfer = false;
    }
  }
  return oxcParseSync(filename, source, options);
}

/** `onParse` receives the syntax tree of a file that parsed, before it is dropped. */
export function parseSource(
  filename: string,
  source: string,
  onParse?: (result: ParseResult, facts: SourceFacts) => void,
): SourceFacts {
  const lang = langFor(filename);
  try {
    let result = parseSync(filename, source, { lang, sourceType: 'module', astType: 'ts' });
    if (result.errors.length > 0 && (lang === 'js' || lang === 'ts') && source.includes('<')) {
      const jsxLang = lang === 'ts' ? 'tsx' : 'jsx';
      const retry = parseSync(filename, source, { lang: jsxLang, sourceType: 'module', astType: 'ts' });
      if (retry.errors.length <= result.errors.length) {
        result = retry;
      }
    }
    const facts = factsFromParse(source, result);
    onParse?.(result, facts);
    return facts;
  } catch {
    return emptyFacts();
  }
}

function factsFromParse(source: string, result: ParseResult): SourceFacts {
  const lineAt = indexSourceLines(source);
  const facts = emptyFacts();
  facts.parsed = true;
  const exportNames = new Set<string>();
  collectModuleRecords(result, source, facts, exportNames);
  facts.exportNames = Array.from(exportNames).sort((a, b) => a.localeCompare(b));

  const headerLocals = new Map<string, 'headers' | 'cookies' | 'draftMode'>([
    ['headers', 'headers'],
    ['cookies', 'cookies'],
    ['draftMode', 'draftMode'],
  ]);
  const dataHookLocals = new Map<string, DataHookBinding>();
  const requestTimeLocals = new Set<string>();
  for (const entry of result.module.staticImports) {
    const specifier = entry.moduleRequest.value;
    for (const binding of entry.entries) {
      if (binding.isType) continue;
      const imported = binding.importName.name;
      const local = binding.localName.value;
      if (imported === 'headers' || imported === 'cookies' || imported === 'draftMode') {
        headerLocals.set(local, imported);
      }
      if ((specifier === 'next/server' && imported === 'connection') ||
          (specifier === 'next/cache' && (imported === 'unstable_noStore' || imported === 'noStore'))) {
        requestTimeLocals.add(local);
      }
      const dataHook = dataHookBinding(specifier, binding.importName.kind, imported);
      if (dataHook) dataHookLocals.set(local, dataHook);
    }
  }

  const program = result.program as unknown as AstNode;
  const outbound = createOutboundBindings(result);
  const moduleCache = leadingCacheDirective(program);
  walkScoped(program, {}, (node, scope) => {
    const cache = scope.functionCache ?? moduleCache;
    if (node.type === 'JSXElement' || node.type === 'JSXFragment') facts.hasJsx = true;
    noteEnvRead(node, facts, lineAt);
    noteDirective(node, facts);
    noteAssetLiteral(node, facts, lineAt);
    noteCall(node, facts, headerLocals, dataHookLocals, lineAt, scope.component, cache);
    noteRequestTime(node, facts, requestTimeLocals);
    noteCallGraph(node, facts, headerLocals, requestTimeLocals, scope.component ?? scope.owner ?? MODULE_SCOPE);
    notePagesMethod(node, facts);
    noteRevalidateProperty(node, facts);
    noteOutbound(node, facts, outbound, lineAt, cache);
  });
  facts.outboundCalls.sort((a, b) => a.start - b.start);
  for (const call of facts.outboundCalls) {
    const label = call.method ? `${call.library} ${call.method}` : call.library;
    pushDataCall(facts, call.start, call.line, label, call.url, call.method, call.cache, call.tags);
  }
  facts.hookCalls.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
  facts.dataCalls.sort((a, b) => a.start - b.start || a.label.localeCompare(b.label));
  facts.assetLiterals.sort((a, b) => a.line - b.line || a.value.localeCompare(b.value));
  // Both passes below look for syntax that must appear verbatim in the file,
  // so a substring check lets most files skip a full AST walk.
  if (mayUseCacheApis(source)) facts.cacheFunctions = collectCacheFunctions(program, lineAt, result);
  collectExportedValues(program, facts);
  if (facts.exportNames.some((name) => name === 'default' || /^[A-Z]/.test(name))) facts.components = collectComponentNames(program);
  facts.calls.nextResponse = RESPONSE_ORDER.filter((usage) => facts.calls.nextResponse.includes(usage));
  const description = leadingDescription(source, result.comments);
  if (description) {
    facts.description = description;
  }
  facts.pagesApiMethods = HTTP_METHOD_ORDER.filter((method) => facts.pagesApiMethods.includes(method));
  facts.apiHandlers = collectApiSurface(program, lineAt, source.includes('use server'));
  facts.envReads.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
  return facts;
}

const HOOK_CALL = /^use(?:[A-Z]|$)/;
const HOOK_MEMBER = /^use[A-Z]/;
const KEY_HOOKS = new Set(['useSWR', 'useSWRInfinite', 'useSWRImmutable']);
const QUERY_HOOKS = new Set([
  'useQuery',
  'useSuspenseQuery',
  'useInfiniteQuery',
  'useSuspenseInfiniteQuery',
  'useMutation',
]);

interface DataHookBinding {
  label: string;
  mode: 'key' | 'query';
}

function dataHookBinding(specifier: string, kind: string, imported: string | null): DataHookBinding | undefined {
  if (specifier === 'swr') {
    const label = kind === 'Default' || imported === 'default' ? 'useSWR' : imported;
    if (label && KEY_HOOKS.has(label)) return { label, mode: 'key' };
  }
  if ((specifier === '@tanstack/react-query' || specifier === 'react-query') && imported && QUERY_HOOKS.has(imported)) {
    return { label: imported, mode: 'query' };
  }
  return undefined;
}

function collectModuleRecords(
  result: ParseResult,
  source: string,
  facts: SourceFacts,
  exportNames: Set<string>,
): void {
  const seenImports = new Set<string>();
  const addImport = (specifier: string, kind: ImportKind) => {
    const key = `${kind}:${specifier}`;
    if (seenImports.has(key)) return;
    seenImports.add(key);
    facts.imports.push({ specifier, kind });
    if (specifier === 'swr') facts.importsFrom.swr = true;
    if (specifier === '@tanstack/react-query') facts.importsFrom.reactQuery = true;
  };

  for (const entry of result.module.staticImports) {
    const valueEntries = entry.entries.filter((item) => !item.isType);
    if (entry.entries.length > 0 && valueEntries.length === 0) continue;
    addImport(entry.moduleRequest.value, 'static');
    for (const item of valueEntries) {
      const kind = item.importName.kind;
      facts.callGraph.imports[item.localName.value] = {
        specifier: entry.moduleRequest.value,
        imported: kind === 'Default' ? 'default' : kind === 'NamespaceObject' ? '*' : item.importName.name ?? '',
      };
    }
  }

  for (const entry of result.module.dynamicImports) {
    const raw = source.slice(entry.moduleRequest.start, entry.moduleRequest.end);
    const specifier = parseStringLiteral(raw);
    if (specifier) addImport(specifier, 'dynamic');
  }

  for (const statement of result.module.staticExports) {
    const valueEntries = statement.entries.filter((item) => !item.isType);
    for (const entry of valueEntries) {
      const specifier = entry.moduleRequest?.value;
      if (specifier) addImport(specifier, 'export-from');
      if (entry.exportName.kind === 'Name' && entry.exportName.name) {
        exportNames.add(entry.exportName.name);
      } else if (entry.exportName.kind === 'Default') {
        exportNames.add('default');
      }
      const exported = entry.exportName.kind === 'Default' ? 'default' : entry.exportName.name;
      if (!exported) {
        if (specifier) facts.callGraph.stars.push(specifier);
      } else if (specifier) {
        facts.callGraph.exports[exported] = { specifier, imported: entry.importName.name ?? '*' };
      } else {
        facts.callGraph.exports[exported] = entry.localName.name ?? MODULE_SCOPE;
      }
    }
  }
}

interface ScanScope {
  component?: string;
  /** Top-level binding around an unnamed function, as in `const getUser = cache(async () => {})`. */
  owner?: string;
  functionCache?: string;
  functionNode?: AstNode;
}

function mayUseCacheApis(source: string): boolean {
  return source.includes('use cache') || source.includes('cacheLife') || source.includes('cacheTag');
}

/** Child keys that can hold runtime code. TypeScript-only subtrees are skipped. */
const TYPE_ONLY_KEYS = new Set(['typeAnnotation', 'typeParameters', 'returnType', 'typeArguments', 'superTypeArguments', 'implements']);
const CODE_BEARING_TS = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSInstantiationExpression',
  'TSTypeAssertion',
  'TSEnumDeclaration',
  'TSEnumBody',
  'TSEnumMember',
  'TSModuleDeclaration',
  'TSModuleBlock',
  'TSExportAssignment',
  'TSParameterProperty',
]);
const valueKeys: Record<string, readonly string[]> = Object.fromEntries(
  Object.entries(visitorKeys).map(([type, keys]) => [
    type,
    type.startsWith('TS') && !CODE_BEARING_TS.has(type) ? [] : keys.filter((key) => !TYPE_ONLY_KEYS.has(key)),
  ]),
);

function walk(node: unknown, visit: (node: AstNode) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const ast = node as AstNode;
  if (typeof ast.type !== 'string') return;
  visit(ast);
  const keys = valueKeys[ast.type];
  if (!keys) return;
  for (const key of keys) {
    walk(ast[key], visit);
  }
}

function walkScoped(node: unknown, scope: ScanScope, visit: (node: AstNode, scope: ScanScope) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walkScoped(item, scope, visit);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const ast = node as AstNode;
  if (typeof ast.type !== 'string') return;
  visit(ast, scope);
  const next = scopeForChild(ast, scope);
  const keys = valueKeys[ast.type];
  if (!keys) return;
  for (const key of keys) {
    walkScoped(ast[key], next, visit);
  }
}

function scopeForChild(node: AstNode, parent: ScanScope): ScanScope {
  if (parent.functionNode && (parent.functionNode === node || parent.functionNode === unwrap(node))) {
    return parent;
  }
  const bound = bindingFunctionName(node);
  if (bound) {
    const fn = boundFunction(node);
    const own = fn ? leadingCacheDirective(fn) : undefined;
    const next: ScanScope = { component: bound };
    if (own) next.functionCache = own;
    if (fn) next.functionNode = fn;
    return next;
  }
  if (node.type === 'VariableDeclarator' && !parent.component && !parent.owner && !parent.functionNode) {
    const id = node.id as AstNode | undefined;
    if (id?.type === 'Identifier' && typeof id.name === 'string') return { ...parent, owner: id.name };
  }
  if (isFunctionNode(node)) {
    const name = functionOwnName(node) ?? parent.component;
    const own = leadingCacheDirective(node);
    const next: ScanScope = { functionNode: node };
    if (name) next.component = name;
    else if (parent.owner) next.owner = parent.owner;
    if (own) next.functionCache = own;
    return next;
  }
  return parent;
}

function isFunctionNode(node: AstNode | undefined): node is AstNode {
  return node?.type === 'FunctionDeclaration' || node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression';
}

function functionOwnName(node: AstNode): string | undefined {
  if (node.type !== 'FunctionDeclaration' && node.type !== 'FunctionExpression') return undefined;
  const id = node.id as AstNode | null | undefined;
  if (id?.type === 'Identifier' && typeof id.name === 'string') return id.name;
  return undefined;
}

function bindingFunctionName(node: AstNode): string | undefined {
  const fn = boundFunction(node);
  if (!isFunctionNode(fn)) return undefined;
  if (node.type === 'VariableDeclarator' || node.type === 'AssignmentExpression') {
    const id = (node.type === 'VariableDeclarator' ? node.id : node.left) as AstNode | undefined;
    if (id?.type === 'Identifier' && typeof id.name === 'string') return id.name;
    return undefined;
  }
  if (node.type === 'Property' || node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') {
    return methodKeyName(node);
  }
  return undefined;
}

function boundFunction(node: AstNode): AstNode | undefined {
  if (node.type === 'VariableDeclarator') return wrappedComponent(unwrap(node.init as AstNode | undefined));
  if (node.type === 'AssignmentExpression') return unwrap(node.right as AstNode | undefined);
  if (node.type === 'Property' || node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') {
    return unwrap(node.value as AstNode | undefined);
  }
  return undefined;
}

/** The function inside `memo(...)`, `forwardRef(...)`, or both, so its hooks keep the component name. */
function wrappedComponent(node: AstNode | undefined): AstNode | undefined {
  let current = node;
  while (current?.type === 'CallExpression') {
    const name = calleeName(unwrap(current.callee as AstNode | undefined));
    if (name !== 'memo' && name !== 'forwardRef') return node;
    current = argNode(current.arguments, 0);
  }
  return current;
}

function methodKeyName(node: AstNode): string | undefined {
  if (node.computed === true) return undefined;
  const key = node.key as AstNode | undefined;
  if (!key) return undefined;
  if (key.type === 'Identifier' && typeof key.name === 'string') return key.name;
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number')) return String(key.value);
  return undefined;
}

function isCacheDirective(directive: string): boolean {
  return directive === 'use cache' || directive.startsWith('use cache:') || directive.startsWith('use cache ');
}

function leadingCacheDirective(node: AstNode): string | undefined {
  const statements = directiveStatements(node);
  if (!statements) return undefined;
  let found: string | undefined;
  for (const statement of statements) {
    if (!statement || typeof statement !== 'object') break;
    const stmt = statement as AstNode;
    if (stmt.type !== 'ExpressionStatement' || typeof stmt.directive !== 'string') break;
    if (isCacheDirective(stmt.directive)) found = stmt.directive;
  }
  return found;
}

function directiveStatements(node: AstNode): unknown[] | undefined {
  if (node.type === 'Program' && Array.isArray(node.body)) return node.body;
  const body = node.body as AstNode | undefined;
  if (body?.type === 'BlockStatement' && Array.isArray(body.body)) return body.body;
  return undefined;
}

function noteDirective(node: AstNode, facts: SourceFacts): void {
  if (node.type !== 'ExpressionStatement' || typeof node.directive !== 'string') return;
  const directive = node.directive;
  if (directive === 'use client') facts.directives.useClient = true;
  else if (directive === 'use server') facts.directives.useServer = true;
  else if (directive === 'use cache' || directive.startsWith('use cache:') || directive.startsWith('use cache ')) {
    facts.directives.useCache = true;
  }
}

function noteHookCall(node: AstNode, facts: SourceFacts, lineAt: LineLookup, component: string | undefined): void {
  const name = hookCallName(node.callee as AstNode | undefined);
  if (!name) return;
  const start = nodeStart(node);
  if (facts.hookCalls.some((call) => call.start === start && call.name === name)) return;
  const call: HookCallFact = { name, start, line: lineAt(start) };
  if (component) call.component = component;
  facts.hookCalls.push(call);
}

function hookCallName(callee: AstNode | undefined): string | undefined {
  const node = unwrap(callee);
  if (!node) return undefined;
  if (node.type === 'Identifier' && typeof node.name === 'string' && HOOK_CALL.test(node.name)) return node.name;
  const member = memberCallee(node);
  if (member && HOOK_MEMBER.test(member.property)) return member.property;
  return undefined;
}

function noteDataHook(
  node: AstNode,
  facts: SourceFacts,
  lineAt: LineLookup,
  dataHookLocals: Map<string, DataHookBinding>,
  headerLocals: Map<string, 'headers' | 'cookies' | 'draftMode'>,
  cache: string | undefined,
): void {
  const name = calleeName(unwrap(node.callee as AstNode | undefined));
  if (!name) return;
  const start = nodeStart(node);
  const line = lineAt(start);
  const bound = dataHookLocals.get(name);
  if (bound) {
    const target = bound.mode === 'key' ? readKeyTarget(argNode(node.arguments, 0)) : readQueryTarget(argNode(node.arguments, 0));
    pushDataCall(facts, start, line, bound.label, target, null, cache);
    return;
  }
  if (KEY_HOOKS.has(name)) {
    pushDataCall(facts, start, line, name, readKeyTarget(argNode(node.arguments, 0)), null, cache);
    return;
  }
  if (QUERY_HOOKS.has(name)) {
    pushDataCall(facts, start, line, name, readQueryTarget(argNode(node.arguments, 0)), null, cache);
    return;
  }
  const header = headerLocals.get(name);
  if (header === 'headers' || header === 'cookies' || header === 'draftMode') {
    pushDataCall(facts, start, line, `${header}()`, undefined, null, cache);
  }
}

/** Request-time APIs that make an App Router page render per request. */
function noteRequestTime(node: AstNode, facts: SourceFacts, requestTimeLocals: ReadonlySet<string>): void {
  if (node.type === 'CallExpression') {
    const callee = node.callee as AstNode | undefined;
    if (callee?.type === 'Identifier' && typeof callee.name === 'string' && requestTimeLocals.has(callee.name)) {
      facts.calls.requestTime = true;
    }
    return;
  }
  if (node.type === 'MemberExpression') {
    const object = unwrap(node.object as AstNode | undefined);
    const property = node.property as AstNode | undefined;
    if (node.computed !== true && object?.type === 'Identifier' && object.name === 'props' &&
        property?.type === 'Identifier' && property.name === 'searchParams') {
      facts.calls.searchParams = true;
    }
    return;
  }
  if (!isFunctionNode(node) || !Array.isArray(node.params)) return;
  const first = node.params[0] as AstNode | undefined;
  if (first?.type !== 'ObjectPattern' || !Array.isArray(first.properties)) return;
  if (first.properties.some((property) => {
    const item = property as AstNode;
    return item.type === 'Property' && propertyName(item) === 'searchParams';
  })) facts.calls.searchParams = true;
}

/** Record which function calls what, and which function uses a request-time API itself. */
function noteCallGraph(
  node: AstNode,
  facts: SourceFacts,
  headerLocals: ReadonlyMap<string, string>,
  requestTimeLocals: ReadonlySet<string>,
  owner: string,
): void {
  let name: string | undefined;
  if (node.type === 'CallExpression') {
    const callee = unwrap(node.callee as AstNode | undefined);
    const member = callee ? memberCallee(callee) : null;
    if (callee?.type === 'Identifier' && typeof callee.name === 'string') name = callee.name;
    else if (member && Object.hasOwn(facts.callGraph.imports, member.object)) name = `${member.object}.${member.property}`;
    if (!name) return;
    const binding = facts.callGraph.imports[name];
    const api = headerLocals.has(name) && binding?.specifier === 'next/headers'
      ? `${headerLocals.get(name)}()`
      : requestTimeLocals.has(name) ? `${name}()` : undefined;
    if (api) {
      if (!Object.hasOwn(facts.callGraph.requestApis, owner)) facts.callGraph.requestApis[owner] = api;
      return;
    }
  } else if (node.type === 'JSXOpeningElement') {
    const tag = node.name as AstNode | undefined;
    if (tag?.type === 'JSXIdentifier' && typeof tag.name === 'string' && /^[A-Z]/.test(tag.name)) name = tag.name;
  }
  if (!name) return;
  const calls = Object.hasOwn(facts.callGraph.calls, owner) ? facts.callGraph.calls[owner]! : (facts.callGraph.calls[owner] = []);
  if (!calls.includes(name)) calls.push(name);
}

function calleeName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
  return memberCallee(node)?.property;
}

function pushDataCall(
  facts: SourceFacts,
  start: number,
  line: number,
  label: string,
  url?: string | null,
  method?: string | null,
  cache?: string,
  tags?: string[],
): void {
  if (facts.dataCalls.some((call) => call.start === start && call.label === label)) return;
  const call: DataCallFact = { label, line, start };
  if (url !== undefined) call.url = url;
  if (method) call.method = method;
  if (cache) call.cache = cache;
  if (tags && tags.length > 0) call.tags = tags;
  facts.dataCalls.push(call);
}

function readQueryTarget(node: AstNode | undefined): string | null | undefined {
  if (!node) return undefined;
  if (node.type !== 'ObjectExpression') return readKeyTarget(node);
  if (!Array.isArray(node.properties)) return undefined;
  let sawSpread = false;
  for (const property of node.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type === 'SpreadElement') {
      sawSpread = true;
      continue;
    }
    if (prop.type !== 'Property') continue;
    if (propertyName(prop) !== 'queryKey') continue;
    return readKeyTarget(unwrap(prop.value as AstNode | undefined));
  }
  return sawSpread ? null : undefined;
}

function readKeyTarget(node: AstNode | undefined): string | null | undefined {
  if (!node) return undefined;
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') return undefined;
  if (node.type === 'ArrayExpression') return readLiteralList(node);
  const literal = literalString(node);
  if (literal !== undefined) return literal;
  return null;
}

function readLiteralList(node: AstNode): string | null {
  if (!Array.isArray(node.elements)) return null;
  if (node.elements.length === 0) return '[]';
  const parts: string[] = [];
  for (const element of node.elements) {
    if (!element || typeof element !== 'object') return null;
    const item = element as AstNode;
    if (item.type === 'SpreadElement') return null;
    const literal = literalString(unwrap(item));
    if (literal === undefined) return null;
    parts.push(literal);
  }
  return parts.join(' ');
}

function noteCall(
  node: AstNode,
  facts: SourceFacts,
  headerLocals: Map<string, 'headers' | 'cookies' | 'draftMode'>,
  dataHookLocals: Map<string, DataHookBinding>,
  lineAt: LineLookup,
  component: string | undefined,
  cache: string | undefined,
): void {
  if (node.type === 'CallExpression') {
    noteHookCall(node, facts, lineAt, component);
    noteDataHook(node, facts, lineAt, dataHookLocals, headerLocals, cache);
    const callee = node.callee as AstNode | undefined;
    if (!callee) return;
    if (callee.type === 'Identifier' && typeof callee.name === 'string') {
      const name = callee.name;
      if (name === 'fetch') {
        facts.calls.fetch = true;
        noteFetchOptions(node.arguments, facts);
      } else if (name === 'require') {
        const specifier = firstStringArgument(node.arguments);
        if (specifier && !facts.imports.some((item) => item.kind === 'require' && item.specifier === specifier)) {
          facts.imports.push({ specifier, kind: 'require' });
        }
      }
      const header = headerLocals.get(name);
      if (header === 'headers') facts.calls.headers = true;
      if (header === 'cookies') facts.calls.cookies = true;
      if (header === 'draftMode') facts.calls.draftMode = true;
      if (name === 'useSWR') facts.calls.useSWR = true;
      if (name === 'useQuery' || name === 'useMutation' || name === 'useInfiniteQuery') facts.calls.reactQuery = true;
      if (name === 'useEffect') facts.calls.useEffect = true;
      return;
    }

    const member = memberCallee(callee);
    if (!member) return;
    if (member.property === 'useEffect' || member.property === 'useSWR') {
      if (member.property === 'useEffect') facts.calls.useEffect = true;
      if (member.property === 'useSWR') facts.calls.useSWR = true;
    }
    if (member.object === 'NextResponse' && isResponseUsage(member.property)) {
      if (!facts.calls.nextResponse.includes(member.property)) {
        facts.calls.nextResponse.push(member.property);
      }
    }
    if (member.property === 'set' && member.object === 'headers') facts.calls.setHeader = true;
    if (member.property === 'set' && member.object === 'cookies') facts.calls.setCookie = true;
    return;
  }
}

function isResponseUsage(name: string): name is 'rewrite' | 'redirect' | 'next' | 'json' {
  return name === 'rewrite' || name === 'redirect' || name === 'next' || name === 'json';
}

function noteFetchOptions(args: unknown, facts: SourceFacts): void {
  if (!Array.isArray(args)) return;
  for (const arg of args) {
    walk(arg, (node) => {
      if (node.type !== 'Property') return;
      const key = propertyName(node);
      const value = unwrap(node.value as AstNode | undefined);
      if (!key || !value) return;
      if (key === 'cache' && literalString(value) === 'no-store') facts.calls.fetchNoStore = true;
      if (key === 'revalidate' && literalString(value) === '0') facts.calls.fetchRevalidateZero = true;
    });
  }
}

function notePagesMethod(node: AstNode, facts: SourceFacts): void {
  if (node.type === 'BinaryExpression') {
    const operator = node.operator;
    if (operator !== '===' && operator !== '==' && operator !== '!==' && operator !== '!=') return;
    const left = node.left as AstNode | undefined;
    const right = node.right as AstNode | undefined;
    if (!left || !right || !isMethodMember(left)) return;
    const method = literalString(unwrap(right));
    if (method && HTTP_METHODS.has(method as HttpMethod)) {
      facts.pagesApiMethods.push(method as HttpMethod);
    }
    return;
  }
  if (node.type === 'SwitchCase') {
    const test = unwrap(node.test as AstNode | undefined);
    const method = test ? literalString(test) : undefined;
    if (method && HTTP_METHODS.has(method as HttpMethod)) {
      facts.pagesApiMethods.push(method as HttpMethod);
    }
  }
}

function isMethodMember(node: AstNode): boolean {
  if (node.type !== 'MemberExpression') return false;
  const property = node.property as AstNode | undefined;
  return property?.type === 'Identifier' && property.name === 'method' && node.computed !== true;
}

function noteRevalidateProperty(node: AstNode, facts: SourceFacts): void {
  if (node.type !== 'Property') return;
  if (propertyName(node) !== 'revalidate') return;
  const value = literalString(unwrap(node.value as AstNode | undefined));
  if (value !== undefined) facts.revalidateProperties.push(value);
}

function collectExportedValues(program: AstNode, facts: SourceFacts): void {
  const body = program.body;
  if (!Array.isArray(body)) return;
  for (const statement of body) {
    if (!statement || typeof statement !== 'object') continue;
    const node = statement as AstNode;
    if (node.type !== 'ExportNamedDeclaration') continue;
    const declaration = node.declaration as AstNode | null | undefined;
    if (!declaration || declaration.type !== 'VariableDeclaration') continue;
    const declarations = declaration.declarations;
    if (!Array.isArray(declarations)) continue;
    for (const item of declarations) {
      if (!item || typeof item !== 'object') continue;
      const declarator = item as AstNode;
      const id = declarator.id as AstNode | undefined;
      if (!id || id.type !== 'Identifier' || typeof id.name !== 'string') continue;
      const init = unwrap(declarator.init as AstNode | undefined);
      if (!init) continue;
      if (id.name === 'config' && init.type === 'ObjectExpression') {
        facts.middlewareConfig = readMiddlewareConfig(init);
        continue;
      }
      if (id.name === 'dynamicParams') {
        const flag = literalBoolean(init);
        if (flag !== undefined) facts.literals.dynamicParams = flag;
        continue;
      }
      if (id.name === 'ensureStatic') {
        const flag = literalBoolean(init);
        if (flag !== undefined) facts.literals.ensureStatic = flag;
        else {
          const text = literalText(init);
          if (text !== undefined) facts.literals.ensureStatic = text;
        }
        continue;
      }
      if (id.name === 'instant') {
        const instant = readInstantLiteral(init);
        if (instant !== undefined) facts.literals.instant = instant;
        continue;
      }
      if (id.name === 'prefetch') {
        const text = literalText(init);
        if (text !== undefined) facts.literals.prefetch = text;
        continue;
      }
      if (id.name === 'maxDuration') {
        const duration = literalNumber(init);
        if (duration !== undefined) facts.literals.maxDuration = duration;
        continue;
      }
      const literal = literalString(init);
      if (literal === undefined) continue;
      if (id.name === 'revalidate') facts.literals.revalidate = literal;
      else if (id.name === 'dynamic') facts.literals.dynamic = literal;
      else if (id.name === 'runtime') facts.literals.runtime = literal;
      else if (id.name === 'fetchCache') facts.literals.fetchCache = literal;
    }
  }
}

function readMiddlewareConfig(object: AstNode): MiddlewareConfigFact {
  const config: MiddlewareConfigFact = { hasConfig: true, matchers: [], matches: [], unstableAllowDynamic: [] };
  const properties = object.properties;
  if (!Array.isArray(properties)) return config;
  for (const property of properties) {
    if (!property || typeof property !== 'object') continue;
    const node = property as AstNode;
    const key = propertyName(node);
    if (!key) continue;
    const value = unwrap(node.value as AstNode | undefined);
    if (!value) continue;
    if (key === 'matcher') {
      config.matches = readMatcherValue(value);
      config.matchers = config.matches.map((match) => match.path);
    } else if (key === 'runtime') {
      const runtime = literalString(value);
      if (runtime) config.runtime = runtime;
    } else if (key === 'unstable_allowDynamic') {
      config.unstableAllowDynamic = readStringList(value);
    }
  }
  return config;
}

function readMatcherValue(node: AstNode): MiddlewareMatch[] {
  if (node.type === 'ArrayExpression' && Array.isArray(node.elements)) {
    const matches: MiddlewareMatch[] = [];
    for (const element of node.elements) {
      if (!element || typeof element !== 'object') continue;
      const match = readMatcherEntry(element as AstNode);
      if (match) matches.push(match);
    }
    return matches;
  }
  const match = readMatcherEntry(node);
  return match ? [match] : [];
}

function readMatcherEntry(node: AstNode): MiddlewareMatch | undefined {
  const value = unwrap(node);
  if (!value) return undefined;
  const text = literalString(value);
  if (text !== undefined) return { matcher: text, path: text };
  if (value.type === 'ObjectExpression') return readMatcherObject(value);
  return undefined;
}

function readMatcherObject(object: AstNode): MiddlewareMatch | undefined {
  let source: string | undefined;
  let locale: boolean | undefined;
  let has: string[] = [];
  let missing: string[] = [];
  const properties = object.properties;
  if (!Array.isArray(properties)) return undefined;
  for (const property of properties) {
    if (!property || typeof property !== 'object') continue;
    const node = property as AstNode;
    const key = propertyName(node);
    if (!key) continue;
    const value = unwrap(node.value as AstNode | undefined);
    if (!value) continue;
    if (key === 'source') source = literalString(value);
    else if (key === 'locale') {
      const flag = literalBoolean(value);
      if (flag !== undefined) locale = flag;
    } else if (key === 'has') has = readMatchConditions(value);
    else if (key === 'missing') missing = readMatchConditions(value);
  }
  if (!source) return undefined;
  const parts = [source];
  if (locale !== undefined) parts.push(`locale ${String(locale)}`);
  if (has.length > 0) parts.push(`has ${has.join(', ')}`);
  if (missing.length > 0) parts.push(`missing ${missing.join(', ')}`);
  return { path: source, matcher: parts.join(' · ') };
}

function readMatchConditions(node: AstNode): string[] {
  if (node.type !== 'ArrayExpression' || !Array.isArray(node.elements)) return [];
  const parts: string[] = [];
  for (const element of node.elements) {
    if (!element || typeof element !== 'object') continue;
    const object = unwrap(element as AstNode);
    if (!object || object.type !== 'ObjectExpression') continue;
    const formatted = formatMatchCondition(object);
    if (formatted) parts.push(formatted);
  }
  return parts;
}

function formatMatchCondition(object: AstNode): string | undefined {
  let type: string | undefined;
  let key: string | undefined;
  let value: string | undefined;
  const properties = object.properties;
  if (!Array.isArray(properties)) return undefined;
  for (const property of properties) {
    if (!property || typeof property !== 'object') continue;
    const node = property as AstNode;
    const name = propertyName(node);
    if (!name) continue;
    const raw = unwrap(node.value as AstNode | undefined);
    if (!raw) continue;
    const text = literalString(raw);
    if (text === undefined) continue;
    if (name === 'type') type = text;
    else if (name === 'key') key = text;
    else if (name === 'value') value = text;
  }
  if (!type || !key) return undefined;
  return value !== undefined ? `${type} ${key}=${value}` : `${type} ${key}`;
}

function readStringList(node: AstNode): string[] {
  if (node.type === 'ArrayExpression' && Array.isArray(node.elements)) {
    const values: string[] = [];
    for (const element of node.elements) {
      if (!element || typeof element !== 'object') continue;
      const literal = literalString(unwrap(element as AstNode));
      if (literal !== undefined) values.push(literal);
    }
    return values;
  }
  const single = literalString(node);
  return single !== undefined ? [single] : [];
}

function propertyName(node: AstNode): string | undefined {
  if (node.type !== 'Property' || node.computed === true) return undefined;
  const key = node.key as AstNode | undefined;
  if (!key) return undefined;
  if (key.type === 'Identifier' && typeof key.name === 'string') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return undefined;
}

function memberCallee(callee: AstNode): { object: string; property: string } | null {
  if (callee.type !== 'MemberExpression' || callee.computed === true) return null;
  const property = callee.property as AstNode | undefined;
  if (!property || property.type !== 'Identifier' || typeof property.name !== 'string') return null;
  const object = callee.object as AstNode | undefined;
  if (!object) return null;
  if (object.type === 'Identifier' && typeof object.name === 'string') {
    return { object: object.name, property: property.name };
  }
  if (object.type === 'MemberExpression') {
    const inner = object.property as AstNode | undefined;
    if (inner?.type === 'Identifier' && typeof inner.name === 'string') {
      return { object: inner.name, property: property.name };
    }
  }
  return null;
}

function firstStringArgument(args: unknown): string | undefined {
  if (!Array.isArray(args) || !args[0] || typeof args[0] !== 'object') return undefined;
  return literalString(unwrap(args[0] as AstNode));
}

function unwrap(node: AstNode | undefined): AstNode | undefined {
  let current = node;
  while (current && (current.type === 'TSAsExpression' || current.type === 'TSSatisfiesExpression' || current.type === 'ParenthesizedExpression')) {
    const inner = current.expression as AstNode | undefined;
    if (!inner) break;
    current = inner;
  }
  return current;
}

function literalBoolean(node: AstNode | undefined): boolean | undefined {
  if (!node || node.type !== 'Literal' || typeof node.value !== 'boolean') return undefined;
  return node.value;
}

function noteAssetLiteral(node: AstNode, facts: SourceFacts, lineAt: LineLookup): void {
  const value = assetLiteralValue(node);
  if (value !== undefined) {
    addAssetLiteral(value, lineAt(nodeStart(node)), facts);
    return;
  }
  // `${BASE_URL}/logo.png` names a public file after the part known only at runtime.
  if (node.type !== 'TemplateLiteral' || !Array.isArray(node.quasis)) return;
  for (const quasi of (node.quasis as AstNode[]).slice(1)) {
    const tail = (quasi.value as { cooked?: unknown } | undefined)?.cooked;
    if (typeof tail === 'string' && tail.startsWith('/')) addAssetLiteral(tail, lineAt(nodeStart(quasi)), facts);
  }
}

function addAssetLiteral(value: string, line: number, facts: SourceFacts): void {
  if (!mightReferencePublic(value)) return;
  if (facts.assetLiterals.some((item) => item.line === line && item.value === value)) return;
  facts.assetLiterals.push({ value, line });
}

function assetLiteralValue(node: AstNode): string | undefined {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1 &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0
  ) {
    const quasi = node.quasis[0] as AstNode | undefined;
    const cooked = quasi?.value as { cooked?: unknown } | undefined;
    if (typeof cooked?.cooked === 'string') return cooked.cooked;
  }
  return undefined;
}

/** Keep path-like strings. Host URLs and ordinary prose stay out of the asset index. */
function mightReferencePublic(value: string): boolean {
  if (value.length === 0 || value.length > 2000 || value.includes('\n')) return false;
  if (value.includes('public/')) return true;
  if (value.startsWith('/') && !value.startsWith('//') && value.length > 1) return true;
  return /(?:^|[^A-Za-z0-9@])\/(?:[A-Za-z0-9._~@%+-]+\/)*[A-Za-z0-9._~@%+-]+\.[A-Za-z0-9]{1,12}/.test(value);
}

function literalString(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean')) {
    return String(node.value);
  }
  if (node.type === 'TemplateLiteral' && Array.isArray(node.quasis) && node.quasis.length === 1 && Array.isArray(node.expressions) && node.expressions.length === 0) {
    const quasi = node.quasis[0] as AstNode | undefined;
    const cooked = quasi?.value as { cooked?: string } | undefined;
    if (typeof cooked?.cooked === 'string') return cooked.cooked;
  }
  return undefined;
}

function parseStringLiteral(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length < 2) return undefined;
  const quote = trimmed[0];
  if ((quote === '"' || quote === "'" || quote === '`') && trimmed.endsWith(quote)) {
    if (quote === '`' && trimmed.includes('${')) return undefined;
    return trimmed.slice(1, -1);
  }
  return undefined;
}

const HTTP_VERBS: Record<string, string> = {
  get: 'GET',
  post: 'POST',
  put: 'PUT',
  patch: 'PATCH',
  delete: 'DELETE',
  head: 'HEAD',
  options: 'OPTIONS',
};

const FETCH_MODULES = new Set(['node-fetch', 'cross-fetch', 'isomorphic-fetch']);

interface VerbBinding {
  library: OutboundLibrary;
  method: string;
}

interface OutboundBindings {
  fetch: Set<string>;
  clients: Map<string, OutboundLibrary>;
  verbs: Map<string, VerbBinding>;
  requests: Map<string, OutboundLibrary>;
  websockets: Set<string>;
  eventSources: Set<string>;
  xhrCtors: Set<string>;
  xhrInstances: Set<string>;
}

function createOutboundBindings(result: ParseResult): OutboundBindings {
  const bindings: OutboundBindings = {
    fetch: new Set(['fetch']),
    clients: new Map(),
    verbs: new Map(),
    requests: new Map(),
    websockets: new Set(['WebSocket']),
    eventSources: new Set(['EventSource']),
    xhrCtors: new Set(['XMLHttpRequest']),
    xhrInstances: new Set(),
  };

  for (const entry of result.module.staticImports) {
    const spec = entry.moduleRequest.value;
    const client = spec === 'axios' || spec === 'ky' ? spec : undefined;
    for (const binding of entry.entries) {
      if (binding.isType) continue;
      const local = binding.localName.value;
      const imported = binding.importName.name;
      const kind = binding.importName.kind;
      if (client && (kind === 'Default' || kind === 'NamespaceObject' || imported === 'default')) {
        bindings.clients.set(local, client);
      } else if (client && kind === 'Name' && imported && HTTP_VERBS[imported]) {
        const method = HTTP_VERBS[imported];
        if (method) bindings.verbs.set(local, { library: client, method });
      } else if (client && imported === 'request') {
        bindings.requests.set(local, client);
      }
      if (FETCH_MODULES.has(spec) && (kind === 'Default' || imported === 'fetch' || imported === 'default')) {
        bindings.fetch.add(local);
      }
      if (spec === 'ws' && (kind === 'Default' || kind === 'NamespaceObject' || imported === 'WebSocket' || imported === 'default')) {
        bindings.websockets.add(local);
      }
      if (spec === 'eventsource' && (kind === 'Default' || imported === 'EventSource' || imported === 'default')) {
        bindings.eventSources.add(local);
      }
    }
  }

  return bindings;
}

function noteOutbound(
  node: AstNode,
  facts: SourceFacts,
  bindings: OutboundBindings,
  lineAt: LineLookup,
  cache: string | undefined,
): void {
  if (node.type === 'VariableDeclarator' || node.type === 'AssignmentExpression') {
    noteOutboundBinding(node, bindings);
    return;
  }
  if (node.type === 'NewExpression') {
    noteOutboundConstruct(node, facts, bindings, lineAt, cache);
    return;
  }
  if (node.type === 'CallExpression') {
    noteOutboundCall(node, facts, bindings, lineAt, cache);
  }
}

function noteOutboundBinding(node: AstNode, bindings: OutboundBindings): void {
  const name = assignedName(node);
  const value = assignedValue(node);
  if (!name || !value) return;
  const required = requiredSpecifier(value);
  if (required === 'axios' || required === 'ky') bindings.clients.set(name, required);
  else if (required === 'ws') bindings.websockets.add(name);
  else if (required === 'eventsource') bindings.eventSources.add(name);
  else if (required && FETCH_MODULES.has(required)) bindings.fetch.add(name);
  if (isConstruct(value, bindings.xhrCtors)) bindings.xhrInstances.add(name);
}

function noteOutboundConstruct(
  node: AstNode,
  facts: SourceFacts,
  bindings: OutboundBindings,
  lineAt: LineLookup,
  cache: string | undefined,
): void {
  if (isConstruct(node, bindings.websockets)) {
    remember(facts, lineAt, node, withCache({
      protocol: 'websocket',
      library: 'websocket',
      url: readCallUrl(node.arguments, 0),
      method: null,
    }, cache));
    return;
  }
  if (isConstruct(node, bindings.eventSources)) {
    remember(facts, lineAt, node, withCache({
      protocol: 'sse',
      library: 'eventsource',
      url: readCallUrl(node.arguments, 0),
      method: null,
    }, cache));
  }
}

function noteOutboundCall(
  node: AstNode,
  facts: SourceFacts,
  bindings: OutboundBindings,
  lineAt: LineLookup,
  cache: string | undefined,
): void {
  const callee = unwrap(node.callee as AstNode | undefined);
  if (!callee) return;

  if (callee.type === 'Identifier' && typeof callee.name === 'string') {
    const name = callee.name;
    if (bindings.fetch.has(name)) {
      remember(facts, lineAt, node, fetchOutbound(node.arguments, readCallUrl(node.arguments, 0), fetchMethod(node.arguments), cache));
      return;
    }
    const client = bindings.clients.get(name);
    if (client) {
      const config = readRequestConfig(argNode(node.arguments, 0));
      remember(facts, lineAt, node, withCache({ protocol: 'rest', library: client, url: config.url, method: config.method }, cache));
      return;
    }
    const verb = bindings.verbs.get(name);
    if (verb) {
      const call = applyVerb(verb.method, node.arguments);
      remember(facts, lineAt, node, withCache({ protocol: 'rest', library: verb.library, url: call.url, method: call.method }, cache));
      return;
    }
    const request = bindings.requests.get(name);
    if (request) {
      const config = readRequestConfig(argNode(node.arguments, 0));
      remember(facts, lineAt, node, withCache({ protocol: 'rest', library: request, url: config.url, method: config.method }, cache));
    }
    return;
  }

  if (callee.type === 'MemberExpression') {
    const property = callee.property as AstNode | undefined;
    if (property?.type === 'Identifier' && property.name === 'open' && isXhrOpen(callee, bindings)) {
      const method = literalString(argNode(node.arguments, 0));
      remember(facts, lineAt, node, withCache({
        protocol: 'rest',
        library: 'xhr',
        url: readCallUrl(node.arguments, 1),
        method: method ? method.toUpperCase() : null,
      }, cache));
      return;
    }
  }

  const member = memberCallee(callee);
  if (!member) return;

  if (
    member.property === 'fetch' &&
    (member.object === 'window' || member.object === 'globalThis' || member.object === 'self' || bindings.fetch.has(member.object))
  ) {
    remember(facts, lineAt, node, fetchOutbound(node.arguments, readCallUrl(node.arguments, 0), fetchMethod(node.arguments), cache));
    return;
  }

  if (member.property === 'sendBeacon' && member.object === 'navigator') {
    remember(facts, lineAt, node, withCache({
      protocol: 'rest',
      library: 'beacon',
      url: readCallUrl(node.arguments, 0),
      method: 'POST',
    }, cache));
    return;
  }

  const client = bindings.clients.get(member.object);
  const verb = client ? HTTP_VERBS[member.property] : undefined;
  if (client && verb) {
    const call = applyVerb(verb, node.arguments);
    remember(facts, lineAt, node, withCache({ protocol: 'rest', library: client, url: call.url, method: call.method }, cache));
    return;
  }
  if (client && member.property === 'request') {
    const config = readRequestConfig(argNode(node.arguments, 0));
    remember(facts, lineAt, node, withCache({ protocol: 'rest', library: client, url: config.url, method: config.method }, cache));
  }
}

function fetchOutbound(
  args: unknown,
  url: string | null,
  method: string | null,
  cache: string | undefined,
): Omit<OutboundCallFact, 'start' | 'line'> {
  const call = withCache(
    {
      protocol: 'rest',
      library: 'fetch',
      url,
      method,
    },
    joinCache(cache, fetchCacheOption(args)),
  );
  const tags = readNextTags(args);
  return tags ? { ...call, tags } : call;
}

function withCache(
  call: Omit<OutboundCallFact, 'start' | 'line' | 'cache'>,
  cache: string | undefined,
): Omit<OutboundCallFact, 'start' | 'line'> {
  return cache ? { ...call, cache } : call;
}

function joinCache(directive: string | undefined, option: string | undefined): string | undefined {
  if (directive && option) return `${directive}, ${option}`;
  return option ?? directive;
}

function fetchCacheOption(args: unknown): string | undefined {
  const init = argNode(args, 1);
  if (!init || init.type !== 'ObjectExpression' || !Array.isArray(init.properties)) return undefined;
  let cache: string | undefined;
  let revalidate: string | undefined;
  for (const property of init.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property') continue;
    const key = propertyName(prop);
    const value = unwrap(prop.value as AstNode | undefined);
    if (key === 'cache') {
      const printed = printCacheLiteral(value);
      if (printed !== undefined) cache = `cache: ${printed}`;
    } else if (key === 'next') {
      const found = readRevalidateLiteral(value);
      if (found !== undefined) revalidate = `revalidate: ${found}`;
    }
  }
  const parts = [cache, revalidate].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(', ') : undefined;
}

function readRevalidateLiteral(node: AstNode | undefined): string | undefined {
  if (!node || node.type !== 'ObjectExpression' || !Array.isArray(node.properties)) return undefined;
  for (const property of node.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property' || propertyName(prop) !== 'revalidate') continue;
    return printCacheLiteral(unwrap(prop.value as AstNode | undefined));
  }
  return undefined;
}

function printCacheLiteral(node: AstNode | undefined): string | undefined {
  if (!node || node.type !== 'Literal') {
    const text = literalString(node);
    return text === undefined ? undefined : JSON.stringify(text);
  }
  if (typeof node.value === 'string') return JSON.stringify(node.value);
  if (typeof node.value === 'number' || typeof node.value === 'boolean') return String(node.value);
  return undefined;
}

function isXhrOpen(callee: AstNode, bindings: OutboundBindings): boolean {
  if (callee.type !== 'MemberExpression') return false;
  const object = unwrap(callee.object as AstNode | undefined);
  if (!object) return false;
  if (object.type === 'Identifier' && typeof object.name === 'string' && bindings.xhrInstances.has(object.name)) return true;
  return isConstruct(object, bindings.xhrCtors);
}

function applyVerb(method: string, args: unknown): { url: string | null; method: string | null } {
  const url = readCallUrl(args, 0);
  const optionsIndex = method === 'POST' || method === 'PUT' || method === 'PATCH' ? 2 : 1;
  const override = explicitMethod(argNode(args, optionsIndex));
  return { url, method: override === undefined ? method : override };
}

function fetchMethod(args: unknown): string | null {
  if (!Array.isArray(args) || args.length < 2) return 'GET';
  const init = argNode(args, 1);
  if (!init) return 'GET';
  const method = explicitMethod(init);
  if (method === undefined) return init.type === 'ObjectExpression' ? 'GET' : null;
  return method;
}

function readRequestConfig(node: AstNode | undefined): { url: string | null; method: string | null } {
  if (!node) return { url: null, method: null };
  if (node.type !== 'ObjectExpression') {
    const url = readUrl(node);
    return url !== null ? { url, method: 'GET' } : { url: null, method: null };
  }
  const method = explicitMethod(node);
  if (!Array.isArray(node.properties)) return { url: null, method: null };
  let url: string | null = null;
  for (const property of node.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property') return { url: null, method: null };
    const key = propertyName(prop);
    const value = unwrap(prop.value as AstNode | undefined);
    if (key === 'url') url = readUrl(value);
    else if (key === 'baseURL' && url === null) url = readUrl(value);
  }
  return { url, method: method === undefined ? 'GET' : method };
}

/** Undefined when the object has no method key, null when the method is not a literal. */
function explicitMethod(node: AstNode | undefined): string | null | undefined {
  if (!node || node.type !== 'ObjectExpression' || !Array.isArray(node.properties)) return undefined;
  let found: string | null | undefined;
  for (const property of node.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property') return null;
    if (propertyName(prop) !== 'method') continue;
    const literal = literalString(unwrap(prop.value as AstNode | undefined));
    found = literal ? literal.toUpperCase() : null;
  }
  return found;
}

function readCallUrl(args: unknown, index: number): string | null {
  return readUrl(argNode(args, index));
}

function readUrl(node: AstNode | undefined): string | null {
  if (!node) return null;
  const literal = literalString(node);
  if (literal !== undefined) return literal;
  if (node.type === 'NewExpression') {
    const callee = unwrap(node.callee as AstNode | undefined);
    if (callee?.type === 'Identifier' && callee.name === 'URL') return readCallUrl(node.arguments, 0);
  }
  return null;
}

function argNode(args: unknown, index: number): AstNode | undefined {
  if (!Array.isArray(args)) return undefined;
  const arg = args[index];
  if (!arg || typeof arg !== 'object') return undefined;
  const node = arg as AstNode;
  if (node.type === 'SpreadElement') return undefined;
  return unwrap(node);
}

function isConstruct(node: AstNode | undefined, names: Set<string>): boolean {
  if (!node || node.type !== 'NewExpression') return false;
  const callee = unwrap(node.callee as AstNode | undefined);
  if (!callee) return false;
  if (callee.type === 'Identifier' && typeof callee.name === 'string') return names.has(callee.name);
  const member = memberCallee(callee);
  if (!member) return false;
  return (member.object === 'window' || member.object === 'globalThis' || member.object === 'self') && names.has(member.property);
}

function assignedName(node: AstNode): string | undefined {
  const id = (node.type === 'VariableDeclarator' ? node.id : node.left) as AstNode | undefined;
  if (id?.type === 'Identifier' && typeof id.name === 'string') return id.name;
  return undefined;
}

function assignedValue(node: AstNode): AstNode | undefined {
  const value = (node.type === 'VariableDeclarator' ? node.init : node.right) as AstNode | undefined;
  return unwrap(value);
}

function requiredSpecifier(node: AstNode): string | undefined {
  if (node.type !== 'CallExpression') return undefined;
  const callee = node.callee as AstNode | undefined;
  if (callee?.type !== 'Identifier' || callee.name !== 'require') return undefined;
  return firstStringArgument(node.arguments);
}

function remember(
  facts: SourceFacts,
  lineAt: LineLookup,
  node: AstNode,
  call: Omit<OutboundCallFact, 'start' | 'line'>,
): void {
  const start = nodeStart(node);
  if (facts.outboundCalls.some((item) => item.start === start)) return;
  facts.outboundCalls.push({ ...call, start, line: lineAt(start) });
}

function noteEnvRead(node: AstNode, facts: SourceFacts, lineAt: LineLookup): void {
  if (node.type === 'VariableDeclarator') {
    const id = node.id as AstNode | undefined;
    if (!id || id.type !== 'ObjectPattern' || !readsProcessEnv(node.init as AstNode | undefined)) return;
    recordEnvPattern(id, facts, lineAt);
    return;
  }
  if (node.type !== 'MemberExpression' || !readsProcessEnv(node.object as AstNode | undefined)) return;
  const name = envPropertyName(node);
  if (!name) return;
  const property = node.property as AstNode | undefined;
  pushEnvRead(facts, lineAt, property ?? node, name);
}

function readsProcessEnv(node: AstNode | undefined): boolean {
  const current = unwrapEnv(node);
  if (!current) return false;
  if (current.type === 'LogicalExpression' && (current.operator === '||' || current.operator === '??')) {
    return readsProcessEnv(current.left as AstNode);
  }
  return isProcessEnvMember(current);
}

function isProcessEnvMember(node: AstNode): boolean {
  if (node.type !== 'MemberExpression' || envPropertyName(node) !== 'env') return false;
  return isProcessObject(unwrapEnv(node.object as AstNode));
}

function isProcessObject(node: AstNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'Identifier' && node.name === 'process') return true;
  if (node.type !== 'MemberExpression' || envPropertyName(node) !== 'process') return false;
  const object = unwrapEnv(node.object as AstNode);
  return object?.type === 'Identifier' && (object.name === 'globalThis' || object.name === 'global');
}

function envPropertyName(node: AstNode): string | undefined {
  if (node.type !== 'MemberExpression') return undefined;
  if (node.computed === true) return literalEnvName(unwrapEnv(node.property as AstNode));
  const property = node.property as AstNode | undefined;
  if (property?.type === 'Identifier' && typeof property.name === 'string') return property.name;
  if (property?.type === 'Literal' && typeof property.value === 'string') return property.value;
  return undefined;
}

function literalEnvName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if ((node.type === 'Literal' || node.type === 'StringLiteral') && typeof node.value === 'string') return node.value;
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1 &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0
  ) {
    const quasi = node.quasis[0] as AstNode | undefined;
    const cooked = quasi?.value as { cooked?: string } | undefined;
    if (typeof cooked?.cooked === 'string') return cooked.cooked;
  }
  return undefined;
}

function unwrapEnv(node: AstNode | undefined): AstNode | undefined {
  let current = unwrap(node);
  while (
    current &&
    (current.type === 'ChainExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'ParenthesizedExpression')
  ) {
    const inner = current.expression as AstNode | undefined;
    if (!inner) break;
    current = unwrap(inner);
  }
  return current;
}

function recordEnvPattern(pattern: AstNode, facts: SourceFacts, lineAt: LineLookup): void {
  if (!Array.isArray(pattern.properties)) return;
  for (const prop of pattern.properties) {
    if (!prop || typeof prop !== 'object') continue;
    const property = prop as AstNode;
    if (property.type !== 'Property' || property.computed === true) continue;
    const key = property.key as AstNode | undefined;
    if (!key) continue;
    const name =
      key.type === 'Identifier' && typeof key.name === 'string'
        ? key.name
        : (key.type === 'Literal' || key.type === 'StringLiteral') && typeof key.value === 'string'
          ? key.value
          : undefined;
    if (!name) continue;
    pushEnvRead(facts, lineAt, key, name);
  }
}

function pushEnvRead(facts: SourceFacts, lineAt: LineLookup, node: AstNode, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  const start = nodeStart(node);
  if (facts.envReads.some((item) => item.start === start && item.name === trimmed)) return;
  facts.envReads.push({ name: trimmed, start, line: lineAt(start) });
}

function nodeStart(node: AstNode): number {
  return typeof node.start === 'number' ? node.start : 0;
}

const CACHE_DIRECTIVES = new Set(['use cache', 'use cache: private', 'use cache: remote']);

function exactCacheDirective(value: string | undefined): CacheFunctionFact['directive'] | undefined {
  if (value && CACHE_DIRECTIVES.has(value)) return value as CacheFunctionFact['directive'];
  return undefined;
}

function literalText(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (
    node.type === 'TemplateLiteral' &&
    Array.isArray(node.quasis) &&
    node.quasis.length === 1 &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0
  ) {
    const quasi = node.quasis[0] as AstNode | undefined;
    const cooked = quasi?.value as { cooked?: string } | undefined;
    if (typeof cooked?.cooked === 'string') return cooked.cooked;
  }
  return undefined;
}

function literalNumber(node: AstNode | undefined): number | undefined {
  if (!node || node.type !== 'Literal' || typeof node.value !== 'number' || !Number.isFinite(node.value)) return undefined;
  return node.value;
}

function readInstantLiteral(node: AstNode): boolean | { level: string } | undefined {
  const flag = literalBoolean(node);
  if (flag !== undefined) return flag;
  if (node.type !== 'ObjectExpression' || !Array.isArray(node.properties)) return undefined;
  let level: string | undefined;
  for (const property of node.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property' || propertyName(prop) !== 'level') continue;
    const text = literalText(unwrap(prop.value as AstNode | undefined));
    if (text !== undefined) level = text;
  }
  return level !== undefined ? { level } : undefined;
}

function readNextTags(args: unknown): string[] | undefined {
  const init = argNode(args, 1);
  if (!init || init.type !== 'ObjectExpression' || !Array.isArray(init.properties)) return undefined;
  for (const property of init.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property' || propertyName(prop) !== 'next') continue;
    const next = unwrap(prop.value as AstNode | undefined);
    if (!next || next.type !== 'ObjectExpression' || !Array.isArray(next.properties)) return undefined;
    for (const inner of next.properties) {
      if (!inner || typeof inner !== 'object') continue;
      const tagProp = inner as AstNode;
      if (tagProp.type !== 'Property' || propertyName(tagProp) !== 'tags') continue;
      const tags = readTagList(unwrap(tagProp.value as AstNode | undefined));
      return tags.length > 0 ? tags : undefined;
    }
  }
  return undefined;
}

function readTagList(node: AstNode | undefined): string[] {
  if (!node) return [];
  const single = literalText(node);
  if (single !== undefined) return [single];
  if (node.type !== 'ArrayExpression' || !Array.isArray(node.elements)) return [];
  const tags: string[] = [];
  for (const element of node.elements) {
    if (!element || typeof element !== 'object') continue;
    const item = element as AstNode;
    if (item.type === 'SpreadElement') continue;
    const text = literalText(unwrap(item));
    if (text !== undefined) tags.push(text);
  }
  return tags;
}

interface CacheFrame {
  site: CacheFunctionFact | null;
  top: boolean;
  moduleDirective?: CacheFunctionFact['directive'];
  functionName?: string;
}

interface IntroducedFunction {
  fn: AstNode;
  name?: string;
  bindable: boolean;
}

function collectCacheFunctions(program: AstNode, lineAt: LineLookup, result: ParseResult): CacheFunctionFact[] {
  const lifeNames = new Set(['cacheLife']);
  const tagNames = new Set(['cacheTag']);
  for (const entry of result.module.staticImports) {
    if (entry.moduleRequest.value !== 'next/cache') continue;
    for (const binding of entry.entries) {
      if (binding.isType) continue;
      const imported = binding.importName.name;
      const local = binding.localName.value;
      if (!local) continue;
      if (imported === 'cacheLife') lifeNames.add(local);
      if (imported === 'cacheTag') tagNames.add(local);
    }
  }

  const moduleDirective = exactCacheDirective(leadingCacheDirective(program));
  const moduleStmt = cacheDirectiveStatement(program);
  const moduleSite: CacheFunctionFact = {
    line: moduleStmt ? lineAt(nodeStart(moduleStmt)) : 1,
    start: moduleStmt ? nodeStart(moduleStmt) : 0,
    cacheLife: [],
    cacheTag: [],
  };
  if (moduleDirective) moduleSite.directive = moduleDirective;

  const sites: CacheFunctionFact[] = [];
  const seen = new Set<AstNode>();
  const root: CacheFrame = { site: moduleSite, top: true, moduleDirective };

  const walkCache = (node: unknown, frame: CacheFrame): void => {
    if (Array.isArray(node)) {
      for (const item of node) walkCache(item, frame);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const ast = node as AstNode;
    if (typeof ast.type !== 'string') return;

    const introduced = introducedFunction(ast);
    let next = frame;
    if (introduced && !seen.has(introduced.fn)) {
      seen.add(introduced.fn);
      next = childCacheFrame(introduced, frame, lineAt, sites);
    }
    if (ast.type === 'ClassDeclaration' || ast.type === 'ClassExpression') {
      next = { ...next, top: false };
    }
    if (ast.type === 'CallExpression') noteCacheCall(ast, next, lineAt, sites, lifeNames, tagNames);

    const keys = valueKeys[ast.type];
    if (!keys) return;
    for (const key of keys) walkCache(ast[key], next);
  };

  walkCache(program, root);

  const carried = Boolean(moduleSite.directive) && sites.some((site) => site.directive === moduleSite.directive);
  const moduleHasLiterals = moduleSite.cacheLife.length > 0 || moduleSite.cacheTag.length > 0;
  if (moduleHasLiterals || (moduleSite.directive && !carried)) sites.unshift(moduleSite);

  return sites
    .filter((site) => Boolean(site.directive) || site.cacheLife.length > 0 || site.cacheTag.length > 0)
    .sort((a, b) => a.start - b.start || (a.name ?? '').localeCompare(b.name ?? ''));
}

function cacheDirectiveStatement(node: AstNode): AstNode | undefined {
  const statements = directiveStatements(node);
  if (!statements) return undefined;
  for (const statement of statements) {
    if (!statement || typeof statement !== 'object') break;
    const stmt = statement as AstNode;
    if (stmt.type !== 'ExpressionStatement' || typeof stmt.directive !== 'string') break;
    if (exactCacheDirective(stmt.directive)) return stmt;
  }
  return undefined;
}

function withIntroducedName(fn: AstNode, name: string | undefined, bindable: boolean): IntroducedFunction {
  return name ? { fn, name, bindable } : { fn, bindable };
}

function introducedFunction(node: AstNode): IntroducedFunction | null {
  if (node.type === 'FunctionDeclaration') {
    return withIntroducedName(node, functionOwnName(node), true);
  }
  if (node.type === 'VariableDeclarator') {
    const fn = boundFunction(node);
    if (isFunctionNode(fn)) return withIntroducedName(fn, bindingFunctionName(node), true);
  }
  if (node.type === 'ExportDefaultDeclaration') {
    const declaration = node.declaration as AstNode | undefined;
    if (declaration?.type === 'FunctionDeclaration') return null;
    const fn = unwrap(declaration);
    if (isFunctionNode(fn)) return withIntroducedName(fn, functionOwnName(fn), true);
  }
  if (node.type === 'MethodDefinition' || node.type === 'Property') {
    const fn = boundFunction(node);
    if (!isFunctionNode(fn) || !exactCacheDirective(leadingCacheDirective(fn))) return null;
    return withIntroducedName(fn, methodKeyName(node), false);
  }
  if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
    return withIntroducedName(node, functionOwnName(node), false);
  }
  return null;
}

function childCacheFrame(
  introduced: IntroducedFunction,
  frame: CacheFrame,
  lineAt: LineLookup,
  sites: CacheFunctionFact[],
): CacheFrame {
  const own = exactCacheDirective(leadingCacheDirective(introduced.fn));
  const inherited = !own && introduced.bindable && frame.top ? frame.moduleDirective : undefined;
  const directive = own ?? inherited;
  const name = introduced.name ?? frame.functionName;
  if (!directive) {
    const next: CacheFrame = { site: introduced.bindable ? null : frame.site, top: false };
    if (frame.moduleDirective) next.moduleDirective = frame.moduleDirective;
    if (name) next.functionName = name;
    return next;
  }
  const statement = own ? cacheDirectiveStatement(introduced.fn) : undefined;
  const site: CacheFunctionFact = {
    line: statement ? lineAt(nodeStart(statement)) : lineAt(nodeStart(introduced.fn)),
    start: statement ? nodeStart(statement) : nodeStart(introduced.fn),
    cacheLife: [],
    cacheTag: [],
    directive,
  };
  if (introduced.name) site.name = introduced.name;
  sites.push(site);
  const next: CacheFrame = { site, top: false };
  if (frame.moduleDirective) next.moduleDirective = frame.moduleDirective;
  if (introduced.name) next.functionName = introduced.name;
  return next;
}

function noteCacheCall(
  node: AstNode,
  frame: CacheFrame,
  lineAt: LineLookup,
  sites: CacheFunctionFact[],
  lifeNames: Set<string>,
  tagNames: Set<string>,
): void {
  const callee = unwrap(node.callee as AstNode | undefined);
  const name = calleeName(callee);
  if (!name) return;
  if (lifeNames.has(name)) {
    const printed = readCacheLifeArg(argNode(node.arguments, 0));
    if (!printed) return;
    ensureCacheSite(frame, node, lineAt, sites).cacheLife.push(printed);
    return;
  }
  if (!tagNames.has(name)) return;
  const tags = readCacheTagArgs(node.arguments);
  if (tags.length === 0) return;
  ensureCacheSite(frame, node, lineAt, sites).cacheTag.push(...tags);
}

function ensureCacheSite(frame: CacheFrame, node: AstNode, lineAt: LineLookup, sites: CacheFunctionFact[]): CacheFunctionFact {
  if (frame.site) {
    const site = frame.site;
    if (!site.directive && site.cacheLife.length === 0 && site.cacheTag.length === 0) {
      site.line = lineAt(nodeStart(node));
      site.start = nodeStart(node);
    }
    return site;
  }
  const site: CacheFunctionFact = {
    line: lineAt(nodeStart(node)),
    start: nodeStart(node),
    cacheLife: [],
    cacheTag: [],
  };
  if (frame.functionName) site.name = frame.functionName;
  frame.site = site;
  sites.push(site);
  return site;
}

function readCacheLifeArg(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  const text = literalText(node);
  if (text !== undefined) return text;
  if (node.type !== 'ObjectExpression' || !Array.isArray(node.properties)) return undefined;
  const parts: string[] = [];
  for (const property of node.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property') continue;
    const key = propertyName(prop);
    if (!key) continue;
    const printed = printCacheLiteral(unwrap(prop.value as AstNode | undefined));
    if (printed === undefined) continue;
    parts.push(`${key}: ${printed}`);
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

function readCacheTagArgs(args: unknown): string[] {
  if (!Array.isArray(args)) return [];
  const tags: string[] = [];
  for (const arg of args) {
    if (!arg || typeof arg !== 'object') continue;
    const node = arg as AstNode;
    if (node.type === 'SpreadElement') continue;
    const text = literalText(unwrap(node));
    if (text !== undefined) tags.push(text);
  }
  return tags;
}

export interface MetadataCodeFacts {
  generateImageMetadata: boolean;
  generateSitemaps: boolean;
  size?: { width: number; height: number };
  contentType?: string;
  alt?: string;
}

export interface NextConfigLiterals {
  cacheComponents?: boolean;
  partialPrefetching?: boolean;
  distDir?: string;
  basePath?: string;
  remotePatterns: RemotePattern[];
}

export function readMetadataCode(filename: string, source: string): MetadataCodeFacts {
  const facts: MetadataCodeFacts = { generateImageMetadata: false, generateSitemaps: false };
  try {
    const lang = langFor(filename);
    const result = parseSync(filename, source, { lang, sourceType: 'module', astType: 'ts' });
    for (const statement of result.module.staticExports) {
      for (const entry of statement.entries) {
        if (entry.isType) continue;
        if (entry.exportName.kind !== 'Name' || !entry.exportName.name) continue;
        if (entry.exportName.name === 'generateImageMetadata') facts.generateImageMetadata = true;
        if (entry.exportName.name === 'generateSitemaps') facts.generateSitemaps = true;
      }
    }
    const program = result.program as unknown as AstNode;
    const body = program.body;
    if (!Array.isArray(body)) return facts;
    for (const statement of body) {
      if (!statement || typeof statement !== 'object') continue;
      const node = statement as AstNode;
      if (node.type !== 'ExportNamedDeclaration') continue;
      const declaration = node.declaration as AstNode | null | undefined;
      if (!declaration || declaration.type !== 'VariableDeclaration' || !Array.isArray(declaration.declarations)) continue;
      for (const item of declaration.declarations) {
        if (!item || typeof item !== 'object') continue;
        const declarator = item as AstNode;
        const id = declarator.id as AstNode | undefined;
        if (!id || id.type !== 'Identifier' || typeof id.name !== 'string') continue;
        const init = unwrap(declarator.init as AstNode | undefined);
        if (!init) continue;
        if (id.name === 'contentType') {
          const text = literalText(init);
          if (text !== undefined) facts.contentType = text;
        } else if (id.name === 'alt') {
          const text = literalText(init);
          if (text !== undefined) facts.alt = text;
        } else if (id.name === 'size') {
          const size = readImageSize(init);
          if (size) facts.size = size;
        }
      }
    }
  } catch {
    return { generateImageMetadata: false, generateSitemaps: false };
  }
  return facts;
}

function readImageSize(node: AstNode): { width: number; height: number } | undefined {
  if (node.type !== 'ObjectExpression' || !Array.isArray(node.properties)) return undefined;
  let width: number | undefined;
  let height: number | undefined;
  for (const property of node.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property') continue;
    const key = propertyName(prop);
    const value = literalNumber(unwrap(prop.value as AstNode | undefined));
    if (value === undefined) continue;
    if (key === 'width') width = value;
    if (key === 'height') height = value;
  }
  if (width === undefined || height === undefined) return undefined;
  return { width, height };
}

export function readNextConfigLiterals(filename: string, source: string): NextConfigLiterals {
  const empty: NextConfigLiterals = { remotePatterns: [] };
  try {
    const lang = langFor(filename);
    const result = parseSync(filename, source, { lang, sourceType: 'module', astType: 'ts' });
    const program = result.program as unknown as AstNode;
    const bindings = new Map<string, AstNode>();
    walk(program, (node) => {
      if (node.type !== 'VariableDeclarator') return;
      const id = node.id as AstNode | undefined;
      if (!id || id.type !== 'Identifier' || typeof id.name !== 'string') return;
      const init = unwrap(node.init as AstNode | undefined);
      if (!init || bindings.has(id.name)) return;
      bindings.set(id.name, init);
    });
    const config = findConfigObject(program, bindings);
    if (!config) return empty;
    return readConfigObject(config, bindings);
  } catch {
    return empty;
  }
}

function findConfigObject(program: AstNode, bindings: Map<string, AstNode>): AstNode | undefined {
  const body = program.body;
  if (!Array.isArray(body)) return undefined;
  let assigned: AstNode | undefined;
  let exported: AstNode | undefined;
  for (const statement of body) {
    if (!statement || typeof statement !== 'object') continue;
    const node = statement as AstNode;
    if (node.type === 'ExportDefaultDeclaration') exported = unwrap(node.declaration as AstNode | undefined);
    if (node.type !== 'ExpressionStatement') continue;
    const expr = node.expression as AstNode | undefined;
    if (expr?.type === 'AssignmentExpression' && isModuleExports(expr.left as AstNode | undefined)) {
      assigned = unwrap(expr.right as AstNode | undefined);
    }
  }
  return resolveConfigObject(exported ?? assigned, bindings, 0);
}

function isModuleExports(node: AstNode | undefined): boolean {
  if (!node || node.type !== 'MemberExpression' || node.computed === true) return false;
  const object = node.object as AstNode | undefined;
  const property = node.property as AstNode | undefined;
  return object?.type === 'Identifier' && object.name === 'module' && property?.type === 'Identifier' && property.name === 'exports';
}

function resolveConfigObject(node: AstNode | undefined, bindings: Map<string, AstNode>, depth: number): AstNode | undefined {
  if (!node || depth > 6) return undefined;
  const value = unwrap(node);
  if (!value) return undefined;
  if (value.type === 'ObjectExpression') return value;
  if (value.type === 'Identifier' && typeof value.name === 'string') {
    return resolveConfigObject(bindings.get(value.name), bindings, depth + 1);
  }
  if (value.type === 'CallExpression' && Array.isArray(value.arguments)) {
    for (const arg of value.arguments) {
      if (!arg || typeof arg !== 'object') continue;
      const item = arg as AstNode;
      if (item.type === 'SpreadElement') continue;
      const found = resolveConfigObject(item, bindings, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (isFunctionNode(value)) return resolveConfigObject(returnedExpression(value), bindings, depth + 1);
  return undefined;
}

function returnedExpression(fn: AstNode): AstNode | undefined {
  const body = fn.body as AstNode | undefined;
  if (!body) return undefined;
  if (body.type !== 'BlockStatement') return unwrap(body);
  let found: AstNode | undefined;
  walk(body, (node) => {
    if (found || node.type !== 'ReturnStatement') return;
    const arg = unwrap(node.argument as AstNode | undefined);
    if (arg) found = arg;
  });
  return found;
}

function readConfigObject(object: AstNode, bindings: Map<string, AstNode>): NextConfigLiterals {
  const literals: NextConfigLiterals = { remotePatterns: [] };
  const properties = object.properties;
  if (!Array.isArray(properties)) return literals;
  for (const property of properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property') continue;
    const key = propertyName(prop);
    const value = unwrap(prop.value as AstNode | undefined);
    if (!key || !value) continue;
    if (key === 'cacheComponents') {
      const flag = literalBoolean(value);
      if (flag !== undefined) literals.cacheComponents = flag;
    } else if (key === 'partialPrefetching') {
      const flag = literalBoolean(value);
      if (flag !== undefined) literals.partialPrefetching = flag;
    } else if (key === 'distDir') {
      const directory = literalString(value);
      if (directory) literals.distDir = directory;
    } else if (key === 'basePath') {
      const basePath = literalString(value);
      if (basePath?.startsWith('/')) literals.basePath = basePath;
    } else if (key === 'images') {
      const images = resolveConfigObject(value, bindings, 0);
      if (images) literals.remotePatterns = readRemotePatternList(images, bindings);
    }
  }
  return literals;
}

function readRemotePatternList(images: AstNode, bindings: Map<string, AstNode>): RemotePattern[] {
  const properties = images.properties;
  if (!Array.isArray(properties)) return [];
  let patternNode: AstNode | undefined;
  for (const property of properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property' || propertyName(prop) !== 'remotePatterns') continue;
    patternNode = unwrap(prop.value as AstNode | undefined);
  }
  const array = resolveArray(patternNode, bindings, 0);
  if (!array || !Array.isArray(array.elements)) return [];
  const patterns: RemotePattern[] = [];
  for (const element of array.elements) {
    if (!element || typeof element !== 'object') continue;
    const item = element as AstNode;
    if (item.type === 'SpreadElement') continue;
    const object = resolveConfigObject(item, bindings, 0);
    if (!object) continue;
    const pattern = readRemotePattern(object);
    if (pattern) patterns.push(pattern);
  }
  return patterns;
}

function resolveArray(node: AstNode | undefined, bindings: Map<string, AstNode>, depth: number): AstNode | undefined {
  if (!node || depth > 6) return undefined;
  const value = unwrap(node);
  if (!value) return undefined;
  if (value.type === 'ArrayExpression') return value;
  if (value.type === 'Identifier' && typeof value.name === 'string') return resolveArray(bindings.get(value.name), bindings, depth + 1);
  return undefined;
}

function readRemotePattern(object: AstNode): RemotePattern | undefined {
  if (object.type !== 'ObjectExpression' || !Array.isArray(object.properties)) return undefined;
  const pattern: RemotePattern = {};
  for (const property of object.properties) {
    if (!property || typeof property !== 'object') continue;
    const prop = property as AstNode;
    if (prop.type !== 'Property') continue;
    const key = propertyName(prop);
    if (key !== 'protocol' && key !== 'hostname' && key !== 'pathname') continue;
    const text = literalText(unwrap(prop.value as AstNode | undefined));
    if (text === undefined) continue;
    pattern[key] = text;
  }
  if (!pattern.protocol && !pattern.hostname && !pattern.pathname) return undefined;
  return pattern;
}

function leadingDescription(source: string, comments: Comment[]): string | undefined {
  if (!comments.length) return undefined;
  const offset = source.length - source.trimStart().length;
  const first = comments[0];
  if (!first || first.start > offset + 5) return undefined;
  if (first.type === 'Block') {
    const normalized = first.value
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*\*\s?/, '').trim())
      .filter(Boolean)
      .join(' ');
    return normalized || undefined;
  }
  const normalized = first.value.trim();
  return normalized || undefined;
}
