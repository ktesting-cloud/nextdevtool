export interface RequestPath {
  /** Set for a URL whose host is written out, which is another service. */
  host?: string;
  /** Path parts. A part with `{expression}` is filled in at runtime. */
  segments: string[];
}

/** Read `/api/users/${id}?x=1`, `${origin}/api/users` or `https://host/path`. */
export function readRequestPath(url: string, basePath?: string): RequestPath | undefined {
  let rest = url;
  let host: string | undefined;
  const absolute = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(rest);
  if (absolute) {
    rest = rest.slice(absolute[0].length);
    // A local address in the source is most often the app's own dev server.
    if (!/\{|^(?:localhost|127\.0\.0\.1)(?::|$)/.test(absolute[1]!)) host = absolute[1]!;
  } else {
    rest = rest.replace(/^\{[^}]*\}(?=\/)/, '');
  }
  if (!rest.startsWith('/') && !(absolute && !rest)) return undefined;
  if (!host && basePath && (rest === basePath || rest.startsWith(`${basePath}/`))) rest = rest.slice(basePath.length);
  const segments = splitPath(rest);
  return { ...(host ? { host } : {}), segments };
}

function splitPath(value: string): string[] {
  // `?` and `#` inside `{...}` were removed when the placeholder was written.
  return value.replace(/[?#].*$/, '').split('/').filter(Boolean);
}

/** `[id]`, `[...slug]` and `[[...slug]]` as the scan writes them: `:id`, `*slug`, `*slug?`. */
export function readRoutePattern(value: string): string[] {
  return splitPath(value.replace(/\[\[\.\.\.(\w+)\]\]/g, '*$1').replace(/\[\.\.\.(\w+)\]/g, '*$1').replace(/\[(\w+)\]/g, ':$1'));
}

const isDynamic = (segment: string) => /^(?:[:*]|\{[^}]*\}$)/.test(segment);

/** Does one written URL part fit one literal route part? `links{query}` fits `links`, since the rest can be a query string. */
function fitsLiteral(segment: string, literal: string, last: boolean): boolean {
  if (segment === literal) return true;
  if (!segment.includes('{') || /^\{[^}]*\}$/.test(segment)) return false;
  if (last && segment.replace(/\{[^}]*\}$/, '') === literal) return true;
  return false;
}

/**
 * How closely a request fits a route, or undefined when it does not. A higher
 * number means more literal parts, which is the order Next.js picks routes in.
 */
export function fitRoute(route: string, segments: readonly string[]): number | undefined {
  const parts = route.split('/').filter(Boolean);
  let score = 0;
  for (const [index, part] of parts.entries()) {
    if (part.startsWith('*')) {
      const optional = part.endsWith('?');
      return segments.length > index || (optional && segments.length === index) ? score : undefined;
    }
    const segment = segments[index];
    if (segment === undefined) return undefined;
    if (part.startsWith(':')) {
      score += 1;
      continue;
    }
    if (!fitsLiteral(segment, part, index === segments.length - 1)) return undefined;
    score += 10;
  }
  return parts.length === segments.length ? score : undefined;
}

/** `exact` or `below` when a request falls under a path the reader asked for. */
export function fitPath(wanted: readonly string[], segments: readonly string[]): 'exact' | 'below' | undefined {
  if (segments.length < wanted.length) return undefined;
  for (const [index, part] of wanted.entries()) {
    const segment = segments[index]!;
    if (isDynamic(part) || isDynamic(segment)) continue;
    if (!fitsLiteral(segment, part, index === segments.length - 1)) return undefined;
  }
  return segments.length === wanted.length ? 'exact' : 'below';
}

/** Same route, whatever its parameters are called. */
export function sameRoute(a: readonly string[], b: readonly string[]): boolean {
  const shape = (segment: string) => isDynamic(segment) ? segment[0] === '*' ? '*' : ':' : segment;
  return a.length === b.length && a.every((segment, index) => shape(segment) === shape(b[index]!));
}

/** Can a request go to the wanted path? A part filled in at runtime can be anything, and the last one can hold several parts. */
export function canReach(wanted: readonly string[], segments: readonly string[]): boolean {
  for (const [index, part] of wanted.entries()) {
    if (part.startsWith('*')) return true;
    const segment = segments[index];
    if (segment === undefined) return false;
    if (isDynamic(segment) && index === segments.length - 1) return true;
    if (!isDynamic(part) && !isDynamic(segment) && !fitsLiteral(segment, part, index === segments.length - 1)) return false;
  }
  return segments.length === wanted.length;
}
