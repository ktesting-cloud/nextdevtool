import { access, readFile } from 'node:fs/promises';

export async function pathExists(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false);
}

/** Reads a JSON file. Windows editors can save a byte order mark, which `JSON.parse` rejects. */
export async function readJson(file: string): Promise<unknown> {
  const text = await readFile(file, 'utf8');
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new SyntaxError(`${file}: ${(error as Error).message}`, { cause: error });
  }
}
