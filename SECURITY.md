# Security

## Trust boundaries

- The default dashboard binds to loopback, checks the request host and browser origin, and serves API responses with caching disabled. Keep access limited to trusted developers. The snapshot, Next.js errors, and dev logs can contain project-specific information.
- The remote dashboard mode expects an authenticated HTTPS reverse proxy that preserves the configured public `Host`. Keep the dashboard listener private to that proxy. The proxy is responsible for user authentication and TLS.
- Use `--evaluate-config` only for trusted projects. Next.js configuration can execute project code and load environment files. Source-only mode is the default and reports environment variable names and read locations.
- Connect only to a trusted Next.js dev server. `--target` accepts servers on this computer. `--allow-remote-target` lifts that limit, and anyone who can open the dashboard can then send requests to that server through it. The API Explorer sends requests using values you enter. The live feed restricts local log reads to the selected project’s expected Next.js development log. Requests, proxied responses, and MCP responses have size limits.
- `nextdevtool mcp` answers only the process that started it, over stdin and stdout. It opens no port, never changes the project, and does not run project code or read `.env` files. `check_edit` runs `git` to read the last commit, writes its source to a temporary folder and deletes it after the scan. Results contain source code, which the coding agent may send to its model provider. Values that look like hardcoded credentials are masked, but the check knows common formats only, so do not rely on it to hide secrets.

## Pre-release verification

The release checks use Node.js 24. The installed CLI supports Node.js 22.12 and later.

```sh
npm ci
npm run lint
npm test
npm run audit:release
npm audit --omit=dev --audit-level=moderate
npm pack --dry-run --ignore-scripts
```

Review the package contents and test the packed CLI in a clean setup. Dependency audits cover advisories known to the configured npm registry at the time of the check. Snyk can list issues that `npm audit` does not, so also check the Snyk page of each runtime dependency. For an independent vulnerability assessment, share the exact release candidate and deployment configuration with your security reviewer.

## Reporting

Report suspected vulnerabilities privately to the package maintainer listed on npm. Include the affected version, the behavior observed, and why it matters. Redact credentials, tokens, and unnecessary customer data.
