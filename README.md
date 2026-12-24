# Next.js Dev Tool

[![npm version](https://img.shields.io/npm/v/nextdevtool.svg?style=flat)](https://www.npmjs.com/package/nextdevtool)

The ultimate development companion for Next.js applications. Visualize, analyze, and optimize your Next.js projects with a powerful, interactive dashboard.

## ✨ Features

- **Route Visualization** - Interactive map of your app's routing structure
- **Component Hierarchy** - Visualize component relationships and props
- **Performance Insights** - Identify bottlenecks and optimization opportunities
- **API Explorer** - Test and debug API routes and server actions
- **Dependency Analysis** - Understand your project's package dependencies
- **Environment variables** - Inspect names and sources. Values are masked in the dashboard.

## 🚀 Quick Start

Requires Node.js 22.12 or later. Run it in the folder of a Next.js project. In any other kind of project it stops with a message that says so.

### One-Off Usage
```bash
npx nextdevtool
```

### Global Installation
```bash
npm install -g nextdevtool
nextdevtool
```

### Local Installation
```bash
npm install --save-dev nextdevtool
npx nextdevtool
```

### Options

### Specify custom port (default: 4747)

```bash
nextdevtool --port 3000
```

If that port is busy, nextdevtool uses the next free port.

### Point at a Next.js dev server

```bash
nextdevtool --target http://localhost:3000
```

When `--target` is omitted, nextdevtool probes ports 3000–3010 as a hint. The dashboard still starts when that probe does not find a dev server, including when `/_next/mcp` is unavailable.

The API explorer keeps wrapped handlers in the inventory and marks unknown methods and request fields. Resolvable local re-exports show both the route file and its implementation. File links open in a local VS Code instance when it can access the checkout. The Try panel sends a request to the selected Next server when the source proves a method.

When the dev server exposes `/_next/mcp` (Next.js 16 and later), nextdevtool polls `get_routes`, `get_errors`, `get_logs`, and `get_compilation_issues`, tails the log file from `get_logs`, and pushes those updates over the dashboard event stream. `get_compilation_issues` is Turbopack only. A missing or failing compilation tool leaves the rest of the dashboard up. Next.js 14/15, a stopped dev server, and MCP errors keep the static scan on screen.

The Live panel compares source route templates with the route inventory reported by the dev server. Filter the comparison by confirmed, source only, or live only.

### Specify project directory (default: current directory)

```bash
nextdevtool ./path/to/nextjs-app
```

### Select an app in a monorepo

```bash
nextdevtool . --list-apps
nextdevtool . --app apps/web
nextdevtool . --app @workspace/web --target http://localhost:3000
```

Discovery reads `package.json` workspaces or `pnpm-workspace.yaml`. The scan follows the selected app’s imports into resolvable shared workspace packages and keeps sibling Next.js apps out of its route inventory. Restart the dashboard after changing workspace membership.

### Export JSON snapshots and compare revisions

```bash
nextdevtool ./checkout-before --app apps/web --json > before.json
nextdevtool ./checkout-after --app apps/web --diff before.json > changes.json
```

`--json` writes one snapshot to stdout. `--diff` reports added and removed route files, handler methods, and environment reads. Repeated environment reads are counted by variable name, file, and client/server side. Line moves alone produce no changes.

The dashboard and JSON commands inspect source by default. For a trusted project, start the dashboard with `--evaluate-config` to evaluate its Next.js config and load its environment files. This uses the Next.js version installed in the project, so install the project's packages first.

### Host the dashboard behind an authenticated proxy

The dashboard listens on loopback by default. For a protected remote preview, configure an authenticated HTTPS reverse proxy, preserve the public `Host` header, and make the dashboard port reachable only from that proxy.

```bash
nextdevtool ./apps/web --host 0.0.0.0 --authenticated-proxy-origin https://inspector.example.com
```

See [Security](SECURITY.md) for deployment boundaries, release checks, and reporting.

### Open the dashboard in a browser

```bash
nextdevtool --open
```

### Show the full error

A failed command prints one line. Set `NEXTDEVTOOL_DEBUG=1` to add the stack trace for a bug report.

### Show help

```bash
nextdevtool --help
```

## License

[MIT](LICENSE)
