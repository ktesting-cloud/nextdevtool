import type { CodeIndex, IndexedFile } from './codeIndex.js';
import type { CallArgument, CallSite, FactSite, NameRef } from './fileIndex.js';

/** A function that sends a request to a path it is given, such as `request(path)` or `api.get(path)`. */
interface Wrapper {
  /** URL with `{param}` where the given path goes. */
  template: string;
  param: string;
  index: number;
  /** Set when the path is a key of an object argument, as in `request({ url })`. */
  key?: string;
  method?: string;
}

const VERBS: Record<string, string> = { get: 'GET', post: 'POST', put: 'PUT', patch: 'PATCH', delete: 'DELETE', del: 'DELETE', head: 'HEAD' };
const METHOD = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
/** Functions that call one another in a circle would otherwise grow a URL without end. */
const MAX_STEPS = 6;

/**
 * Requests that go through the project's own API client. A function counts as a
 * client when a request in it uses one of its parameters in the URL, directly or
 * through another client, so names play no part. Returns the sites by file, and completes the
 * URLs in `facts` where a base or a constant is known.
 */
export function findClientRequests(index: CodeIndex): Map<string, FactSite[]> {
  const wrappers = new Map<string, Wrapper>();
  const calls = new Map<string, { file: IndexedFile; call: CallSite }[]>();
  const queue: { key: string; step: number }[] = [];
  const found = new Map<string, FactSite[]>();
  const add = (file: IndexedFile, site: FactSite) => {
    const list = found.get(file.absolutePath);
    if (list) list.push(site);
    else found.set(file.absolutePath, [site]);
  };
  const register = (key: string, wrapper: Wrapper, step: number) => {
    if (wrappers.has(key) || step > MAX_STEPS) return;
    wrappers.set(key, wrapper);
    queue.push({ key, step });
  };

  for (const file of index.files.values()) {
    const requests = new Map(file.facts.filter((site) => site.kind === 'fetch').map((site) => [site.start, site]));
    for (const call of file.calls) {
      const site = requests.get(call.start);
      const client = call.callee && findInstance(index, file.absolutePath, call.callee);
      if (client) {
        const { rest } = client;
        const verb = VERBS[rest];
        const target = call.args[0];
        const path = target?.text ?? target?.keys?.url;
        if (path === undefined || (rest && rest !== 'request' && !verb)) continue;
        const base = expand(index, client.file, client.base);
        const url = joinUrl(base, path);
        const method = verb ?? writtenMethod(call) ?? (call.args.length === 1 ? 'GET' : undefined);
        // A call on a client made in the same file is already listed, without the base.
        if (site) site.url = url;
        if (target?.param) register(keyOf(file.absolutePath, target.param.owner), { ...target.param, template: url, ...(method ? { method } : {}) }, 0);
        if (!site && path.replace(/\{[^}]*\}/g, '').includes('/')) add(file, clientSite(call, url, method));
        continue;
      }
      if (site) {
        for (const argument of call.args.slice(0, 2)) {
          if (!argument.param || argument.text === undefined) continue;
          if (!argument.text.replace(/\{[^}]*\}/g, '').replace(/[?#].*$/, '')) site.forwards = true;
          register(keyOf(file.absolutePath, argument.param.owner), {
            ...argument.param,
            template: expand(index, file.absolutePath, argument.text),
            ...(site.method ? { method: site.method } : {}),
          }, 0);
          break;
        }
        if (site.url) site.url = expand(index, file.absolutePath, site.url);
        continue;
      }
      const key = call.callee && resolveFunction(index, file.absolutePath, call.callee);
      if (!key) continue;
      const list = calls.get(key);
      if (list) list.push({ file, call });
      else calls.set(key, [{ file, call }]);
    }
  }

  for (const { key, step } of queue) {
    const wrapper = wrappers.get(key)!;
    for (const { file, call } of calls.get(key) ?? []) {
      const argument = call.args[wrapper.index];
      const text = wrapper.key ? argument?.keys?.[wrapper.key] : argument?.text;
      if (text === undefined) continue;
      const url = wrapper.template.replace(`{${wrapper.param}}`, () => expand(index, file.absolutePath, text));
      const method = wrapper.method ?? writtenMethod(call);
      if (argument?.param) {
        const name = argument.param.owner.split('.').pop()!;
        const known = method ?? VERBS[name];
        register(keyOf(file.absolutePath, argument.param.owner), { ...argument.param, template: url, ...(known ? { method: known } : {}) }, step + 1);
      }
      if (namesPath(wrapper, text)) {
        const verb = VERBS[call.callee!.path.split('.').pop()!];
        const alone = call.args.length <= wrapper.index + 1 && !wrapper.key;
        add(file, clientSite(call, url, method ?? verb ?? (alone ? 'GET' : undefined)));
      }
    }
  }
  return found;
}

/**
 * Is the argument a path, and not an id for a function such as `getLink(id)`?
 * One without a slash counts only right after the base, as in `/api/${path}`.
 */
function namesPath(wrapper: Wrapper, text: string): boolean {
  const written = text.replace(/\{[^}]*\}/g, '');
  if (written.includes('/')) return true;
  const before = wrapper.template.slice(0, wrapper.template.indexOf(`{${wrapper.param}}`)).replace(/\{[^}]*\}/g, '').replace(/^[a-z]+:\/\/[^/]*/i, '');
  return written !== '' && before.endsWith('/') && before.split('/').filter(Boolean).length <= 1;
}

function clientSite(call: CallSite, url: string, method: string | undefined): FactSite {
  return {
    kind: 'fetch', name: `${call.name}()${method ? ` ${method}` : ''}`, start: call.start, url,
    ...(method ? { method } : {}),
    ...(call.scope ? { scope: call.scope } : {}),
  };
}

function writtenMethod(call: CallSite): string | undefined {
  return call.args.map((argument: CallArgument) => argument.keys?.method ?? argument.text).find((text) => text !== undefined && METHOD.test(text));
}

const keyOf = (file: string, name: string) => `${file}\0${name}`;
const join = (...parts: string[]) => parts.filter(Boolean).join('.');

/** The function behind `request`, `api.get` or `makeRequest` from `const { makeRequest } = useApi()`. */
function resolveFunction(index: CodeIndex, file: string, name: NameRef, depth = 0): string | undefined {
  const place = resolveName(index, file, name);
  if (!place || depth > 5) return undefined;
  const source = index.files.get(place.file);
  if (!source) return undefined;
  const [head = '', ...rest] = place.path.split('.');
  const behind = source.instances.get(join(place.local, head)) ?? source.instances.get(place.local);
  if (behind) {
    const member = source.instances.has(join(place.local, head)) ? rest.join('.') : place.path;
    return resolveFunction(index, place.file, { root: behind.root, path: join(behind.path, member) }, depth + 1);
  }
  const key = keyOf(place.file, join(place.local, place.path));
  const parent = source.parents.get(place.local);
  if (parent && place.path && !source.functions.has(join(place.local, place.path))) {
    return resolveFunction(index, place.file, { root: parent, path: place.path }, depth + 1);
  }
  return key;
}

function resolveName(index: CodeIndex, file: string, { root, path }: NameRef): { file: string; local: string; path: string } | undefined {
  const origin = index.originOfLocal(file, root);
  if (!origin) return undefined;
  if (origin.local !== '*') return { ...origin, path };
  const [name = '', ...rest] = path.split('.');
  const member = index.originOfExport(origin.file, name);
  return member && { ...member, path: rest.join('.') };
}

/** An `axios.create()` or `ky.create()` client, and the method called on it. */
function findInstance(index: CodeIndex, file: string, name: NameRef): { file: string; base: string; rest: string } | undefined {
  const place = resolveName(index, file, name);
  const source = place && index.files.get(place.file);
  if (!place || !source?.clients.size) return undefined;
  const parts = join(place.local, place.path).split('.');
  for (let length = parts.length; length > 0; length -= 1) {
    const base = source.clients.get(parts.slice(0, length).join('.'));
    if (base !== undefined) return { file: place.file, base, rest: parts.slice(length).join('.') };
  }
  return undefined;
}

/** Fill in `{API_BASE}` when it names a string constant, here or in the file it is imported from. */
function expand(index: CodeIndex, file: string, text: string, depth = 0): string {
  if (depth > 3 || !text.includes('{')) return text;
  return text.replace(/\{([\w$]+)\}/g, (all, name: string) => {
    const origin = index.originOfLocal(file, name);
    const value = origin && index.files.get(origin.file)?.strings.get(origin.local);
    return value === undefined ? all : expand(index, origin!.file, value, depth + 1);
  });
}

function joinUrl(base: string, url: string): string {
  if (!base || /^[a-z][a-z\d+.-]*:\/\//i.test(url)) return url;
  return `${base.replace(/\/$/, '')}/${url.replace(/^\//, '')}`;
}
