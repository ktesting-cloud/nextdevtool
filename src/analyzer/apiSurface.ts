import type { LineLookup } from './sourceLines.js';
import type { ApiInput, HttpMethod } from '../types.js';

const HTTP_METHODS = new Set<HttpMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const METHOD_PROPS = new Set([
  'get',
  'getAll',
  'has',
  'set',
  'json',
  'formData',
  'text',
  'then',
  'catch',
  'finally',
]);
const GENERIC_BODY = new Set(['json', 'formData', 'text', 'body']);
const INPUT_ORDER: ApiInput['source'][] = ['path', 'query', 'header', 'cookie', 'body', 'argument'];
const SKIP_WALK = new Set(['typeAnnotation', 'returnType', 'decorators', 'typeParameters', 'typeArguments']);

export interface ApiHandlerFact {
  kind: 'http' | 'pages' | 'action';
  name: string;
  line: number;
  inputs: ApiInput[];
  inputsUnknown?: true;
  reexport?: { specifier: string; name: string };
}

interface AstNode {
  type: string;
  [key: string]: unknown;
}

type Bag = 'url' | 'searchParams' | 'headers' | 'cookies' | 'json' | 'form' | 'body' | 'params';

interface ReadContext {
  requestName?: string;
  contextName?: string;
  headerFns: Set<string>;
  cookieFns: Set<string>;
  formNames: Set<string>;
  paramsNames: Set<string>;
  bindings: Map<string, Bag>;
}

/**
 * Route handlers and server actions visible in one file.
 * Methods, names, and request fields come only from syntax in that file.
 */
export function collectApiSurface(program: unknown, lineAt: LineLookup, mayHaveInlineActions = true): ApiHandlerFact[] {
  const root = asNode(program);
  if (!root || root.type !== 'Program' || !Array.isArray(root.body)) return [];
  const body = root.body.map(asNode).filter((node): node is AstNode => Boolean(node));
  const directives = leadingDirectives(body);
  const fileServer = directives.has('use server');
  const fileClient = directives.has('use client');
  const headerFns = new Set<string>();
  const cookieFns = new Set<string>();
  collectHeaderImports(body, headerFns, cookieFns);
  const functions = collectLocalFunctions(body);
  const imports = collectImportedBindings(body);
  const handlers: ApiHandlerFact[] = [];
  const seen = new Set<string>();

  const add = (handler: ApiHandlerFact) => {
    if (handler.kind === 'action' && !handler.name) return;
    if (handler.kind === 'action' && HTTP_METHODS.has(handler.name as HttpMethod)) return;
    const key = `${handler.kind}:${handler.name}:${handler.line}`;
    if (seen.has(key)) return;
    seen.add(key);
    handlers.push(handler);
  };

  for (const stmt of body) {
    if (stmt.type === 'ExportAllDeclaration' && stmt.exportKind !== 'type' && !stmt.exported) {
      add({ kind: 'http', name: '', line: nodeLine(stmt, lineAt), inputs: [], inputsUnknown: true });
    }
    if (stmt.type === 'ExportDefaultDeclaration') {
      const found = resolveFunction(stmt.declaration, functions);
      if (!found) {
        const reference = identifierName(unwrap(asNode(stmt.declaration)));
        const reexport = reference ? imports.get(reference) : undefined;
        add({ kind: 'pages', name: '', line: nodeLine(stmt, lineAt), inputs: [], inputsUnknown: true, ...(reexport ? { reexport } : {}) });
        continue;
      }
      if (fileServer && !fileClient && found.fn.async === true) {
        const name = identifierName(found.fn.id) ?? 'default';
        add({ kind: 'action', name, line: nodeLine(found.fn, lineAt), inputs: readAction(found.fn, headerFns, cookieFns) });
      }
      for (const pages of readPages(found.fn, headerFns, cookieFns)) {
        add({ kind: 'pages', name: pages.name, line: nodeLine(found.fn, lineAt), inputs: pages.inputs });
      }
      continue;
    }
    if (stmt.type !== 'ExportNamedDeclaration') continue;
    if (stmt.exportKind === 'type') continue;
    const specs = asArray(stmt.specifiers).map(asNode).filter((node): node is AstNode => Boolean(node));
    if (stmt.source) {
      for (const spec of specs) {
        if (spec.exportKind === 'type') continue;
        const exported = identifierName(spec.exported);
        if (!exported) continue;
        const line = nodeLine(stmt, lineAt);
        const specifier = literalString(asNode(stmt.source));
        const imported = identifierName(spec.local);
        const reexport = specifier && imported ? { specifier, name: imported } : undefined;
        if (HTTP_METHODS.has(exported as HttpMethod)) {
          add({ kind: 'http', name: exported, line, inputs: [], inputsUnknown: true, ...(reexport ? { reexport } : {}) });
        } else if (exported === 'default') {
          add({ kind: 'pages', name: '', line, inputs: [], inputsUnknown: true, ...(reexport ? { reexport } : {}) });
        } else if (fileServer && !fileClient) {
          add({ kind: 'action', name: exported, line, inputs: [] });
        }
      }
      continue;
    }
    if (stmt.declaration) {
      const declaration = asNode(stmt.declaration);
      if (declaration) {
        for (const name of declarationNames(declaration)) {
          const fn = functions.get(name);
          const line = nodeLine(fn ?? declaration, lineAt);
          if (HTTP_METHODS.has(name as HttpMethod)) {
            add({
              kind: 'http',
              name,
              line,
              inputs: fn ? readHttp(fn, headerFns, cookieFns) : [],
              ...(!fn ? { inputsUnknown: true } : {}),
            });
          } else if (fileServer && !fileClient && fn?.async === true) {
            add({ kind: 'action', name, line, inputs: readAction(fn, headerFns, cookieFns) });
          }
        }
      }
    }
    for (const spec of specs) {
      if (spec.exportKind === 'type') continue;
      const exported = identifierName(spec.exported);
      const local = identifierName(spec.local);
      if (!exported) continue;
      const fn = local ? functions.get(local) : undefined;
      const reexport = local && !fn ? imports.get(local) : undefined;
      const line = nodeLine(fn ?? stmt, lineAt);
      if (HTTP_METHODS.has(exported as HttpMethod)) {
        add({
          kind: 'http',
          name: exported,
          line,
          inputs: fn ? readHttp(fn, headerFns, cookieFns) : [],
          ...(!fn ? { inputsUnknown: true } : {}),
          ...(reexport ? { reexport } : {}),
        });
      } else if (exported === 'default') {
        const handlers = fn ? readPages(fn, headerFns, cookieFns) : [{ name: '', inputs: [], inputsUnknown: true as const }];
        for (const handler of handlers) add({ kind: 'pages', line, ...handler, ...(reexport ? { reexport } : {}) });
      } else if (fileServer && !fileClient && fn?.async === true) {
        add({ kind: 'action', name: exported, line, inputs: readAction(fn, headerFns, cookieFns) });
      }
    }
  }

  if (!fileClient && mayHaveInlineActions) {
    walkActions(body, lineAt, headerFns, cookieFns, add);
  }

  return handlers.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
}

function collectImportedBindings(body: AstNode[]): Map<string, { specifier: string; name: string }> {
  const imports = new Map<string, { specifier: string; name: string }>();
  for (const statement of body) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue;
    const specifier = literalString(asNode(statement.source));
    if (!specifier) continue;
    for (const item of asArray(statement.specifiers)) {
      const binding = asNode(item);
      if (!binding || binding.importKind === 'type') continue;
      const local = identifierName(binding.local);
      const name = binding.type === 'ImportDefaultSpecifier' ? 'default' : identifierName(binding.imported);
      if (local && name) imports.set(local, { specifier, name });
    }
  }
  return imports;
}

function walkActions(
  nodes: unknown,
  lineAt: LineLookup,
  headerFns: Set<string>,
  cookieFns: Set<string>,
  add: (handler: ApiHandlerFact) => void,
): void {
  if (Array.isArray(nodes)) {
    for (const node of nodes) walkActions(node, lineAt, headerFns, cookieFns, add);
    return;
  }
  const node = asNode(nodes);
  if (!node) return;
  if (node.type === 'VariableDeclarator') {
    const name = identifierName(node.id);
    const fn = unwrap(asNode(node.init));
    if (name && fn && isFunction(fn) && fn.async === true && hasUseServer(fn)) {
      add({ kind: 'action', name, line: nodeLine(fn, lineAt), inputs: readAction(fn, headerFns, cookieFns) });
    }
  } else if (isFunction(node) && node.async === true && hasUseServer(node)) {
    const name = identifierName(node.id);
    if (name) {
      add({ kind: 'action', name, line: nodeLine(node, lineAt), inputs: readAction(node, headerFns, cookieFns) });
    }
  }
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') walkActions(value, lineAt, headerFns, cookieFns, add);
  }
}

function collectLocalFunctions(body: AstNode[]): Map<string, AstNode> {
  const map = new Map<string, AstNode>();
  const aliases: { name: string; target: string }[] = [];
  for (const stmt of body) absorbFunctions(stmt, map, aliases);
  for (const alias of aliases) {
    const fn = map.get(alias.target);
    if (fn) map.set(alias.name, fn);
  }
  return map;
}

function absorbFunctions(stmt: AstNode, map: Map<string, AstNode>, aliases: { name: string; target: string }[]): void {
  if (stmt.type === 'FunctionDeclaration') {
    const name = identifierName(stmt.id);
    if (name) map.set(name, stmt);
    return;
  }
  if (stmt.type === 'VariableDeclaration') {
    for (const decl of asArray(stmt.declarations)) {
      const node = asNode(decl);
      if (!node) continue;
      rememberInit(node, map, aliases);
    }
    return;
  }
  if (stmt.type === 'ExportNamedDeclaration') {
    const declaration = asNode(stmt.declaration);
    if (declaration) absorbFunctions(declaration, map, aliases);
    return;
  }
  if (stmt.type === 'ExportDefaultDeclaration') {
    const declaration = asNode(stmt.declaration);
    if (!declaration) return;
    if (isFunction(declaration)) {
      const name = identifierName(declaration.id);
      if (name) map.set(name, declaration);
      map.set('default', declaration);
    }
  }
}

function rememberInit(decl: AstNode, map: Map<string, AstNode>, aliases: { name: string; target: string }[]): void {
  const name = identifierName(decl.id);
  if (!name) return;
  const init = unwrap(asNode(decl.init));
  if (!init) return;
  if (isFunction(init)) {
    map.set(name, init);
    return;
  }
  if (init.type === 'Identifier' && typeof init.name === 'string') aliases.push({ name, target: init.name });
}

function declarationNames(declaration: AstNode): string[] {
  if (declaration.type === 'FunctionDeclaration') {
    const name = identifierName(declaration.id);
    return name ? [name] : [];
  }
  if (declaration.type !== 'VariableDeclaration') return [];
  const names: string[] = [];
  for (const decl of asArray(declaration.declarations)) {
    const name = identifierName(asNode(decl)?.id);
    if (name) names.push(name);
  }
  return names;
}

function resolveFunction(declaration: unknown, functions: Map<string, AstNode>): { fn: AstNode } | undefined {
  const node = unwrap(asNode(declaration));
  if (!node) return;
  if (isFunction(node)) return { fn: node };
  if (node.type === 'Identifier' && typeof node.name === 'string') {
    const fn = functions.get(node.name);
    if (fn) return { fn };
  }
  return;
}

function collectHeaderImports(body: AstNode[], headerFns: Set<string>, cookieFns: Set<string>): void {
  for (const stmt of body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    const source = asNode(stmt.source);
    if (literalString(source) !== 'next/headers') continue;
    for (const spec of asArray(stmt.specifiers)) {
      const node = asNode(spec);
      if (!node || node.type !== 'ImportSpecifier' || node.importKind === 'type') continue;
      const imported = identifierName(node.imported);
      const local = identifierName(node.local);
      if (!local) continue;
      if (imported === 'headers') headerFns.add(local);
      if (imported === 'cookies') cookieFns.add(local);
    }
  }
}

function readPages(
  fn: AstNode,
  headerFns: Set<string>,
  cookieFns: Set<string>,
): { name: string; inputs: ApiInput[] }[] {
  const ctx = createContext(headerFns, cookieFns);
  bindHttpContext(fn, ctx);
  const shared: ApiInput[] = [...ctx.pathFields];
  const methods = new Map<string, ApiInput[]>();
  const body = asNode(fn.body);
  if (body?.type === 'BlockStatement') {
    for (const stmt of asArray(body.body)) consumePagesStatement(stmt, ctx, shared, methods);
  } else if (body) {
    walkNode(body, ctx, shared);
  }
  if (methods.size === 0) return [{ name: '', inputs: cleanup(shared) }];
  return [...methods.entries()].map(([name, inputs]) => ({ name, inputs: cleanup([...shared, ...inputs]) }));
}

function consumePagesStatement(
  statement: unknown,
  ctx: ReadContext,
  shared: ApiInput[],
  methods: Map<string, ApiInput[]>,
): void {
  const stmt = asNode(statement);
  if (!stmt) return;
  if (stmt.type === 'TryStatement') {
    for (const inner of asArray(asNode(stmt.block)?.body)) consumePagesStatement(inner, ctx, shared, methods);
    walkNode(stmt.handler, ctx, shared);
    walkNode(stmt.finalizer, ctx, shared);
    return;
  }
  const allowed = allowedByGuard(stmt, ctx.requestName);
  if (allowed.length) {
    for (const method of allowed) if (!methods.has(method)) methods.set(method, []);
    return;
  }
  const branched = methodBranch(stmt, ctx.requestName);
  if (branched) {
    for (const method of branched.methods) {
      const bucket = methods.get(method) ?? [];
      walkNode(branched.consequent, cloneContext(ctx), bucket);
      methods.set(method, bucket);
    }
    if (branched.alternate) consumePagesStatement(branched.alternate, ctx, shared, methods);
    return;
  }
  const cases = switchBranches(stmt, ctx.requestName);
  if (cases) {
    for (const item of cases) {
      const bucket = methods.get(item.method) ?? [];
      const branch = cloneContext(ctx);
      for (const part of item.statements) walkNode(part, branch, bucket);
      methods.set(item.method, bucket);
    }
    return;
  }
  walkNode(stmt, ctx, shared);
}

function readHttp(fn: AstNode, headerFns: Set<string>, cookieFns: Set<string>): ApiInput[] {
  const ctx = createContext(headerFns, cookieFns);
  bindHttpContext(fn, ctx);
  const bucket = [...ctx.pathFields];
  walkNode(fn.body, ctx, bucket);
  return cleanup(bucket);
}

function readAction(fn: AstNode, headerFns: Set<string>, cookieFns: Set<string>): ApiInput[] {
  const ctx = createContext(headerFns, cookieFns);
  const args = readArguments(fn);
  for (const arg of args) {
    if (arg.detail === 'FormData') ctx.formNames.add(arg.name);
  }
  const bucket = [...args];
  walkNode(fn.body, ctx, bucket);
  return cleanup(bucket);
}

function createContext(headerFns: Set<string>, cookieFns: Set<string>): ReadContext & { pathFields: ApiInput[] } {
  return {
    headerFns,
    cookieFns,
    formNames: new Set(),
    paramsNames: new Set(),
    bindings: new Map(),
    pathFields: [],
  };
}

function cloneContext(ctx: ReadContext): ReadContext {
  return {
    ...(ctx.requestName ? { requestName: ctx.requestName } : {}),
    ...(ctx.contextName ? { contextName: ctx.contextName } : {}),
    headerFns: ctx.headerFns,
    cookieFns: ctx.cookieFns,
    formNames: new Set(ctx.formNames),
    paramsNames: new Set(ctx.paramsNames),
    bindings: new Map(ctx.bindings),
  };
}

function bindHttpContext(fn: AstNode, ctx: ReadContext & { pathFields: ApiInput[] }): void {
  const params = asArray(fn.params).map(asNode).filter((node): node is AstNode => Boolean(node));
  const requestName = bindingName(params[0]);
  if (requestName) ctx.requestName = requestName;
  const second = params[1];
  if (!second) return;
  const secondName = bindingName(second);
  if (secondName) ctx.contextName = secondName;
  if (secondName === 'params') ctx.paramsNames.add(secondName);
  const pattern = second.type === 'AssignmentPattern' ? asNode(second.left) : second;
  if (pattern?.type === 'ObjectPattern') {
    for (const name of patternFields(pattern)) {
      if (name === 'params') ctx.paramsNames.add(name);
    }
  }
  for (const field of paramsTypeFields(second)) ctx.pathFields.push(field);
}

function readArguments(fn: AstNode): ApiInput[] {
  const inputs: ApiInput[] = [];
  for (const param of asArray(fn.params)) {
    const node = asNode(param);
    if (!node) continue;
    if (node.type === 'RestElement') {
      const name = identifierName(asNode(node.argument));
      if (name) inputs.push({ source: 'argument', name, detail: 'rest' });
      continue;
    }
    const binding = node.type === 'AssignmentPattern' ? asNode(node.left) : node;
    if (!binding) continue;
    if (binding.type === 'Identifier' && typeof binding.name === 'string') {
      const detail = simpleType(asNode(binding.typeAnnotation));
      const input: ApiInput = { source: 'argument', name: binding.name };
      if (detail) input.detail = detail;
      inputs.push(input);
      continue;
    }
    if (binding.type === 'ObjectPattern') {
      const fields = typeLiteralFields(asNode(binding.typeAnnotation));
      for (const name of patternFields(binding)) {
        const detail = fields.get(name);
        const input: ApiInput = { source: 'argument', name };
        if (detail) input.detail = detail;
        inputs.push(input);
      }
    }
  }
  return inputs;
}

function paramsTypeFields(param: AstNode): ApiInput[] {
  const annotation = asNode(param.typeAnnotation);
  const type = annotation?.type === 'TSTypeAnnotation' ? asNode(annotation.typeAnnotation) : annotation;
  if (!type) return [];
  const named = bindingName(param);
  if (named === 'params') return fieldsOfParamsType(type);
  return fieldsOfContextType(type);
}

function fieldsOfContextType(type: AstNode): ApiInput[] {
  if (type.type !== 'TSTypeLiteral') return [];
  for (const member of asArray(type.members)) {
    const prop = asNode(member);
    if (!prop || propertyKey(prop) !== 'params') continue;
    const inner = asNode(asNode(prop.typeAnnotation)?.typeAnnotation);
    if (!inner) return [];
    return fieldsOfParamsType(inner);
  }
  return [];
}

function fieldsOfParamsType(type: AstNode): ApiInput[] {
  const inner = unwrapPromise(type) ?? type;
  if (inner.type !== 'TSTypeLiteral') return [];
  const inputs: ApiInput[] = [];
  for (const member of asArray(inner.members)) {
    const prop = asNode(member);
    const name = prop ? propertyKey(prop) : undefined;
    if (!prop || !name) continue;
    const detail = simpleType(asNode(prop.typeAnnotation));
    const input: ApiInput = { source: 'path', name };
    if (detail) input.detail = detail;
    inputs.push(input);
  }
  return inputs;
}

function unwrapPromise(type: AstNode): AstNode | undefined {
  if (type.type !== 'TSTypeReference') return;
  if (identifierName(type.typeName) !== 'Promise') return;
  const args = asNode(type.typeArguments);
  const first = asNode(asArray(args?.params)[0]);
  return first;
}

function walkNode(value: unknown, ctx: ReadContext, bucket: ApiInput[]): void {
  if (Array.isArray(value)) {
    for (const item of value) walkNode(item, ctx, bucket);
    return;
  }
  const node = asNode(value);
  if (!node) return;
  if (isFunction(node)) return;
  if (node.type === 'VariableDeclaration') {
    for (const decl of asArray(node.declarations)) noteDeclarator(decl, ctx, bucket);
    return;
  }
  if (node.type === 'CallExpression') noteCall(node, ctx, bucket);
  if (node.type === 'MemberExpression' || node.type === 'ChainExpression') noteMember(node, ctx, bucket);
  for (const [key, child] of Object.entries(node)) {
    if (SKIP_WALK.has(key)) continue;
    if (child && typeof child === 'object') walkNode(child, ctx, bucket);
  }
}

function noteDeclarator(declaration: unknown, ctx: ReadContext, bucket: ApiInput[]): void {
  const decl = asNode(declaration);
  if (!decl) return;
  if (decl.init) walkNode(decl.init, ctx, bucket);
  const id = asNode(decl.id);
  const init = unwrapAwait(asNode(decl.init));
  if (!id) return;
  if (id.type === 'ObjectPattern') {
    if (init && isJsonCall(init, ctx)) {
      for (const name of patternFields(id)) push(bucket, { source: 'body', name, detail: 'json' });
    }
    if (init && isParamsValue(init, ctx)) {
      for (const name of patternFields(id)) push(bucket, { source: 'path', name });
    }
    const chain = memberChain(init);
    const urlObject = (chain.at(-1) === 'nextUrl' && chain[0] === ctx.requestName) || isRequestUrl(init, ctx) ||
      (init?.type === 'Identifier' && typeof init.name === 'string' && ctx.bindings.get(init.name) === 'url');
    if (id.type === 'ObjectPattern' && urlObject) {
      if (patternFields(id).includes('searchParams')) {
        const local = patternValueName(id, 'searchParams');
        if (local) ctx.bindings.set(local, 'searchParams');
      }
    }
    return;
  }
  if (id.type === 'Identifier' && typeof id.name === 'string' && init) {
    const binding = classify(init, ctx);
    if (binding) ctx.bindings.set(id.name, binding);
  }
}

function noteCall(node: AstNode, ctx: ReadContext, bucket: ApiInput[]): void {
  const callee = unwrap(asNode(node.callee));
  if (!callee || callee.type !== 'MemberExpression') return;
  const property = memberProperty(callee);
  const object = unwrapAwait(asNode(callee.object));
  if (!property || !object) return;
  const key = literalString(argNode(node.arguments, 0));
  if ((property === 'get' || property === 'getAll' || property === 'has') && key) {
    if (isSearchParams(object, ctx)) {
      push(bucket, { source: 'query', name: key });
      return;
    }
    if (isHeaderBag(object, ctx)) {
      push(bucket, { source: 'header', name: key });
      return;
    }
    if (isCookieBag(object, ctx)) {
      push(bucket, { source: 'cookie', name: key });
      return;
    }
    if (isFormBag(object, ctx)) {
      push(bucket, { source: 'body', name: key, detail: 'formData' });
    }
    return;
  }
  if (object.type === 'Identifier' && object.name === ctx.requestName) {
    if (property === 'json') push(bucket, { source: 'body', name: 'json' });
    else if (property === 'formData') push(bucket, { source: 'body', name: 'formData' });
    else if (property === 'text') push(bucket, { source: 'body', name: 'text' });
  }
}

function noteMember(node: AstNode, ctx: ReadContext, bucket: ApiInput[]): void {
  if (node.type === 'ChainExpression') {
    const expression = asNode(node.expression);
    if (expression) noteMember(expression, ctx, bucket);
    return;
  }
  if (node.type !== 'MemberExpression') return;
  const property = memberProperty(node);
  if (!property || METHOD_PROPS.has(property)) return;
  const chain = memberChain(node);
  if (chain[0] === ctx.requestName && chain[1] === 'body' && chain[2] && chain.length === 3) {
    push(bucket, { source: 'body', name: chain[2] });
  }
  if (chain[0] === ctx.requestName && chain[1] === 'query' && chain[2] && chain.length === 3) {
    push(bucket, { source: 'query', name: chain[2] });
  }
  if (chain[0] === ctx.requestName && chain[1] === 'headers' && chain[2] && chain.length === 3) {
    push(bucket, { source: 'header', name: chain[2] });
  }
  const object = unwrap(asNode(node.object));
  if (object?.type !== 'Identifier' || typeof object.name !== 'string') return;
  const bag = ctx.bindings.get(object.name);
  if ((bag === 'json' || bag === 'body') && chain.length === 2) {
    const input: ApiInput = { source: 'body', name: property };
    if (bag === 'json') input.detail = 'json';
    push(bucket, input);
  }
}

function classify(init: AstNode, ctx: ReadContext): Bag | undefined {
  if (init.type === 'NewExpression') {
    const callee = unwrap(asNode(init.callee));
    if (callee?.type === 'Identifier' && callee.name === 'URL') return 'url';
  }
  if (init.type === 'CallExpression') {
    const callee = unwrap(asNode(init.callee));
    if (callee?.type === 'Identifier' && typeof callee.name === 'string') {
      if (ctx.headerFns.has(callee.name)) return 'headers';
      if (ctx.cookieFns.has(callee.name)) return 'cookies';
    }
    if (callee?.type === 'MemberExpression') {
      const property = memberProperty(callee);
      const object = unwrapAwait(asNode(callee.object));
      if (object?.type === 'Identifier' && object.name === ctx.requestName) {
        if (property === 'json') return 'json';
        if (property === 'formData') return 'form';
      }
    }
  }
  if (isParamsValue(init, ctx)) return 'params';
  if (isRequestUrlSearchParams(init, ctx)) return 'searchParams';
  const chain = memberChain(init);
  if (chain.at(-1) === 'searchParams' && isSearchRoot(chain, ctx)) return 'searchParams';
  if (chain.length === 2 && chain[0] === ctx.requestName && chain[1] === 'headers') return 'headers';
  if (chain.length === 2 && chain[0] === ctx.requestName && chain[1] === 'cookies') return 'cookies';
  if (chain.length === 2 && chain[0] === ctx.requestName && chain[1] === 'body') return 'body';
  return;
}

function isJsonCall(node: AstNode, ctx: ReadContext): boolean {
  if (node.type !== 'CallExpression') return false;
  const callee = unwrap(asNode(node.callee));
  if (!callee || callee.type !== 'MemberExpression' || memberProperty(callee) !== 'json') return false;
  const object = unwrapAwait(asNode(callee.object));
  return object?.type === 'Identifier' && object.name === ctx.requestName;
}

function isParamsValue(node: AstNode | undefined, ctx: ReadContext): boolean {
  if (!node) return false;
  if (node.type === 'Identifier' && typeof node.name === 'string') {
    return ctx.paramsNames.has(node.name) || ctx.bindings.get(node.name) === 'params';
  }
  const chain = memberChain(node);
  return chain.length === 2 && chain[1] === 'params' && (chain[0] === ctx.contextName || chain[0] === ctx.requestName);
}

function isSearchParams(object: AstNode, ctx: ReadContext): boolean {
  if (object.type === 'Identifier' && typeof object.name === 'string' && ctx.bindings.get(object.name) === 'searchParams') {
    return true;
  }
  if (isRequestUrlSearchParams(object, ctx)) return true;
  const chain = memberChain(object);
  return chain.at(-1) === 'searchParams' && isSearchRoot(chain, ctx);
}

/** `new URL(request.url).searchParams`, read inline without a local binding. */
function isRequestUrlSearchParams(node: AstNode | undefined, ctx: ReadContext): boolean {
  const member = unwrap(node);
  if (member?.type !== 'MemberExpression' || memberProperty(member) !== 'searchParams') return false;
  return isRequestUrl(unwrap(asNode(member.object)), ctx);
}

function isRequestUrl(node: AstNode | undefined, ctx: ReadContext): boolean {
  if (node?.type !== 'NewExpression') return false;
  const callee = unwrap(asNode(node.callee));
  if (callee?.type !== 'Identifier' || callee.name !== 'URL') return false;
  const chain = memberChain(argNode(node.arguments, 0));
  return Boolean(ctx.requestName) && chain[0] === ctx.requestName && chain[1] === 'url' && chain.length === 2;
}

function isSearchRoot(chain: string[], ctx: ReadContext): boolean {
  const root = chain[0];
  if (!root) return false;
  if (root === ctx.requestName) return true;
  return ctx.bindings.get(root) === 'url';
}

function isHeaderBag(object: AstNode, ctx: ReadContext): boolean {
  if (object.type === 'Identifier' && typeof object.name === 'string' && ctx.bindings.get(object.name) === 'headers') return true;
  if (object.type === 'CallExpression') {
    const callee = unwrap(asNode(object.callee));
    return callee?.type === 'Identifier' && typeof callee.name === 'string' && ctx.headerFns.has(callee.name);
  }
  const chain = memberChain(object);
  return chain.length === 2 && chain[0] === ctx.requestName && chain[1] === 'headers';
}

function isCookieBag(object: AstNode, ctx: ReadContext): boolean {
  if (object.type === 'Identifier' && typeof object.name === 'string' && ctx.bindings.get(object.name) === 'cookies') return true;
  if (object.type === 'CallExpression') {
    const callee = unwrap(asNode(object.callee));
    return callee?.type === 'Identifier' && typeof callee.name === 'string' && ctx.cookieFns.has(callee.name);
  }
  const chain = memberChain(object);
  return chain.length === 2 && chain[0] === ctx.requestName && chain[1] === 'cookies';
}

function isFormBag(object: AstNode, ctx: ReadContext): boolean {
  if (object.type === 'Identifier' && typeof object.name === 'string') {
    if (ctx.formNames.has(object.name) || ctx.bindings.get(object.name) === 'form') return true;
  }
  if (object.type === 'CallExpression') {
    const callee = unwrap(asNode(object.callee));
    if (callee?.type !== 'MemberExpression' || memberProperty(callee) !== 'formData') return false;
    const target = unwrapAwait(asNode(callee.object));
    return target?.type === 'Identifier' && target.name === ctx.requestName;
  }
  return false;
}

function methodBranch(
  stmt: AstNode,
  requestName: string | undefined,
): { methods: HttpMethod[]; consequent: unknown; alternate: unknown } | undefined {
  if (stmt.type !== 'IfStatement') return;
  const methods = methodsInTest(stmt.test, requestName);
  if (!methods.length) return;
  return { methods, consequent: stmt.consequent, alternate: stmt.alternate };
}

function methodsInTest(test: unknown, requestName: string | undefined): HttpMethod[] {
  const node = unwrap(asNode(test));
  if (!node) return [];
  if (node.type === 'LogicalExpression' && (node.operator === '||' || node.operator === '&&')) {
    return uniqueMethods([...methodsInTest(node.left, requestName), ...methodsInTest(node.right, requestName)]);
  }
  const method = methodFromBinary(node, requestName);
  return method ? [method] : [];
}

/** Methods that pass a guard such as `if (req.method !== 'POST') return res.status(405).end()`. */
function allowedByGuard(stmt: AstNode, requestName: string | undefined): HttpMethod[] {
  if (stmt.type !== 'IfStatement' || stmt.alternate || !leavesFunction(asNode(stmt.consequent))) return [];
  return rejectedUnless(stmt.test, requestName);
}

function leavesFunction(node: AstNode | undefined): boolean {
  if (node?.type === 'BlockStatement') return leavesFunction(asNode(asArray(node.body).at(-1)));
  return node?.type === 'ReturnStatement' || node?.type === 'ThrowStatement';
}

function rejectedUnless(test: unknown, requestName: string | undefined): HttpMethod[] {
  const node = unwrap(asNode(test));
  if (!node) return [];
  if (node.type === 'LogicalExpression' && node.operator === '&&') {
    const left = rejectedUnless(node.left, requestName);
    const right = rejectedUnless(node.right, requestName);
    return left.length && right.length ? uniqueMethods([...left, ...right]) : [];
  }
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    const call = unwrap(asNode(node.argument));
    const callee = call?.type === 'CallExpression' ? unwrap(asNode(call.callee)) : undefined;
    const list = callee?.type === 'MemberExpression' && memberProperty(callee) === 'includes' ? unwrap(asNode(callee.object)) : undefined;
    if (list?.type !== 'ArrayExpression' || !isRequestMethod(argNode(call?.arguments, 0), requestName)) return [];
    const methods = asArray(list.elements).map((element) => httpLiteral(unwrap(asNode(element))));
    return methods.every((method) => method !== undefined) ? uniqueMethods(methods) : [];
  }
  const method = methodFromBinary(node, requestName, ['!==', '!=']);
  return method ? [method] : [];
}

function isRequestMethod(node: AstNode | undefined, requestName: string | undefined): boolean {
  if (node?.type !== 'MemberExpression' || memberProperty(node) !== 'method') return false;
  const object = identifierName(unwrap(asNode(node.object)));
  return object !== undefined && (!requestName || object === requestName);
}

function methodFromBinary(node: AstNode, requestName: string | undefined, operators = ['===', '==']): HttpMethod | undefined {
  if (node.type !== 'BinaryExpression') return;
  if (!operators.includes(node.operator as string)) return;
  const left = unwrap(asNode(node.left));
  const right = unwrap(asNode(node.right));
  const method = httpLiteral(right) ?? httpLiteral(left);
  const member = left?.type === 'MemberExpression' ? left : right?.type === 'MemberExpression' ? right : undefined;
  if (!method || !member) return;
  if (memberProperty(member) !== 'method') return;
  const object = unwrap(asNode(member.object));
  if (object?.type !== 'Identifier') return;
  if (requestName && object.name !== requestName) return;
  return method;
}

function switchBranches(
  stmt: AstNode,
  requestName: string | undefined,
): { method: HttpMethod; statements: unknown[] }[] | undefined {
  if (stmt.type !== 'SwitchStatement') return;
  const discriminant = unwrap(asNode(stmt.discriminant));
  if (!discriminant || discriminant.type !== 'MemberExpression' || memberProperty(discriminant) !== 'method') return;
  const object = unwrap(asNode(discriminant.object));
  if (object?.type !== 'Identifier') return;
  if (requestName && object.name !== requestName) return;
  const cases: { method: HttpMethod; statements: unknown[] }[] = [];
  for (const item of asArray(stmt.cases)) {
    const entry = asNode(item);
    if (!entry) continue;
    const method = httpLiteral(unwrap(asNode(entry.test)));
    if (!method) continue;
    cases.push({ method, statements: asArray(entry.consequent) });
  }
  return cases;
}

function uniqueMethods(methods: HttpMethod[]): HttpMethod[] {
  return [...new Set(methods)];
}

function httpLiteral(node: AstNode | undefined): HttpMethod | undefined {
  const value = node ? literalString(node) : undefined;
  if (!value || !HTTP_METHODS.has(value as HttpMethod)) return;
  return value as HttpMethod;
}

function patternFields(pattern: AstNode): string[] {
  if (!Array.isArray(pattern.properties)) return [];
  const names: string[] = [];
  for (const property of pattern.properties) {
    const prop = asNode(property);
    if (!prop || prop.type !== 'Property') continue;
    const name = propertyKey(prop);
    if (name) names.push(name);
  }
  return names;
}

function patternValueName(pattern: AstNode, key: string): string | undefined {
  if (!Array.isArray(pattern.properties)) return;
  for (const property of pattern.properties) {
    const prop = asNode(property);
    if (!prop || prop.type !== 'Property' || propertyKey(prop) !== key) continue;
    return identifierName(prop.value) ?? key;
  }
  return;
}

function propertyKey(node: AstNode): string | undefined {
  if (node.computed === true) return literalString(asNode(node.key));
  const key = asNode(node.key);
  if (key?.type === 'Identifier' && typeof key.name === 'string') return key.name;
  return literalString(key);
}

function typeLiteralFields(annotation: AstNode | undefined): Map<string, string> {
  const fields = new Map<string, string>();
  const type = annotation?.type === 'TSTypeAnnotation' ? asNode(annotation.typeAnnotation) : annotation;
  if (!type || type.type !== 'TSTypeLiteral') return fields;
  for (const member of asArray(type.members)) {
    const prop = asNode(member);
    const name = prop ? propertyKey(prop) : undefined;
    const detail = prop ? simpleType(asNode(prop.typeAnnotation)) : undefined;
    if (name && detail) fields.set(name, detail);
  }
  return fields;
}

function simpleType(annotation: AstNode | undefined): string | undefined {
  if (!annotation) return;
  const type = annotation.type === 'TSTypeAnnotation' ? asNode(annotation.typeAnnotation) : annotation;
  if (!type) return;
  if (type.type === 'TSStringKeyword') return 'string';
  if (type.type === 'TSNumberKeyword') return 'number';
  if (type.type === 'TSBooleanKeyword') return 'boolean';
  if (type.type === 'TSBigIntKeyword') return 'bigint';
  if (type.type === 'TSAnyKeyword') return 'any';
  if (type.type === 'TSUndefinedKeyword') return 'undefined';
  if (type.type === 'TSNullKeyword') return 'null';
  if (type.type === 'TSVoidKeyword') return 'void';
  if (type.type === 'TSUnionType' || type.type === 'TSIntersectionType') {
    const parts = asArray(type.types)
      .map((part) => simpleType(asNode(part)))
      .filter((part): part is string => Boolean(part));
    if (parts.length !== asArray(type.types).length || parts.length === 0) return;
    const joiner = type.type === 'TSUnionType' ? ' | ' : ' & ';
    const text = parts.join(joiner);
    return text.length > 80 ? undefined : text;
  }
  if (type.type === 'TSTypeLiteral') {
    const fields = [...typeLiteralFields(type)].map(([name, detail]) => `${name}: ${detail}`);
    if (!fields.length) return;
    const text = fields.join(', ');
    return text.length > 80 ? undefined : text;
  }
  if (type.type === 'TSTypeReference') {
    const name = identifierName(type.typeName);
    const args = asNode(type.typeArguments);
    const params = asArray(args?.params);
    if (name === 'Promise' && params.length === 1) return simpleType(asNode(params[0]));
    if (name === 'Array' && params.length === 1) {
      const inner = simpleType(asNode(params[0]));
      return inner ? `${inner}[]` : undefined;
    }
    if (name && params.length === 0) return name;
  }
  return;
}

function memberChain(node: AstNode | undefined): string[] {
  const current = unwrapAwait(node);
  if (!current) return [];
  if (current.type === 'ChainExpression') return memberChain(asNode(current.expression));
  if (current.type === 'Identifier' && typeof current.name === 'string') return [current.name];
  if (current.type === 'MemberExpression') {
    const property = memberProperty(current);
    const object = memberChain(asNode(current.object));
    return property ? [...object, property] : object;
  }
  return [];
}

function memberProperty(node: AstNode): string | undefined {
  if (node.computed === true) return literalString(unwrap(asNode(node.property)));
  const property = asNode(node.property);
  if (property?.type === 'Identifier' && typeof property.name === 'string') return property.name;
  return literalString(property);
}

function bindingName(node: AstNode | undefined): string | undefined {
  if (!node) return;
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
  if (node.type === 'AssignmentPattern') return bindingName(asNode(node.left));
  if (node.type === 'ObjectPattern') return patternFields(node).includes('params') ? 'params' : undefined;
  return;
}

function hasUseServer(fn: AstNode): boolean {
  const body = asNode(fn.body);
  if (!body || body.type !== 'BlockStatement') return false;
  for (const stmt of asArray(body.body)) {
    const node = asNode(stmt);
    if (!node) return false;
    if (node.type === 'ExpressionStatement' && typeof node.directive === 'string') {
      if (node.directive === 'use server') return true;
      continue;
    }
    return false;
  }
  return false;
}

function leadingDirectives(body: AstNode[]): Set<string> {
  const found = new Set<string>();
  for (const stmt of body) {
    if (stmt.type === 'ExpressionStatement' && typeof stmt.directive === 'string') {
      found.add(stmt.directive);
      continue;
    }
    break;
  }
  return found;
}

function cleanup(inputs: ApiInput[]): ApiInput[] {
  const specificBody = inputs.some((input) => input.source === 'body' && !GENERIC_BODY.has(input.name));
  const seen = new Map<string, ApiInput>();
  for (const input of inputs) {
    if (!input.name) continue;
    if (specificBody && input.source === 'body' && GENERIC_BODY.has(input.name)) continue;
    const key = `${input.source}\0${input.name}`;
    const existing = seen.get(key);
    if (!existing || (!existing.detail && input.detail)) seen.set(key, input);
  }
  return [...seen.values()].sort((a, b) => {
    const source = INPUT_ORDER.indexOf(a.source) - INPUT_ORDER.indexOf(b.source);
    return source || a.name.localeCompare(b.name);
  });
}

function push(bucket: ApiInput[], input: ApiInput): void {
  bucket.push(input);
}

function isFunction(node: AstNode | undefined): boolean {
  return node?.type === 'FunctionDeclaration' || node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression';
}

function unwrap(node: AstNode | undefined): AstNode | undefined {
  let current = node;
  while (
    current &&
    (current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'ParenthesizedExpression' ||
      current.type === 'ChainExpression')
  ) {
    const inner = asNode(current.expression);
    if (!inner) break;
    current = inner;
  }
  return current;
}

function unwrapAwait(node: AstNode | undefined): AstNode | undefined {
  const current = unwrap(node);
  if (current?.type === 'AwaitExpression') return unwrap(asNode(current.argument));
  return current;
}

function literalString(node: AstNode | undefined): string | undefined {
  if (!node) return;
  if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean')) {
    return String(node.value);
  }
  if (node.type === 'TemplateLiteral' && Array.isArray(node.quasis) && node.quasis.length === 1 && Array.isArray(node.expressions) && node.expressions.length === 0) {
    const quasi = asNode(node.quasis[0]);
    const cooked = quasi?.value as { cooked?: string } | undefined;
    if (typeof cooked?.cooked === 'string') return cooked.cooked;
  }
  return;
}

function argNode(args: unknown, index: number): AstNode | undefined {
  return unwrap(asNode(asArray(args)[index]));
}

function identifierName(node: unknown): string | undefined {
  const current = asNode(node);
  if (current?.type === 'Identifier' && typeof current.name === 'string') return current.name;
  return;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asNode(value: unknown): AstNode | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const node = value as AstNode;
  if (typeof node.type !== 'string') return;
  return node;
}

function nodeLine(node: AstNode, lineAt: LineLookup): number {
  return lineAt(typeof node.start === 'number' ? node.start : 0);
}
