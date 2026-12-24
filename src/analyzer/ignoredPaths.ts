import path from 'node:path';

const IGNORED_DIRECTORIES = new Set(['node_modules', '.next', 'dist', 'out', 'coverage', '.git']);

/**
 * A custom `distDir`, relative to the project with forward slashes. Undefined
 * when it is unset or points at the project itself or outside it.
 */
export function buildDirectory(distDir: string | undefined): string | undefined {
  if (!distDir) return undefined;
  const normalized = path.posix.normalize(distDir.replace(/\\/g, '/')).replace(/\/+$/, '');
  if (!normalized || normalized === '.' || normalized.startsWith('..') || path.posix.isAbsolute(normalized) || /^[a-z]:/i.test(normalized)) return undefined;
  return normalized;
}

/** True for a project-relative path inside installed packages or build output. */
export function isIgnoredPath(relativePath: string, buildDir?: string): boolean {
  if (relativePath.split('/').some((segment) => IGNORED_DIRECTORIES.has(segment))) return true;
  return buildDir !== undefined && (relativePath === buildDir || relativePath.startsWith(`${buildDir}/`));
}

/** True for a path the cold scan never lists, which also skips hidden files and folders. */
export function isIgnoredSource(relativePath: string, buildDir?: string): boolean {
  return isIgnoredPath(relativePath, buildDir) || relativePath.split('/').some((segment) => segment.startsWith('.'));
}
