import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { CodeIndex } from '../search/codeIndex.js';
import { createMcpClient, readCompilationIssues, readLiveErrors, readLogFilePath, type NextMcpClient } from '../server/mcpClient.js';
import { projectLogPath } from '../server/liveFeed.js';
import { DEFAULT_PROBE_PORTS, resolveDevServerTarget, runningDevPort } from '../server/resolveTarget.js';

const MAX_ROWS = 25;
const MAX_MESSAGE = 600;
const MAX_LOG_BYTES = 256 * 1024;
const QUICK_MS = 5_000;
/** Next.js builds the module graph of every route for this, which takes a while the first time. */
const COMPILE_MS = 25_000;

export interface DevServerArguments { logs?: number; query?: string }

interface Found { url: string; client: NextMcpClient; other?: string }

/** What the running Next.js dev server knows: compile problems, errors in open pages, and its log. */
export async function devServerReport(index: CodeIndex, target: string | undefined, { logs = 20, query }: DevServerArguments): Promise<string> {
  const distDir = index.snapshot.nextConfig?.distDir ?? '.next';
  const { found, others } = await findServer(index.projectRoot, distDir, target);
  if (!found) {
    return [
      target ? `No Next.js dev server with an MCP endpoint answers at ${target}.` : 'No running Next.js dev server of this app was found on ports 3000 to 3010, or on the port that Next.js notes in its build folder.',
      ...others.map((item) => `The server at ${item.url} runs another project: ${item.other}.`),
      'This tool needs Next.js 16 or later and a running "next dev". Another port can be set by starting this server with --target http://localhost:<port>. The other tools work without a dev server.',
    ].join('\n');
  }

  const { url, client } = found;
  const slow = createMcpClient(endpointOf(url), COMPILE_MS);
  const ask = async <T>(from: NextMcpClient, tool: string, read: (payload: unknown) => T): Promise<{ value: T } | { failed: string }> => {
    try {
      return { value: read(await from.callTool(tool, {}, new AbortController().signal)) };
    } catch (error) {
      return { failed: error instanceof Error ? error.name === 'TimeoutError' ? 'no answer in time' : error.message.split('\n')[0]! : String(error) };
    }
  };
  const [errors, compile, log] = await Promise.all([
    ask(client, 'get_errors', (payload) => ({ ...readLiveErrors(payload), frames: readFrames(payload) })),
    ask(slow, 'get_compilation_issues', readCompilationIssues),
    logs ? ask(client, 'get_logs', readLogFilePath) : undefined,
  ]);

  const lines = [`Dev server at ${url}${found.other ? `\n! It runs another project: ${found.other}` : ''}`];
  const section = (title: string, rows: string[]) => {
    lines.push('', `${title}: ${rows.length}`, ...rows.slice(0, MAX_ROWS), ...(rows.length > MAX_ROWS ? [`${rows.length - MAX_ROWS} more are not shown.`] : []));
  };
  const place = (file: string, line?: number) => `${shownPath(index, file)}${line === undefined ? '' : `:${line}`}`;

  if ('failed' in compile) lines.push('', `Compile problems: not known (${compile.failed}). Next.js reports them only with Turbopack.`);
  else if (!compile.value) lines.push('', 'Compile problems: not known. Next.js reports them only with Turbopack.');
  else {
    section('Compile problems in all routes', compile.value.map((issue) =>
      `${issue.filePath ? `${place(issue.filePath, issue.line)}  ` : ''}${issue.severity} ${short(issue.title.replaceAll('**', ''))}${issue.description ? `\n    ${short(issue.description)}` : ''}`));
  }
  if ('failed' in errors) lines.push('', `Errors in open pages: not known (${errors.failed}).`);
  else {
    const { value } = errors;
    if (value.notice) lines.push('', 'Errors in open pages: not known, because no page of the app is open in a browser.');
    if (!value.notice || value.errors.length) {
      section('Errors in open pages', value.errors.map((error) => {
        const frame = value.frames.get(error.message);
        return `${error.url ?? error.source}  ${error.name ? `${error.name}: ` : ''}${short(error.message)}${frame ? `\n    at ${frame.method} ${place(frame.file, frame.line)}` : ''}`;
      }));
    }
  }
  if (log) {
    // The dev server can know the folder by another name, such as a link or a short Windows name.
    const real = 'value' in log && log.value ? await realpath(log.value).catch(() => null) : null;
    const file = await projectLogPath(index.projectRoot, distDir, real);
    const rows = file ? await readLog(file, query).catch(() => undefined) : undefined;
    if (!rows) lines.push('', 'Log: not available.');
    else if (!rows.length) lines.push('', query ? `Log: no recent line contains "${query}".` : 'Log: empty.');
    else lines.push('', `Log${query ? ` lines with "${query}"` : ''}, last ${Math.min(logs, rows.length)} of ${rows.length} recent, oldest first`, ...rows.slice(-logs));
  }
  return lines.join('\n');
}

function endpointOf(url: string): string {
  return new URL('/_next/mcp', `${url}/`).toString();
}

/** The dev server of this project. Another project's server on a nearby port is not used. */
async function findServer(projectRoot: string, distDir: string, target: string | undefined): Promise<{ found?: Found; others: Found[] }> {
  const root = await realpath(projectRoot).catch(() => projectRoot);
  const connect = async (url: string): Promise<{ server: Found; known: boolean }> => {
    const client = createMcpClient(endpointOf(url), QUICK_MS);
    const metadata = await client.callTool('get_project_metadata', {}, new AbortController().signal).catch(() => undefined);
    const folder = (metadata as { projectPath?: unknown } | undefined)?.projectPath;
    if (typeof folder !== 'string') return { server: { url, client }, known: false };
    const same = await realpath(folder).catch(() => folder) === root;
    return { server: { url, client, ...(same ? {} : { other: folder }) }, known: true };
  };
  if (target !== undefined) {
    const hint = await resolveDevServerTarget(target);
    return hint?.mcpReachable ? { found: (await connect(hint.url)).server, others: [] } : { others: [] };
  }
  const own = await runningDevPort(projectRoot, distDir);
  const ports = own === null ? DEFAULT_PROBE_PORTS : [own, ...DEFAULT_PROBE_PORTS.filter((port) => port !== own)];
  const tried = await Promise.all(ports.map(async (port) => {
    const hint = await resolveDevServerTarget(undefined, [port]);
    return hint?.mcpReachable ? { port, ...await connect(hint.url) } : undefined;
  }));
  const servers = tried.filter((item) => item !== undefined);
  // The port in the build folder can be left over from a server that has stopped, so a stated path decides first.
  const found = servers.find((item) => item.known && !item.server.other) ?? servers.find((item) => item.port === own && !item.known);
  return { ...(found ? { found: found.server } : {}), others: servers.filter((item) => item.server.other).map((item) => item.server) };
}

interface Frame { method: string; file: string; line?: number }

/** The first line of the stack in the app's own code, by error message. */
function readFrames(payload: unknown): Map<string, Frame> {
  const frames = new Map<string, Frame>();
  type Raw = { sessionErrors?: { runtimeErrors?: { message?: unknown; stack?: { file?: unknown; methodName?: unknown; line?: unknown }[] }[] }[] };
  const sessions = (payload as Raw | null)?.sessionErrors;
  for (const session of Array.isArray(sessions) ? sessions : []) {
    for (const error of Array.isArray(session?.runtimeErrors) ? session.runtimeErrors : []) {
      const stack = Array.isArray(error?.stack) ? error.stack : [];
      const top = stack.find((frame) => typeof frame?.file === 'string' && !/node_modules|^<|^node:/.test(frame.file));
      if (!top || typeof error.message !== 'string' || frames.has(error.message)) continue;
      frames.set(error.message, {
        method: typeof top.methodName === 'string' ? top.methodName : '<anonymous>',
        file: top.file as string,
        ...(typeof top.line === 'number' ? { line: top.line } : {}),
      });
    }
  }
  return frames;
}

/** Next.js writes `[project]/app/page.tsx` or a path from the app folder. Show it like every other tool does. */
function shownPath(index: CodeIndex, file: string): string {
  const plain = file.replace(/^\[project\]\//, '').replace(/^file:\/\//, '').replace(/^\.\//, '');
  for (const root of [index.projectRoot, index.workspaceRoot]) {
    const known = index.files.get(path.resolve(root, plain));
    if (known) return known.path;
  }
  return plain;
}

async function readLog(file: string, query: string | undefined): Promise<string[]> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, MAX_LOG_BYTES);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    const lines = buffer.toString('utf8', 0, bytesRead).split(/\r?\n/);
    // The first line can be a part of one.
    if (length < size) lines.shift();
    const wanted = query?.toLowerCase();
    return lines.map(logLine).filter((line) => line && (!wanted || line.toLowerCase().includes(wanted)));
  } finally {
    await handle.close();
  }
}

/** Next.js writes one JSON object per line. */
function logLine(line: string): string {
  let text = line;
  try {
    const { timestamp, source, level, message } = JSON.parse(line) as Record<string, unknown>;
    if (typeof message === 'string') {
      // The terminal repeats what a page logs, which has a line of its own.
      if (!message.trim() || (source === 'Server' && message.startsWith('[browser] '))) return '';
      const [first, ...rest] = message.trim().split('\n');
      // Stack lines help. The code frame below them can be read from the file.
      const stack = rest.filter((item) => /^\s*at /.test(item)).slice(0, 2);
      text = [`${String(timestamp)} ${String(source)} ${String(level)}  ${first}`, ...(stack.length ? stack : rest.slice(0, 2))].join('\n');
    }
  } catch {
    // Older versions write plain text.
  }
  // eslint-disable-next-line no-control-regex
  return short(text.replace(/\u001b\[[\d;]*m/g, ''));
}

function short(text: string): string {
  const clean = text.trim().replace(/\n\s*/g, '\n    ');
  return clean.length > MAX_MESSAGE ? `${clean.slice(0, MAX_MESSAGE)}…` : clean;
}
