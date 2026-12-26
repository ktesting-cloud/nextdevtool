#!/usr/bin/env node

import path from 'node:path';
import { Command } from 'commander';
import nextEnv from '@next/env';
import { pathExists, readJson } from './files.js';
import { discoverWorkspace, selectWorkspaceApp } from './analyzer/workspace.js';
import { diffSnapshots } from './analyzer/snapshotDiff.js';
import { generateSnapshot } from './analyzer/projectIndex.js';
import { normalizePath } from './analyzer/importResolver.js';
import { hasInstalledNext } from './analyzer/projectScanner.js';
import { CodeTools, chooseDisplayRoot, INSTRUCTIONS, TOOLS } from './mcp/codeTools.js';
import { serveMcp } from './mcp/stdio.js';
import { redactSnapshotEnv } from './ui/env.js';
import { startVisualizerServer } from './server/index.js';
import { keepHeapSmall } from './search/memory.js';
import { isLoopbackTarget, normalizeTargetUrl } from './server/resolveTarget.js';
import type { VisualizerOptions, VisualizerServer } from './types.js';

const DEFAULT_PORT = 4747;

interface CliOptions {
  port?: string;
  host?: string;
  authenticatedProxyOrigin?: string;
  open?: boolean;
  target?: string;
  allowRemoteTarget?: boolean;
  app?: string;
  listApps?: boolean;
  json?: boolean;
  diff?: string;
  sourceOnly?: boolean;
  evaluateConfig?: boolean;
}

function parsePort(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error('Invalid port provided.');
  }
  const port = Number(value);
  if (port < 1 || port > 65535) {
    throw new Error('Invalid port provided.');
  }
  return port;
}

async function resolvePackageVersion(): Promise<string> {
  try {
    const pkgPath = path.resolve(import.meta.dirname, '..', 'package.json');
    const pkg = (await readJson(pkgPath)) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Prints the message alone. Set NEXTDEVTOOL_DEBUG=1 to include the stack for a bug report. */
function reportError(error: unknown): void {
  const debug = Boolean(process.env.NEXTDEVTOOL_DEBUG);
  const text = error instanceof Error ? (debug ? error.stack : undefined) ?? error.message : String(error);
  console.error(`\n✖ ${text}\n`);
}

function describeTarget(server: VisualizerServer): string {
  if (!server.target) {
    return '   Next dev server: none found on ports 3000-3010. Showing the static scan.\n   If yours uses another port, pass --target http://localhost:<port>.';
  }
  const how = server.target.source === 'flag' ? 'from --target' : 'found automatically';
  if (!server.target.reachable) {
    return `   Next dev server: ${server.target.url} is not answering. Showing the static scan until it starts.`;
  }
  const mcp = server.target.mcpReachable ? 'MCP reachable' : 'MCP unavailable';
  return `   Next dev server: ${server.target.url} (${how}; ${mcp})`;
}

async function readSnapshotFile(file: string): Promise<unknown> {
  const resolved = path.resolve(file);
  if (!(await pathExists(resolved))) throw new Error(`Snapshot file not found: ${resolved}`);
  try {
    return await readJson(resolved) as unknown;
  } catch {
    throw new Error(`${resolved} is not valid JSON. Create it with nextdevtool --json.`);
  }
}

/** Serve the code search to a coding agent. Stdout carries only protocol messages. */
async function runMcp(directory: string, app: string | undefined, target: string | undefined, version: string): Promise<void> {
  if (target !== undefined && !isLoopbackTarget(normalizeTargetUrl(target))) {
    throw new Error(`${normalizeTargetUrl(target)} is not on this computer. The dev_server tool only reads a dev server that runs here.`);
  }
  console.log = console.error;
  keepHeapSmall();
  const requested = normalizePath(directory);
  const tools = new CodeTools({
    directory: requested,
    displayRoot: chooseDisplayRoot(normalizePath(process.cwd()), requested),
    ...(app !== undefined ? { app } : {}),
    ...(target !== undefined ? { target } : {}),
  });
  process.stdout.on('error', () => process.exit());
  // Scan ahead of the first question. A folder that cannot be scanned is reported
  // by each tool call too, because agents often hide what a server prints.
  tools.warmUp().catch(reportError);
  await serveMcp({
    name: 'nextdevtool',
    version,
    instructions: INSTRUCTIONS,
    tools: TOOLS,
    callTool: (name, args) => tools.call(name, args),
    input: process.stdin,
    output: process.stdout,
  });
  // Every call is answered, so a first scan that is still running has no reader. The callback waits for the last answer.
  process.stdout.write('', () => process.exit());
}

async function main() {
  const program = new Command();
  const version = await resolvePackageVersion();

  program
    .name('nextdevtool')
    .description('Visualize your Next.js routes and components like Nuxt DevTools')
    .version(version)
    // Options after `mcp` belong to it, although the dashboard has some with the same name.
    .enablePositionalOptions();

  program
    .command('mcp')
    .description('Give a coding agent smart search over the project, as an MCP server on stdio')
    .argument('[projectRoot]', 'Path to the Next.js project', process.cwd())
    .option('--app <name-or-path>', 'Select a Next.js app by package name or workspace-relative path')
    .option('--target <url>', 'Address of the Next.js dev server on this computer, for the dev_server tool')
    .action((projectRoot: string, options: { app?: string; target?: string }) =>
      runMcp(path.resolve(projectRoot), options.app ?? program.opts<CliOptions>().app, options.target, version));

  program
    .argument('[projectRoot]', 'Path to the Next.js project', process.cwd())
    .option('-p, --port <number>', 'Port to run the visualizer on. If it is busy, the next free port is used', String(DEFAULT_PORT))
    .option('-H, --host <host>', 'Host to bind the server to', '127.0.0.1')
    .option('--authenticated-proxy-origin <url>', 'HTTPS origin of an authenticated reverse proxy in front of the dashboard')
    .option('-o, --open', 'Open the visualizer in your default browser', false)
    .option('-t, --target <url>', 'Next.js dev server URL. When omitted, the project\'s running dev server and ports 3000-3010 are tried')
    .option('--allow-remote-target', 'Accept a --target on another machine. The API explorer sends requests to it')
    .option('--list-apps', 'List Next.js apps in the workspace')
    .option('--app <name-or-path>', 'Select a Next.js app by package name or workspace-relative path')
    .option('--json', 'Write a source-only snapshot to stdout without starting the dashboard')
    .option('--diff <snapshot>', 'Compare a saved JSON snapshot with the current source scan')
    .option('--source-only', 'Inspect source without evaluating config or loading environment files (default)')
    .option('--evaluate-config', 'Evaluate Next.js config and load environment files for a trusted project')
    .action(async (projectRootArg: string, options: CliOptions) => {
      const requested = path.resolve(projectRootArg);
      const workspace = await discoverWorkspace(requested);
      if (options.listApps) {
        if (options.diff) throw new Error('--list-apps and --diff cannot be combined.');
        if (options.json) {
          console.log(JSON.stringify(workspace.apps.map(({ name, relativePath }) => ({ name, path: relativePath })), null, 2));
        } else if (!workspace.apps.length) {
          console.log('No Next.js apps detected.');
        } else {
          for (const app of workspace.apps) console.log(`${app.relativePath}\t${app.name}`);
        }
        return;
      }

      const selected = selectWorkspaceApp(workspace, requested, options.app);
      const projectRoot = selected.directory;
      if (!selected.hasRouter) {
        console.error(`\n⚠ No app/ or pages/ folder in ${projectRoot}, so no routes will be listed.`);
      }
      if (options.evaluateConfig && (options.sourceOnly || options.json || options.diff)) {
        throw new Error('--evaluate-config is only available for dashboard scans of trusted projects.');
      }
      if (options.json || options.diff) {
        const previous = options.diff ? await readSnapshotFile(options.diff) : undefined;
        const snapshot = redactSnapshotEnv(await generateSnapshot(projectRoot, { workspace, evaluateConfig: false }));
        console.log(JSON.stringify(options.diff ? diffSnapshots(previous, snapshot) : snapshot, null, 2));
        return;
      }

      if (options.evaluateConfig) {
        if (!hasInstalledNext(projectRoot)) {
          console.error('\n⚠ Next.js is not installed in this project, so --evaluate-config cannot run next.config. Install the project\'s packages first. Reading the file as text for now.');
        }
        nextEnv.loadEnvConfig(projectRoot);
      }

      let port: number;
      try {
        port = parsePort(options.port ?? String(DEFAULT_PORT));
      } catch (error) {
        console.error(`\n✖ ${error instanceof Error ? error.message : error}\n`);
        process.exitCode = 1;
        return;
      }

      const host = options.host ?? '127.0.0.1';
      const serverOptions: VisualizerOptions = {
        projectRoot,
        workspace,
        evaluateConfig: options.evaluateConfig === true,
        port,
        host,
        ...(options.authenticatedProxyOrigin ? { authenticatedProxyOrigin: options.authenticatedProxyOrigin } : {}),
        openBrowser: Boolean(options.open),
      };
      if (options.target !== undefined) {
        serverOptions.targetUrl = options.target;
        serverOptions.allowRemoteTarget = options.allowRemoteTarget === true;
      }

      let server: VisualizerServer | null = null;

      async function cleanup() {
        if (server) {
          await server.close().catch((error: unknown) => {
            console.error('Error while shutting down server', error);
          });
          server = null;
        }
      }

      process.on('SIGINT', () => {
        void cleanup().finally(() => process.exit());
      });

      process.on('SIGTERM', () => {
        void cleanup().finally(() => process.exit());
      });

      try {
        server = await startVisualizerServer(serverOptions);
        const url = options.authenticatedProxyOrigin ?? `http://${host.includes(':') ? `[${host}]` : host}:${server.port}`;
        if (server.port !== port) {
          console.log(`\nPort ${port} is busy. nextdevtool is using ${server.port} instead.`);
        }
        console.log(`\n🚀 Next.js Dev Tool running at ${url}`);
        console.log(`   Watching project: ${projectRoot}`);
        console.log(describeTarget(server));
        console.log('');
      } catch (error) {
        reportError(error);
        await cleanup();
        process.exitCode = 1;
      }
    });

  program.parseAsync(process.argv).catch((error: unknown) => {
    reportError(error);
    process.exitCode = 1;
  });
}

void main();
