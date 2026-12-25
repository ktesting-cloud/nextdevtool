import fs from 'node:fs/promises';
import path from 'node:path';
import { glob } from 'glob';
import { scoreText, type TextQuery } from './matching.js';

export interface TranslationMatch {
  file: string;
  /** Key path in the file, such as `settings.save`. */
  key: string;
  value: string;
  score: number;
  /** File name without its extension, which i18next uses as a namespace. */
  namespace: string;
}

const FOLDERS = '{messages,locales,locale,lang,langs,translations,i18n,dictionaries}';
const MAX_FILE_SIZE = 5_000_000;

/** Message files of an app, read again when they change. */
export class Translations {
  private readonly cache = new Map<string, { stamp: string; entries: [key: string, value: string][] }>();

  constructor(private readonly root: string) {}

  async find(query: TextQuery): Promise<TranslationMatch[]> {
    const files = await glob(`**/${FOLDERS}/**/*.json`, {
      cwd: this.root,
      absolute: true,
      nodir: true,
      ignore: ['**/node_modules/**', '**/.next/**', '**/dist/**', '**/out/**', '**/coverage/**'],
    });
    const matches: TranslationMatch[] = [];
    for (const file of files.sort()) {
      for (const [key, value] of await this.read(file)) {
        const score = scoreText(query, value);
        if (score) matches.push({ file, key, value, score, namespace: path.basename(file, '.json') });
      }
    }
    return matches;
  }

  private async read(file: string): Promise<[string, string][]> {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || stat.size > MAX_FILE_SIZE) return [];
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    const cached = this.cache.get(file);
    if (cached?.stamp === stamp) return cached.entries;
    const entries: [string, string][] = [];
    try {
      collect(JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')), '', entries);
    } catch {
      // A file that is not valid JSON, such as one being saved, has no messages to offer.
    }
    this.cache.set(file, { stamp, entries });
    return entries;
  }
}

function collect(value: unknown, key: string, into: [string, string][]): void {
  if (typeof value === 'string') into.push([key, value]);
  else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) collect(item, key ? `${key}.${name}` : name, into);
  }
}
