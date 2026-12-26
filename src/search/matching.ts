/** `userCard2` and `user-card` as lower-case words. */
export function splitWords(value: string): string[] {
  return value
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}$]+/u)
    .filter(Boolean);
}

export interface TextQuery {
  raw: string;
  lower: string;
  words: string[];
  compact: string;
}

export function readQuery(value: string): TextQuery {
  const raw = plainQuotes(value).replace(/\s+/g, ' ').trim();
  const words = splitWords(raw);
  return { raw, lower: raw.toLowerCase(), words, compact: words.join('') };
}

export function plainQuotes(value: string): string {
  return value.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
}

/** Every query word starts a word of the name, in the same order. */
function wordsInOrder(query: readonly string[], name: readonly string[], test: (word: string, query: string) => boolean): boolean {
  let from = 0;
  for (const word of query) {
    const at = name.findIndex((candidate, index) => index >= from && test(candidate, word));
    if (at === -1) return false;
    from = at + 1;
  }
  return query.length > 0;
}

function isSubsequence(short: string, long: string): boolean {
  let at = 0;
  for (const letter of long) if (letter === short[at]) at += 1;
  return at === short.length;
}

/** 0 to 100 for how well an identifier fits. 0 is no match. */
export function scoreName(query: TextQuery, name: string): number {
  if (name === query.raw) return 100;
  const lower = name.toLowerCase();
  if (lower === query.lower) return 95;
  if (!query.compact) return 0;
  const words = splitWords(name);
  const compact = words.join('');
  if (compact === query.compact) return 90;
  if (compact.startsWith(query.compact)) return 75;
  if (wordsInOrder(query.words, words, (word, part) => word.startsWith(part))) return 65;
  if (query.compact.length >= 3 && compact.includes(query.compact)) return 55;
  return 0;
}

/** Match a shortened or partly remembered name, as in `usr card` for `UserCard`. */
export function scoreFuzzy(query: TextQuery, name: string): number {
  if (query.compact.length < 3) return 0;
  const words = splitWords(name);
  const abbreviates = (word: string, part: string) => word[0] === part[0] && isSubsequence(part, word);
  if (wordsInOrder(query.words, words, abbreviates)) return 40;
  const compact = words.join('');
  if (query.compact.length >= 4 && compact[0] === query.compact[0] && query.compact.length * 2 >= compact.length && isSubsequence(query.compact, compact)) return 30;
  return 0;
}

/** 0 to 90 for how well a sentence, string or comment fits. */
export function scoreText(query: TextQuery, value: string): number {
  const lower = plainQuotes(value).toLowerCase();
  const at = lower.indexOf(query.lower);
  if (at !== -1) {
    if (lower.length === query.lower.length) return 90;
    const before = lower[at - 1];
    const after = lower[at + query.lower.length];
    const whole = !(before && /[\p{L}\p{N}]/u.test(before)) && !(after && /[\p{L}\p{N}]/u.test(after));
    if (whole) return at === 0 ? 75 : 65;
    return query.lower.length >= 3 ? 50 : 0;
  }
  if (query.words.length < 2) return 0;
  const words = new Set(splitWords(value));
  return query.words.every((word) => words.has(word)) ? 45 : 0;
}

/** A path filter: `*` and `**` as in a glob, otherwise any part of the path. */
export function pathFilter(pattern: string): (file: string) => boolean {
  const wanted = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!wanted.includes('*')) return (file) => file.toLowerCase().includes(wanted.toLowerCase());
  const source = wanted.split(/(\*\*\/|\*\*|\*)/).map((part) =>
    part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('');
  const expression = new RegExp(`(?:^|/)${source}$`, 'i');
  return (file) => expression.test(file);
}

/** Letters to add, remove or change to turn one text into the other. */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length]!;
}
