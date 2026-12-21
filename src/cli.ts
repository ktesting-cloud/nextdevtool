#!/usr/bin/env node

import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import nextEnv from '@next/env';
import { discoverWorkspace, selectWorkspaceApp } from './analyzer/workspace.js';
import { diffSnapshots } from './analyzer/snapshotDiff.js';
import { generateSnapshot } from './analyzer/projectIndex.js';
import { redactSnapshotEnv } from './ui/env.js';
import { startVisualizerServer } from './server/index.js';
import type { VisualizerOptions, VisualizerServer } from './types.js';

const DEFAULT_PORT = 4747;

interface CliOptions {
  port?: string;
  host?: string;
  authenticatedProxyOrigin?: string;
  open?: boolean;
  target?: string;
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
    const pkg = (await fs.readJson(pkgPath)) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function describeTarget(server: VisualizerServer): string {
  if (!server.target) {
    return '   Next dev server: none detected. Showing the static scan.';
  }
  const how = server.target.source === 'flag' ? 'from --target' : 'from port probe';
  const mcp = server.target.mcpReachable ? 'MCP reachable' : 'MCP unavailable';
  return `   Next dev server: ${server.target.url} (${how}; ${mcp})`;
}

async function main() {
  const program = new Command();
  const version = await resolvePackageVersion();

  program
    .name('nextdevtool')
    .description('Visualize your Next.js routes and components like Nuxt DevTools')
    .version(version);

  program
    .argument('[projectRoot]', 'Path to the Next.js project', process.cwd())
    .option('-p, --port <number>', 'Port to run the visualizer on. If it is busy, the next free port is used', String(DEFAULT_PORT))
    .option('-H, --host <host>', 'Host to bind the server to', '127.0.0.1')
    .option('--authenticated-proxy-origin <url>', 'HTTPS origin of an authenticated reverse proxy in front of the dashboard')
    .option('-o, --open', 'Open the visualizer in your default browser', false)
    .option('-t, --target <url>', 'Next.js dev server URL. When omitted, ports 3000-3010 are probed as a hint')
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

      const projectRoot = selectWorkspaceApp(workspace, requested, options.app).directory;
      if (options.evaluateConfig && (options.sourceOnly || options.json || options.diff)) {
        throw new Error('--evaluate-config is only available for dashboard scans of trusted projects.');
      }
      if (options.json || options.diff) {
        const previous = options.diff ? await fs.readJson(path.resolve(options.diff)) as unknown : undefined;
        const snapshot = redactSnapshotEnv(await generateSnapshot(projectRoot, { workspace, evaluateConfig: false }));
        console.log(JSON.stringify(options.diff ? diffSnapshots(previous, snapshot) : snapshot, null, 2));
        return;
      }

      if (options.evaluateConfig) nextEnv.loadEnvConfig(projectRoot);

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
        console.error('\n✖ Failed to launch visualizer');
        console.error(error instanceof Error ? error.stack ?? error.message : error);
        await cleanup();
        process.exitCode = 1;
      }
    });

  program.parseAsync(process.argv).catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  });
}

void main();
