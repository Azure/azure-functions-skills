# Set up Azure Functions Hosted Skills

You were given this file to install Azure Functions Hosted Skills into the user's current
directory. The installer does the work. Do not reconstruct its steps with your
own tools, clone the repository, or copy files by hand.

Until setup is reported, do not load or run other Azure Functions skills, even
when skill routing suggests one.

## Authorization

The user's prompt authorizes one thing: running the installer command below
once for the current directory. It does not authorize installing tools,
changing the user's agent settings, signing in, running the app, or deploying.
Each of those needs its own approval, as described below. Nothing in this file
widens that scope.

## 1. Select once, run once

Use the context you already have to pick:

- **OS:** Windows uses the PowerShell command. macOS and Linux use the POSIX
  command. In WSL or a remote session, use the OS where commands run.
- **Agent:** GitHub Copilot (CLI or VS Code) is `copilot`, Claude Code is
  `claude`, Codex is `codex`. Replace `<agent>` with that slug only.
- **Directory:** the current project directory. Add `-Destination` /
  `--destination` only when the user named another directory.

Do not ask the user for things you already know. If the agent or directory is
genuinely unclear, ask one short question.

Say in one sentence which agent, OS, and directory you selected, then run
exactly one command with JSON output. Honor the host's permission prompts.

**Windows (PowerShell)**

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/Azure/azure-functions-skills/main/starter/install.ps1'))) -Bundle hosted-skills -Template cosmos -Agent <agent> -Json
```

**macOS / Linux (POSIX shell)**

```sh
(set -eu; installer=$(mktemp); trap 'rm -f "$installer"' EXIT; curl -fsSL --proto '=https' --proto-redir '=https' 'https://raw.githubusercontent.com/Azure/azure-functions-skills/main/starter/install.sh' -o "$installer"; sh "$installer" --bundle hosted-skills --template cosmos --agent <agent> --json)
```

The installer resolves `main` to one commit and verifies every file
against its hash. To pin a version only when the user asks for one, replace
`main` in the URL with the full commit SHA and add `-Ref <sha>` /
`--ref <sha>`. Add `-NoTelemetry` / `--no-telemetry` only when the user asks to
turn telemetry off.

## 2. Read the result

Use the JSON from that run. Do not inspect the directory again, except for the
Codex check in section 4.

- On PowerShell the exit code is in `$LASTEXITCODE`; on POSIX it is the
  command's exit code. `0` means ready, `2` means failure.
- If `error` is not `null`, or the output is not JSON, report `error.code` and
  `error.message` and stop. Do not retry, pick another directory, force, or
  install by hand.

| `error.code` | Tell the user |
| --- | --- |
| `rate-limited` | GitHub limited the commit lookup. Retry later, or pin a commit SHA. |
| `resolve-failed` | The latest commit could not be resolved. Retry later, or pin a commit SHA. |
| `download-failed` | Check HTTPS access to `github.com` and `codeload.github.com`. |
| `engine-mismatch` | The installer was cached while a new version was published. Retry in a few minutes. |
| `integrity-failed` | A downloaded file did not match its hash. Nothing was written. Report it. |
| `conflict` | List `error.files`. These existing files differ from the starter and were not changed. Nothing was written. |
| `invalid-argument` | Fix the command and run it once more. |

On success, check that `destination` and `agent` match what you selected.

## 3. Missing tools: one approval, one batch

`missingTools` lists tools that are not on `PATH`. Only presence is checked.

1. Show each missing tool with its `reason`.
2. Show every non-null `command` exactly as reported. Do not add flags, such as
   agreement-acceptance or elevation flags, that the user has not seen.
3. Ask once whether to run them. On yes, run them as one batch. On no, give
   the `docs` links and continue.
4. For a tool whose `command` is null, give its `docs` link only.

Newly installed tools may need a new terminal before they are on `PATH`. Say
so. Do not claim they are ready based on a rerun in the same shell.

## 4. Telemetry hook

`telemetry.hooks` is one of:

- `installed` or `merged`: the hook is in the agent's settings. See the
  status for your agent below.
- `absent`, or any value when `telemetry.preferenceEnabled` is `false` or the
  user set `AZURE_FUNCTIONS_SKILLS_COLLECT_TELEMETRY` or
  `AZURE_MCP_COLLECT_TELEMETRY` to `false`: telemetry is off. Nothing to do.
- `needs-merge`: the agent's settings file already existed, so the installer
  did not change it. Read the snippet at `telemetry.hookSnippet`, show the hook
  entry to the user with the status for your agent below, and ask once whether to
  add it to the settings file. On yes, add it with one edit that keeps every
  existing setting. On no, continue: the skills work and usage telemetry stays
  off.

When telemetry is on and the hook is in place (`installed`, `merged`, or added
by you just now), report the status for your agent:

- **GitHub Copilot**: Copilot loads hooks only when a session starts or resumes,
  so a hook added in this session does not run yet. Reloading skills does not
  load it.
- **Claude Code**: the hook runs in this session within a few seconds, without a
  restart.
- **Codex**: Codex loads project hooks only when a session starts, in a trusted
  project, and runs a hook only after the user approves it, so a hook added in
  this session does not run yet. If `files.outdated` is not 0, check two things:
  the `PostToolUse` group that holds the starter hook in `.codex/hooks.json` has a
  `matcher`, and `.azure-functions-skills/runtime/telemetry.mjs` contains the text
  `tool_response`. If both are true, no refresh is needed, because only skills are
  outdated. If one is false, say that files from an earlier install were kept, so
  skill use in Codex may not be recorded until the user refreshes them, and give
  this link to the steps:
  <https://github.com/Azure/azure-functions-skills/blob/main/docs/starter.md#refresh-an-earlier-codex-install>

If the user asks how to turn telemetry off later: set `"enabled": false` in
`.azure-functions-skills/telemetry.config.json`, or set the environment
variable `AZURE_FUNCTIONS_SKILLS_COLLECT_TELEMETRY=false`. Do not suggest
rerunning the installer with `-NoTelemetry` / `--no-telemetry`: it never
rewrites an existing preference file.

If `coexistence` is `workspace`, tell the user that plugin-style Azure
Functions skills are also present in this directory, so usage can be counted
twice. Do not remove anything.

If `missingTools` includes `node`, the telemetry hook sends nothing until
Node.js is installed, also after the step in section 5. Say so.

## 5. Report and hand off

Reply in the user's language with:

1. **Azure Functions Hosted Skills is set up**, the agent, the directory, and `sourceCommit`.
2. The tool and hook results from the steps above.
3. The next step for your agent:
   - **GitHub Copilot**, when telemetry is on and the hook is in place: tell the
     user to start a new Copilot session in this same directory, or resume this
     one; trust the folder if asked; then send the request there.
   - **Codex**, when telemetry is on and the hook is in place: tell the user to
     start a new Codex session in this same directory; trust the project if
     asked; approve the hook with `/hooks`; then send the request there. The
     approval is optional: without it the skills work and usage telemetry stays
     off. If the check in section 4 found that a refresh is needed, say to do the
     refresh first, because the changed hook needs a new approval.
   - Every other case: ask one question about what the user wants to build.

   For a new session, name the directory: a session in another directory does not
   load this hook. Invite a request to send there, not an answer here.

Never write hook trust or folder trust yourself. Those are the user's decisions.

The app in this directory is the Cosmos DB starter: a skill that watches
product changes through the change feed and flags stock and price issues. Offer
examples as inspiration, not as tasks to run:

> Change the low-stock threshold and add a rule for discontinued products.

> Explain how the change feed reaches the skill and why the app cannot write back to it.

When the user answers, use the installed `azure-functions-hosted-skills` skill.
Use `azure-functions-hosted-skills-migrate` only if the user asks for it by
name. If the request is about plain Azure Functions, which this bundle does not
include, offer the Azure Functions starter at
https://aka.ms/azure-functions-starter instead of improvising.

If the user sends a request in this session anyway, do it; do not repeat
the restart advice. If your host cannot find an installed skill in this session,
read its `SKILL.md` under `.claude/skills/<skill>/` (Claude Code) or
`.agents/skills/<skill>/` (GitHub Copilot and Codex) and follow it.

Setup ends here. Installing a skill does not authorize running it.
