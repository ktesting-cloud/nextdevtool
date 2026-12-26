import { createHash } from 'node:crypto';
import type { CodeIndex, IndexedFile } from './codeIndex.js';
import type { Definition } from './fileIndex.js';
import type { SymbolPlace } from './search.js';

/** Key for the code outside every declaration. */
const REST = '';
const IMPORT = /^[ \t]*import\b(?!\s*[.(])[^'"]*(['"])[^'"]*\1[^\n]*$/gm;
const COMMENT = /\/\*[^]*?\*\/|^\s*\/\/.*$/gm;

export interface ChangedCode {
  /** Changed and new declarations, to follow to what uses them. */
  places: SymbolPlace[];
  changed: string[];
  added: string[];
  removed: string[];
  /** Declarations that are gone from a file that is still there. */
  gone: string[];
  /** Changed files with nothing to follow, such as an index file that only passes on names. */
  unfollowed: string[];
}

/** A hash of each top-level declaration, with the imports it uses, and one of the code around them. */
export function hashDeclarations(file: IndexedFile): Map<string, string> {
  const own = file.definitions.filter((item) => item.topLevel);
  const imported = new Map(file.imports.map((item) => [item.local, `${item.specifier}\0${item.imported}`]));
  const parts = new Map<string, string>();
  const add = (key: string, text: string) => parts.set(key, `${parts.get(key) ?? ''}${text}\0`);
  for (const item of own) add(keyOf(item), file.source.slice(item.from, item.end));
  // The same text means something else when a name in it comes from another module.
  for (const token of file.tokens) {
    const source = token.binding === 'module' && token.role !== 'import' ? imported.get(token.name) ?? imported.get(token.object ?? '') : token.object !== undefined ? imported.get(token.object) : undefined;
    if (!source) continue;
    for (const item of own) if (token.start >= item.from && token.start < item.end) add(keyOf(item), source);
  }
  let rest = '';
  let at = 0;
  for (const item of [...own].sort((a, b) => a.from - b.from)) {
    if (item.from > at) rest += file.source.slice(at, item.from);
    at = Math.max(at, item.end);
  }
  rest += file.source.slice(at);
  parts.set(REST, rest.replace(COMMENT, '').replace(IMPORT, '').replace(/[\s;]+/g, ' ').trim());
  return new Map([...parts].map(([key, text]) => [key, createHash('sha1').update(text.replace(/\r\n/g, '\n')).digest('base64')]));
}

function keyOf(item: Definition): string {
  return item.unnamed ? 'default export' : item.name;
}

/** The declarations that differ from an earlier state. Files in `skip` are left out. */
export function findChangedCode(index: CodeIndex, before: ReadonlyMap<string, ReadonlyMap<string, string>>, skip: ReadonlySet<string>): ChangedCode {
  const result: ChangedCode = { places: [], changed: [], added: [], removed: [], gone: [], unfollowed: [] };
  const paths = new Set<string>();
  for (const file of index.files.values()) {
    paths.add(file.path);
    if (skip.has(file.path)) continue;
    const old = before.get(file.path);
    const now = hashDeclarations(file);
    const differs = (key: string) => old?.get(key) !== now.get(key);
    const names = [...new Set([...now.keys(), ...old?.keys() ?? []])].filter(differs);
    if (old && !names.length) continue;
    (old ? result.changed : result.added).push(file.path);
    // Code around the declarations, a 'use client' for example, can change what each of them does.
    const whole = !old || differs(REST);
    const own = file.definitions.filter((item) => item.topLevel && (whole || differs(keyOf(item))));
    result.places.push(...own.map((definition) => ({ file, definition })));
    if (old) result.gone.push(...names.filter((name) => !now.has(name)).map((name) => `${name} (${file.path})`));
    if (!own.length && !names.some((name) => !now.has(name))) result.unfollowed.push(file.path);
  }
  for (const file of before.keys()) if (!paths.has(file)) result.removed.push(file);
  return result;
}
