# Development Workflow

> **Looking to contribute?** Start with [CONTRIBUTING.md](../CONTRIBUTING.md). This page is the deeper reference for internal build/test/release commands.

This repository keeps canonical skill, telemetry hook, and MCP content under `templates/`. Generated plugin payloads and marketplace manifests are committed so users can install the current repository state without rebuilding locally.

## Prerequisites

| Tool | Required for | Install |
| --- | --- | --- |
| Node.js 20 or later | TypeScript build, tests, and CLI scripts | [nodejs.org](https://nodejs.org/) |
| npm | Dependency install, package scripts, and release publishing | Included with Node.js; see [npm docs](https://docs.npmjs.com/downloading-and-installing-node-js-and-npm) |
| Git | Source control and release checks | [git-scm.com/downloads](https://git-scm.com/downloads) |
| GitHub CLI | Optional GitHub Release creation in `release:local` | [cli.github.com](https://cli.github.com/) |
| GitHub Copilot CLI, Claude Code, or Codex CLI | Optional manual skill checks. GitHub Copilot CLI requires Node.js 24+; Claude Code requires Node.js 18+; Codex requires Node.js 16+. | [gh-copilot](https://github.com/github/gh-copilot), [Claude Code](https://claude.ai/download), [Codex package](https://www.npmjs.com/package/@openai/codex) |

Install dependencies:

```bash
npm ci
```

Validate the full repository before opening a pull request:

```bash
npm run check
```

## Temporary minimatch Override

`package.json` overrides minimatch with version `11.0.2` to address the
globparts amplification denial-of-service issue in versions below `11.0.1`.
ESLint, `@eslint/config-array`, and `@typescript-eslint/typescript-estree` still
request minimatch 10. This override is outside their declared version ranges.
Remove it when these dependencies accept a patched version without an override.
Before you change the override, compare file selection, ignore patterns, partial
directory matches, and project-service file patterns with the previous version.
Run `npm ci`, `npm ls minimatch`, and `npm run check`.

## Key Directories

```text
templates/   Canonical skills, telemetry hooks, and MCP definitions
src/         TypeScript CLI and build system
tests/       Vitest coverage for build, validation, telemetry, templates, and release helpers
.github/plugins/azure-functions-skills/  Generated plugin payload
starter/     Generated prompt-starter payload (see docs/starter.md)
```

## Update Templates And Plugin Payloads

1. Edit the canonical source under `templates/`:
   - `templates/skills/` for skill content, references, and scripts.
   - `templates/hooks/` for telemetry hook payloads.
   - `templates/mcp/servers.yaml` for MCP server definitions.
2. Run validation while iterating:

   ```bash
   npm run validate:skills
   npm test
   ```

3. Regenerate the committed plugin payload and marketplace manifests:

   ```bash
   npm run build:plugin-payload
   ```

   This updates:
   - `.github/plugins/azure-functions-skills/` for the cross-tool plugin payload.
   - `.plugin/marketplace.json` for GitHub Copilot plugin marketplace registration.
   - `.claude-plugin/marketplace.json` for Claude plugin marketplace registration.

4. Verify the generated files match the templates:

   ```bash
   npm run verify:plugin-payload
   npm run check
   ```

Do not edit generated files in `.github/plugins/azure-functions-skills/`, `.plugin/marketplace.json`, or `.claude-plugin/marketplace.json` by hand. Change `templates/`, then regenerate.

## Update The Starter Payload

The prompt starter is generated from `starter.config.json` (repository identity
and bundles) and `templates/starter/` (installer engine, `start.md` template,
hand-off text, and `tool-install.json`). Skills and the telemetry runtime come
from the same sources as the plugin payload.

```bash
npm run build:starter
npm run verify:starter-payload
```

`starter/` is committed with `-text` in `.gitattributes`; the build writes text
with LF line endings so that every file hash is the same on every OS. Do not edit
`starter/` by hand. Moving the skills to another repository is a change to
`source` in `starter.config.json`, a rebuild, and an update of the aka.ms links.

### Test telemetry in a real agent

`tests/starter-hook.test.ts` runs the hook command directly.
`tests/starter-codex-host.test.ts` checks that a real Codex loads the hook. A
local server replaces the model and the telemetry endpoint, so the test needs no
sign-in and sends nothing. It uses a temporary `CODEX_HOME`, not yours. CI skips
it. Run it after a change to the hook, its matcher, or the hook parser:

```powershell
$env:AF_TEST_CODEX_BIN = 'C:\path\to\codex.exe'
npx vitest run tests/starter-codex-host.test.ts
```

Set `AF_TEST_CODEX_BIN` to an executable or to the `.js` entry point, not to a
`.cmd` or `.ps1` launcher. The test uses the `gpt-5.5` model settings, with which
Codex calls each tool directly. Newer models call tools from an `exec` script. To
cover that form, run the test again with a newer Codex and
`$env:AF_TEST_CODEX_MODEL = 'gpt-6.2-sol'`.

### Update an app template

A bundle with `templates` ships a cached copy of a sample app per template
(`templates/starter/apps/<template>/`). Each template names its source with
`manifestId`, an id in the
[Azure Functions templates manifest](https://cdn.functions.azure.com/public/templates-manifest/manifest.json).
The Hosted Skills bundle caches every manifest template whose categories include
both `starters` and `hosted-skills` (`manifestCategories`). `starter.lock.json`
records the manifest id, repository, folder, ref, commit, and the hash of every
cached file; the build and `verify:starter-payload` refuse a cache that differs
from the lock, offline.

To see whether the manifest moved on (a new ref, folder, or repository, or a new
starter that is not cached yet):

```bash
npm run check:starter-templates
```

To take the manifest's current folder and ref for one template:

```bash
npm run refresh:starter-template -- hosted-skills/queue
npm run build:starter
```

A new starter needs a template entry in `starter.config.json` (link, prompt,
`appDir`, `manifestId`), a README prompt, and optionally
`templates/starter/handoff/<bundle>/<template>.md` with its examples, before the
refresh. The refresh downloads exactly one commit, caches only the manifest's
folder, stores `.gitignore` files as `gitignore.template`, and does not cache
`local.settings.json`, `.git*` metadata, or `.github/`. Review the cache diff
like any other source change. Set `GITHUB_TOKEN` if the anonymous GitHub API limit is reached.

## Local Build

Build the agent-specific layouts and the plugin payload for all targets:

```bash
npm run build
```

The output is in `dist/workspace/<target>/` and `dist/plugin/azure-functions-skills/`.

## Release CLI Package

> **This repository does NOT publish to npm.** The package `@azure/functions-skills` is published by a downstream Microsoft mirror pipeline that picks up tags pushed here. The local release helper only prepares and tags; it never holds NPM tokens or runs `npm publish`.

Use the local release helper from a clean `main` branch that matches `origin/main`:

```bash
npm run release:local -- 0.0.5-preview --dry-run
npm run release:local -- 0.0.5-preview --yes
```

The helper:

1. Verifies `main` is clean and matches `origin/main`.
2. Verifies the version is not already published on npm.
3. Bumps `package.json` and `package-lock.json` when needed, regenerates the plugin payload, commits, and pushes `main`.
4. Runs `npm ci --ignore-scripts` and `npm run check`.
5. Runs `npm pack --dry-run` to verify the tarball contents.
6. Creates an annotated git tag and pushes it.

The tag push triggers two independent downstream processes:

- **`.github/workflows/draft-release.yml`** creates a draft GitHub Release with auto-generated notes for the maintainer to review and publish.
- **The Microsoft mirror pipeline** publishes `@azure/functions-skills@<version>` to npm.

Useful release options:

```bash
npm run release:local -- 0.0.5-preview --dry-run
npm run release:local -- 0.0.5-preview --yes --skip-check
npm run release:local -- 0.0.5-preview --yes --no-push-main
```

Before tagging, confirm that:

- `npm run check` passes.
- `npm pack --dry-run` contains `bin/`, `lib/`, `templates/`, and `README.md` (no `src/`, no `.js.map`).
- The generated plugin payload and marketplace manifests are included in the release commit when templates changed.

This repo does **not** require any npm credentials. If you see references to `NPM_TOKEN` in workflows or scripts, that is a footgun — file an issue.
