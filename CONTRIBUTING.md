# Contributing to Ansekai-Web

Turkish: [CONTRIBUTING.tr.md](CONTRIBUTING.tr.md). Thank you for helping.

This repo is the Web SDK, `@ansekai/web` on npm: TypeScript for browsers and Node, with HTTP, WebSocket and WebTransport.

Sign the CLA of Ansekai in your first pull request, see [CLA.md](https://github.com/ansekaihq/Ansekai/blob/main/CLA.md).

## Setup

Node 22 or newer (CI uses 24) and npm.

## Build

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build     # clears dist/ and runs tsc
```

## Test

```sh
npm test          # tsc, then node --test "test/*.test.mjs"
npm run example   # the basic site; `npm run isles` and `npm run fps` run the bigger examples
```
CI (`.github/workflows/test.yml`) runs `npm ci --ignore-scripts` and `npm test`; a `v*` tag builds, tests and packs the package after checking that the tag equals the version in `package.json`, and a job of its own publishes that file to npm. Actions are named by their commit with the version in a comment, Dependabot raises both.

## Code style

TypeScript with `strict` settings (see `tsconfig.json`), no runtime dependencies. Follow the style of the file you edit: `snake_case` is not used here, the public API keeps the names the other SDKs use in lower camel case (`syncSpawn`, `syncMove`). Comments are plain English sentences that say why.

## How to add a feature

Add the code under `src/`, export it from the entry file, and write a test in `test/` (a `*.test.mjs` file that runs against `dist`). Keep the behavior equal to the Native SDK, the same call does the same on every SDK. Document the call in the Docs repo.

## Commit messages

`type: what was done`, past tense, lower case. Example: `feat: rooms have synced objects, syncspawn, syncmove every frame`. A release is `build: made 1.3.0 with ...`, by the maintainer only. Write the message in English. Commit your change in small steps, one idea in each commit.

## Pull request checklist

- [ ] It builds and the tests above pass (add a test for new behavior or a fix).
- [ ] The style rules above are followed, headers and files include only what they need.
- [ ] A line is added under `Unreleased` in the changelog.
- [ ] The guide page of the module you changed is updated (see below).
- [ ] No version number changed, no tag made.
- [ ] Security impact was thought through, see the [THREAT_MODEL.md](https://github.com/ansekaihq/Ansekai/blob/main/THREAT_MODEL.md) (in the Ansekai repo; when this repo sits in `SDKs/`, it is `../../THREAT_MODEL.md`).
- [ ] The commit messages follow the style above.

## Changelog

Every change adds one line under `## Unreleased` at the top of `CHANGELOG.md` (create that heading above the newest version if it is missing). Write it for a user: what changed and what they do about it, like `- Sync: a ball glued to the feet on the floor goes back to the server.` Start with the area (`Security:`, `Sync:`, `Docs:`...).

**Never bump a version or make a tag yourself.** Versions are raised by the maintainer, who merges the Unreleased lines into a new version section. Do not edit version numbers in `package.json`, `CMakeLists.txt` or similar files.

## The guide and how to update it

The reading guide of this repo is in `guide/`: an entry page ([guide/README.md](guide/README.md)), one folder per module under `guide/en/<module>/` with a Turkish twin under `guide/tr/<module>/`, and an `ARCHITECTURE.md` / `ARCHITECTURE.tr.md` next to the source of each module. When you change a module, change its guide page and its architecture file in the same pull request, in both languages if you can (say so in the pull request if you write only one). Keep the plain style: what it is, who uses it, where to look, what bites. Check that every relative link still points at a file.

## Security

The threat model is in [THREAT_MODEL.md](https://github.com/ansekaihq/Ansekai/blob/main/THREAT_MODEL.md) (in the Ansekai repo; when this repo sits in `SDKs/`, it is `../../THREAT_MODEL.md`). Report a security problem privately to the email in `SECURITY.md` of the Ansekai repo, not in a public issue.
