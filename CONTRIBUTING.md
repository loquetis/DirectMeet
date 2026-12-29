# Contributing to DirectMeet

Thanks for helping improve DirectMeet. By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Report bugs and suggest features

Use [GitHub Issues](https://github.com/loquetis/DirectMeet/issues):

- **Bugs:** open a [bug report](https://github.com/loquetis/DirectMeet/issues/new?template=bug_report.yml). Include the DirectMeet version, OS/platform, steps to reproduce, expected vs actual behavior, and logs or screenshots when you have them.
- **Features:** open a [feature request](https://github.com/loquetis/DirectMeet/issues/new?template=feature_request.yml). Describe the problem, the change you want, and any alternatives you considered.

Search existing issues first. Do **not** open a public issue for a security vulnerability; follow [SECURITY.md](SECURITY.md) instead.

## Development setup

DirectMeet is an Electron + React + TypeScript desktop app for Windows and macOS. You need **Node.js 20+** and npm.

```bash
npm install
npm run dev
```

`npm run dev` starts Vite and launches Electron. The renderer hot-reloads; restart the process after main/preload changes if needed.

Useful scripts from `package.json`:

```bash
npm run typecheck
npm test
npm run build
```

Packaging (see the [README](README.md) for platform notes):

```bash
npm run dist:win
npm run dist:mac
```

## Pull request workflow

1. Fork [loquetis/DirectMeet](https://github.com/loquetis/DirectMeet) and clone your fork.
2. Create a branch from `main` for your change.
3. Make the change, then run `npm run typecheck`, `npm test`, and `npm run build`.
4. Push the branch to your fork and open a pull request against `main`.
5. Fill in the pull request template: summary, related issue, type of change, and testing done.

Keep pull requests focused. Link related issues when they exist.

## Coding style

Match the existing code:

- TypeScript with `strict` mode (`noUnusedLocals`, `noUnusedParameters`, `noUncheckedIndexedAccess`)
- ES modules, single quotes, and semicolons
- React function components in `src/`, Electron main/preload in `electron/`, shared protocol helpers in `shared/`
- Vitest tests in `tests/` (`*.test.ts`)

There is no separate formatter or linter config in this repo; follow the surrounding files.

## Code of Conduct

This project follows the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md). Please report unacceptable behavior as described there.
