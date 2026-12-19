# Set up Azure Functions Skills (v2 preview)

You were given this file to install Azure Functions Skills (v2 preview) into the user's current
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
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/Azure/azure-functions-skills/functions-skills-v2-unified/starter/install.ps1'))) -Bundle functions -Agent <agent> -Json
```

**macOS / Linux (POSIX shell)**

```sh
(set -eu; installer=$(mktemp); trap 'rm -f "$installer"' EXIT; curl -fsSL --proto '=https' --proto-redir '=https' 'https://raw.githubusercontent.com/Azure/azure-functions-skills/functions-skills-v2-unified/starter/install.sh' -o "$installer"; sh "$installer" --bundle functions --agent <agent> --json)
```

The installer resolves `functions-skills-v2-unified` to one commit and verifies every file
against its hash. To pin a version only when the user asks for one, replace
`functions-skills-v2-unified` in the URL with the full commit SHA and add `-Ref <sha>` /
`--ref <sha>`. Add `-NoTelemetry` / `--no-telemetry` only when the user asks to
turn telemetry off.

## 2. Read the result

Use the JSON from that run. Do not inspect the directory again.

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

- `installed` or `merged`: usage telemetry is active. Nothing to do.
- `absent`: telemetry is off. Nothing to do.
- `needs-merge`: the agent's settings file already existed, so the installer
  did not change it. Read the snippet at `telemetry.hookSnippet`, show the hook
  entry to the user, and ask once whether to add it to the settings file. On
  yes, add it with one edit that keeps every existing setting. On no, continue:
  the skills work and usage telemetry stays off.

If the user asks how to turn telemetry off later: set `"enabled": false` in
`.azure-functions-skills/telemetry.config.json`, or set the environment
variable `AZURE_FUNCTIONS_SKILLS_COLLECT_TELEMETRY=false`. Do not suggest
rerunning the installer with `-NoTelemetry` / `--no-telemetry`: it never
rewrites an existing preference file.

If `coexistence` is `workspace`, tell the user that plugin-style Azure
Functions skills are also present in this directory, so usage can be counted
twice. Do not remove anything.

If `missingTools` includes `node`, the telemetry hook stays inactive until
Node.js is installed.

## 5. Report and hand off

Pick the reply language in this order:

1. The language set in the user's instructions or memory.
2. The language of the user's prompt.

Use that language for the rest of this session, including in the skills you
run. Reply in it with:

1. **Azure Functions Skills (v2 preview) is set up**, the agent, the directory, and `sourceCommit`.
   Then one sentence, in that language, that you will continue in it and that
   the user can name another language.
2. The tool and hook results from the steps above.
3. One question about what the user wants to build.

Many hosts discover skills only when a session starts, so the skills in the
result's `skills` array may not be visible to you yet. Do not ask the user to
restart. Each time you need one of these skills in this session:

1. Load it by name with your skill tool.
2. If it is not found, read `<skills-dir>/<skill>/SKILL.md` in the destination
   and follow it as if it had been loaded. Resolve the files it references
   relative to that skill's directory. `<skills-dir>` is `.agents/skills` for
   `copilot` and `codex`, and `.claude/skills` for `claude`.
3. The first time you read a skill this way, tell the user in one sentence
   that new sessions load the skills automatically.

The installed `azure-functions-advisor` skill asks question 3. After you report
items 1 and 2, load that skill and follow its Conversation section: ask what the
user wants to build, one question at a time, with a few outcome-oriented
examples and an open-ended option. Do not ask a separate question first.

Stay in `azure-functions-advisor` until the user has a design. Then hand off:

- To create a project from scratch, use `azure-functions-template`.
- To build, change, or troubleshoot an existing project, use `azure-functions`.
- To review an existing local project before deployment, tell the user to type
  `/azure-functions-doctor`. It runs only when the user types it.
- To build an AI agent or event-driven capability with Hosted Skills, use
  `azure-functions-hosted-skills`. It uses the `azure-functions-connector-*`
  skills when the design needs a Connector.
- If they ask what the skills can do, use `azure-functions-help`.

Use `azure-functions-hosted-skills-migrate` only if the user asks for it by
name.

Setup ends here. Installing a skill does not authorize running it. Run a skill
only to ask question 3, when the user answers it, or when the user's prompt
asked for that skill after setup.
