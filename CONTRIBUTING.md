# Contributing

Bug reports, ideas and pull requests are welcome. Please follow the [code of conduct](CODE_OF_CONDUCT.md).

## Report a bug

Open an [issue](https://github.com/nandeeswaran97/nextdevtool/issues) with:

- the output of `nextdevtool --version` and `node --version`
- the Next.js version of the project
- the command you ran, and its output with `NEXTDEVTOOL_DEBUG=1` set
- a small example that shows the problem, if you can share one

Remove private code, tokens and internal URLs first. Report security problems privately, as described in [Security](SECURITY.md).

## Set up the project

You need Node.js 22.12 or later.

```sh
git clone https://github.com/nandeeswaran97/nextdevtool.git
cd nextdevtool
npm ci
npm run build
node dist/cli.js path/to/a/nextjs-app
```

The command line tool, scanner and server are in `src/`, and the dashboard is in `src/client/`.

## Send a pull request

1. For a large change, open an issue first so we can agree on the approach.
2. Add or update a test in `test/` for the behaviour you change.
3. Run the checks:

   ```sh
   npm run lint
   npm test
   npm run test:package
   ```

4. Describe what changed for people who use the tool.

Every pull request is also tested on Linux, Windows and macOS. New runtime dependencies need a good reason, because the package is meant to stay small.
