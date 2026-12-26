import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { discoverWorkspace, selectWorkspaceApp } from '../analyzer/workspace.js';
import { CodeIndex } from './codeIndex.js';
import { takeBaseline, type Baseline } from './editCheck.js';

/** What the scan reads: source, and the config that decides how imports resolve and routes render. */
const NEEDED = /\.(?:[cm]?[jt]sx?|json)$|(?:^|\/)pnpm-workspace\.yaml$/;

/** The folders of a scanned project, as `CodeIndex` has them. */
export interface ScannedProject { projectRoot: string; workspaceRoot: string; displayRoot: string }

export class GitError extends Error {}

/** The commit a name such as `HEAD` or `main` stands for. */
export async function findCommit(directory: string, ref: string): Promise<string> {
  // The options marker keeps a name that starts with "-" from being read as an option.
  return (await git(directory, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).trim();
}

/** Scan the project as it is in a commit. The files go to a temporary folder, and the project's own files and git index stay as they are. */
export async function scanCommit(project: ScannedProject, commit: string): Promise<Baseline> {
  const { projectRoot, workspaceRoot, displayRoot } = project;
  const prefix = (await git(workspaceRoot, ['rev-parse', '--show-prefix'])).trim();
  const temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nextdevtool-git-')));
  const clean = () => rmSync(temporary, { recursive: true, force: true });
  process.once('exit', clean);
  try {
    const tree = path.join(temporary, 'files');
    const env = { ...process.env, GIT_INDEX_FILE: path.join(temporary, 'index') };
    const names = (await git(workspaceRoot, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit])).split('\0')
      .filter((name) => name.startsWith(prefix) && NEEDED.test(name));
    await git(workspaceRoot, ['read-tree', commit], { env });
    const top = (await git(workspaceRoot, ['rev-parse', '--show-toplevel'])).trim();
    await git(top, ['checkout-index', '-z', '--stdin', `--prefix=${tree.split(path.sep).join('/')}/`], { env, input: names.join('\0') });

    const root = path.join(tree, prefix);
    const workspace = await discoverWorkspace(root);
    const selected = selectWorkspaceApp(workspace, root, path.relative(workspaceRoot, projectRoot) || '.');
    const old = new CodeIndex(selected.directory, workspace, displayRoot, projectRoot);
    await old.refresh();
    return takeBaseline(old);
  } finally {
    process.off('exit', clean);
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

/** Files that differ from a commit, untracked ones included, as absolute paths. */
export async function changedFiles(directory: string, commit: string): Promise<string[]> {
  const [tracked, untracked] = await Promise.all([
    git(directory, ['diff', '--name-only', '--no-renames', '--relative', '-z', commit, '--']),
    git(directory, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  return `${tracked}${untracked}`.split('\0').filter(Boolean).map((name) => path.resolve(directory, name));
}

/** Those of the files that git ignores, such as generated code. */
export async function ignoredFiles(directory: string, files: readonly string[]): Promise<Set<string>> {
  if (!files.length) return new Set();
  // Exit code 1 means that none is ignored.
  const output = await git(directory, ['check-ignore', '-z', '--stdin'], { input: files.join('\0'), allow: 1 });
  return new Set(output.split('\0').filter(Boolean));
}

function git(cwd: string, args: string[], options: { env?: NodeJS.ProcessEnv; input?: string; allow?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => reject(new GitError(`git could not start: ${error.message}`)));
    child.on('close', (code) => {
      if (code === 0 || code === options.allow) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new GitError(Buffer.concat(errors).toString('utf8').trim() || `git ${args[0]} ended with code ${code}`));
    });
    child.stdin.end(options.input ?? '');
  });
}
