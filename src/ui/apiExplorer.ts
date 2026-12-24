import type { ApiEndpointInfo, ApiInput, HttpMethod } from '../types.js';

export interface TryFieldValues {
  path: Record<string, string>;
  query: Record<string, string>;
  header: Record<string, string>;
  cookie: Record<string, string>;
  body: Record<string, string>;
  rawBody: string;
}

export interface TryDraft {
  method: HttpMethod;
  path: string;
  headers: Record<string, string>;
  body?: string;
}

const BODY_METHODS = new Set<HttpMethod>(['POST', 'PUT', 'PATCH', 'DELETE']);

export function emptyTryValues(): TryFieldValues {
  return { path: {}, query: {}, header: {}, cookie: {}, body: {}, rawBody: '' };
}

export function isListedEndpoint(endpoint: ApiEndpointInfo): boolean {
  return Boolean(endpoint.path || endpoint.action || endpoint.methods.length);
}

/** Replace dynamic segments the route file proved. Returns null when a required param is blank. */
export function fillRoutePath(path: string, params: Readonly<Record<string, string>>): string | null {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('://')) return null;
  const segments = path.split('/');
  const next: string[] = [];
  for (const segment of segments) {
    if (!segment) {
      next.push('');
      continue;
    }
    if (segment.startsWith(':')) {
      const value = params[segment.slice(1)]?.trim() ?? '';
      if (!value) return null;
      next.push(encodeURIComponent(value));
      continue;
    }
    if (segment.startsWith('*')) {
      const optional = segment.endsWith('?');
      const name = optional ? segment.slice(1, -1) : segment.slice(1);
      const value = params[name]?.trim() ?? '';
      if (!value) {
        if (!optional) return null;
        continue;
      }
      const parts = value.split('/').filter(Boolean);
      if (!parts.length) return null;
      next.push(parts.map((part) => encodeURIComponent(part)).join('/'));
      continue;
    }
    next.push(segment);
  }
  const joined = next.join('/') || '/';
  return joined.startsWith('/') ? joined : `/${joined}`;
}

/**
 * Build the try request from fields the source proved.
 * Server actions and handlers with no named method are not sent.
 */
export function buildTryDraft(endpoint: ApiEndpointInfo, values: TryFieldValues, basePath = ''): TryDraft | null {
  const method = endpoint.methods[0];
  if (!method || !endpoint.path || endpoint.source === 'server-action') return null;
  const pathParams = inputsOf(endpoint, 'path');
  const paramValues: Record<string, string> = {};
  for (const input of pathParams) paramValues[input.name] = values.path[input.name] ?? '';
  const routePath = fillRoutePath(endpoint.path, paramValues);
  if (!routePath) return null;
  const filled = basePath && routePath === '/' ? basePath : `${basePath}${routePath}`;

  const params = new URLSearchParams();
  for (const input of inputsOf(endpoint, 'query')) {
    const value = values.query[input.name]?.trim() ?? '';
    if (value) params.set(input.name, value);
  }
  const query = params.toString();
  const path = query ? `${filled}${filled.includes('?') ? '&' : '?'}${query}` : filled;

  const headers: Record<string, string> = {};
  for (const input of inputsOf(endpoint, 'header')) {
    const value = values.header[input.name]?.trim() ?? '';
    if (value) headers[input.name] = value;
  }
  const cookies = inputsOf(endpoint, 'cookie')
    .map((input) => {
      const value = values.cookie[input.name]?.trim() ?? '';
      return value ? `${input.name}=${value}` : '';
    })
    .filter(Boolean);
  if (cookies.length > 0) headers.cookie = cookies.join('; ');

  const draft: TryDraft = { method, path, headers };
  if (!BODY_METHODS.has(method)) return draft;

  const bodyInputs = inputsOf(endpoint, 'body');
  const jsonFields = bodyInputs.filter((input) => input.detail === 'json' && input.name !== 'json');
  const formFields = bodyInputs.filter((input) => input.detail === 'formData' && input.name !== 'formData');
  const wantsJson = jsonFields.length > 0 || bodyInputs.some((input) => input.name === 'json');
  const wantsForm = formFields.length > 0 || bodyInputs.some((input) => input.name === 'formData');
  const wantsText = bodyInputs.some((input) => input.name === 'text' || input.name === 'body');

  if (wantsJson) {
    if (jsonFields.length > 0) {
      const payload: Record<string, string> = {};
      for (const input of jsonFields) {
        const value = values.body[input.name]?.trim() ?? '';
        if (value) payload[input.name] = value;
      }
      if (Object.keys(payload).length > 0) {
        draft.body = JSON.stringify(payload);
        headers['content-type'] = 'application/json';
      }
    } else if (values.rawBody.trim()) {
      draft.body = values.rawBody;
      headers['content-type'] = 'application/json';
    }
    return draft;
  }
  if (wantsForm) {
    if (formFields.length > 0) {
      const payload = new URLSearchParams();
      for (const input of formFields) {
        const value = values.body[input.name]?.trim() ?? '';
        if (value) payload.set(input.name, value);
      }
      const encoded = payload.toString();
      if (encoded) {
        draft.body = encoded;
        headers['content-type'] = 'application/x-www-form-urlencoded';
      }
    } else if (values.rawBody.trim()) {
      draft.body = values.rawBody;
      headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    return draft;
  }
  if (wantsText && values.rawBody.trim()) {
    draft.body = values.rawBody;
    if (bodyInputs.some((input) => input.name === 'text')) headers['content-type'] = 'text/plain';
  }
  return draft;
}

/** A GET of the route path. This does not claim the source exports GET. */
export function buildGetDraft(endpoint: ApiEndpointInfo, values: TryFieldValues, basePath = ''): TryDraft | null {
  if (!endpoint.path || endpoint.source === 'server-action') return null;
  return buildTryDraft({ ...endpoint, methods: ['GET'] }, values, basePath);
}

export function inputsOf(endpoint: ApiEndpointInfo, source: ApiInput['source']): ApiInput[] {
  return (endpoint.request ?? []).filter((input) => input.source === source && input.name);
}

export function endpointLabel(endpoint: ApiEndpointInfo): string {
  return endpoint.path || endpoint.action || '';
}

/** VS Code resolves the editor URI on the developer's machine. */
export function editorSourceUrl(projectRoot: string, file: string, line?: number): string {
  const joined = `${projectRoot}/${file}`.replace(/\\/g, '/');
  const segments: string[] = [];
  for (const part of joined.split('/')) {
    if (part === '..') segments.pop();
    else if (part && part !== '.') segments.push(part);
  }
  const encoded = segments.map((part) => encodeURIComponent(part)).join('/')
    .replace(/^([A-Za-z])%3A(?=\/)/, '$1:');
  return `vscode://file/${encoded}${line && line > 0 ? `:${line}` : ''}`;
}
