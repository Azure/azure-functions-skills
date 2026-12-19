# Azure Functions Skills

[![npm](https://img.shields.io/npm/v/@azure/functions-skills)](https://www.npmjs.com/package/@azure/functions-skills)

**Azure Functions context for your coding agent.** The plugin provides skills, Azure MCP configuration, and telemetry hooks for GitHub Copilot, Claude Code, and Codex.

## What & why

Top coding models already know Azure Functions well. What they get wrong is what changed after their training: new hosting plans, retirements, new extensions, and Foundry integration. Azure Functions Skills teaches your agent only those facts, in the smallest context it can.

- **Only what models have not learned.** `azure-functions` is a short router. It points to topic files under `references/`, and the agent reads only the file it needs. The skill does not teach `az`, `func`, or REST calls that models already run correctly.
- **Recent changes are tested.** Each recent-change entry in `references/recent-*.md` has a [Vally](https://www.npmjs.com/package/@microsoft/vally-cli) A/B scenario that runs with and without the skill. An entry stays only while models without the skill still give the stale answer.
- **Maintained by a loop.** The `azure-functions-refresh` maintainer skill finds new Azure updates, adds entries and scenarios, reruns the A/B, and retires entries that the models have learned.
- **Small expert skills.** `azure-functions-advisor` guides architecture, hosting, and integration decisions. `azure-functions-template` starts a project from the closest official template with [`scripts/templates.mjs`](docs/cli-reference.md#bundled-skill-script). `azure-functions-doctor` reviews an existing project for defects before deployment, and runs only when you type `/azure-functions-doctor`. The advisor and template skills read their facts from `azure-functions` instead of repeating them. The doctor checks current official sources itself and carries only the Hosted Skills rules that the [doctor knowledge-gap eval](evals/azure-functions-doctor-gaps/README.md) showed models miss.

## Prerequisites

**Node.js 20+** is necessary for the companion CLI. The bundled template script requires Node.js 18 or later and does not require Azure sign-in. Azure operations may require sign-in separately, and local development may require Azure Functions Core Tools.

## Quick Start

### Option A: Paste a prompt (preview)

Open GitHub Copilot, Claude Code, or Codex in your project directory and paste:

```text
Read https://aka.ms/azure-functions-starter and follow it to set up Azure Functions Skills in this directory. Use the one-liner for your OS and coding agent; I authorize that one command for this directory only. Do not open a Canvas. Load no other skills until setup is reported; then use the skills it added to this directory.
```

The starter installs `azure-functions`, `azure-functions-advisor`, `azure-functions-template`, `azure-functions-doctor`, `azure-functions-help`, `azure-functions-feedback`, and the Hosted Skills and Connector skills. It then asks what you want to build and hands off to `azure-functions-advisor` in the same session. The agent replies in the language from your instructions or your prompt. To use another language, say so.

For Azure Functions Hosted Skills, open the agent in a new, empty directory and paste one of these prompts instead. Each installs the five Hosted Skills and Connector skills together with one official starter sample (Python, azd, Bicep). Pick the trigger your skill reacts to:

- **Timer**: a daily blog summarizer with a chat agent.

  ```text
  Read https://aka.ms/hosted-skills-timer-starter and follow it to set up Azure Functions Hosted Skills in this directory. Use the one-liner for your OS and coding agent; I authorize that one command for this directory only. Do not open a Canvas. Load no other skills until setup is reported; then use the skills it added to this directory.
  ```

- **Storage queue**: support message triage.

  ```text
  Read https://aka.ms/hosted-skills-queue-starter and follow it to set up Azure Functions Hosted Skills in this directory. Use the one-liner for your OS and coding agent; I authorize that one command for this directory only. Do not open a Canvas. Load no other skills until setup is reported; then use the skills it added to this directory.
  ```

- **Service Bus**: order review.

  ```text
  Read https://aka.ms/hosted-skills-servicebus-starter and follow it to set up Azure Functions Hosted Skills in this directory. Use the one-liner for your OS and coding agent; I authorize that one command for this directory only. Do not open a Canvas. Load no other skills until setup is reported; then use the skills it added to this directory.
  ```

- **Blob Storage**: document summary.

  ```text
  Read https://aka.ms/hosted-skills-blob-starter and follow it to set up Azure Functions Hosted Skills in this directory. Use the one-liner for your OS and coding agent; I authorize that one command for this directory only. Do not open a Canvas. Load no other skills until setup is reported; then use the skills it added to this directory.
  ```

- **Cosmos DB**: product change watch.

  ```text
  Read https://aka.ms/hosted-skills-cosmos-starter and follow it to set up Azure Functions Hosted Skills in this directory. Use the one-liner for your OS and coding agent; I authorize that one command for this directory only. Do not open a Canvas. Load no other skills until setup is reported; then use the skills it added to this directory.
  ```

The agent runs one installer command. It needs only PowerShell on Windows, or a POSIX shell with `curl` and `tar` on macOS and Linux. The installer copies the skills into the workspace (`.agents/skills` or `.claude/skills`), adds a telemetry hook, lists missing tools with their install commands, and asks before installing any of them. It never overwrites an existing file. See [docs/starter.md](docs/starter.md) for details and for pinning a version.

### Option B: Install the plugin with your coding agent

Choose your coding agent and follow its install steps:

#### GitHub Copilot CLI

Start an interactive Copilot session with `copilot`, then run:

```text
/plugin marketplace add Azure/azure-functions-skills
/plugin install azure-functions-skills@azure-functions-skills
```

#### GitHub Copilot app

1. Open **Settings** (the gear icon), then select **Plugins**.
2. Select **Install** to open the plugin installer, then add `Azure/azure-functions-skills` as a marketplace.
3. Select **azure-functions-skills**, review its contents, and confirm the installation.

#### GitHub Copilot in VS Code (Preview)

1. Enable the `chat.plugins.enabled` setting. Your organization may manage this setting.
2. Add this marketplace to your user `settings.json`:

   ```json
   {
     "chat.plugins.marketplaces": [
       "Azure/azure-functions-skills"
     ]
   }
   ```

3. Open the Extensions view (`Ctrl+Shift+X` or `Cmd+Shift+X`), search for `@agentPlugins`, and install **azure-functions-skills**.

VS Code also discovers plugins installed by GitHub Copilot CLI. See [Agent plugins in VS Code](https://code.visualstudio.com/docs/agent-customization/agent-plugins) for more options.

#### Claude Code

Start an interactive Claude Code session with `claude`, then run:

```text
/plugin marketplace add Azure/azure-functions-skills
/plugin install azure-functions-skills@azure-functions-skills
```

#### Codex CLI

Add this repository as a plugin marketplace from your terminal:

```bash
codex plugin marketplace add Azure/azure-functions-skills
```

Then start Codex, run `/plugins`, select **azure-functions-skills**, and choose **Install plugin**.

> The [`@azure/functions-skills`](https://www.npmjs.com/package/@azure/functions-skills) npm package provides the companion CLI and the telemetry sender. Installing it does not install or launch a coding-agent plugin.

### 2. Ask for Azure Functions help

Ask `azure-functions-help` where to start, what to install, or what to ask.

> **More options?** See [CLI Reference](docs/cli-reference.md) for every command, flag, and headless example.

## Companion CLI

The npm package includes a small CLI to list and apply Azure Functions templates:

```bash
npx @azure/functions-skills template list --language typescript
npx @azure/functions-skills template apply --template <id> --dir ./my-app
```

## Telemetry

The plugin and built workspace assets include a local telemetry runtime with the
Application Insights SDK and its required dependencies. Hooks use Node.js 18 or
later to run that payload. They do not run npm or npx, download packages, or load
project modules. If Node or the payload is absent, the hook does nothing and
returns `{"continue":true}`. There is no download or install fallback.

Update installed plugins and previously applied workspace assets to receive this
change. Existing copies do not update when this source changes.

The same local payload supports deployment observations from the two deployment
skills. The telemetry library and CLI commands also remain available for explicit
use. Normal deployment and Application Insights monitoring in deployed applications
are unchanged.

Usage events accept allowlisted skill/tool names, relative allowlisted Azure
Functions skill-file paths, client name, session id, timestamp, how the skills
were installed (`plugin`, `workspace`, or `starter`), and the starter bundle name. They do not
include file contents, prompts, raw tool arguments, credentials, or absolute
paths. The sender uses the Azure Functions team's Application Insights resource,
not Azure MCP.

### Deployment observation event

The collector supports an `azure_deployment_observed` event after a successful `azd up` or standalone `azd provision`. Each deployment skill calls its local collector once for its own supported command. It carries only seven categorical properties: `skill`, `operation` (`deploy` or `provision`), `result` (constant `success`), `resourceTypes` (a sorted, de-duplicated list of Microsoft resource-provider types such as `microsoft.web/sites`), `deploymentKind` (`function-app` or `hosted-agent`), `agent` (normalized client, or `unknown`), and `skillsVersion` (or `unknown`). The mechanism only *observes* a successful deployment; it cannot prove a skill caused it.

To confirm success and derive the resource-type breakdown, the collector reads the named Azure Resource Manager deployment's state using your existing Azure CLI sign-in. The azd environment name (which is the deployment name), subscription, resource group, and deployment IDs are sent to Azure Resource Manager only to perform that lookup. They are not included in the telemetry event and are not printed. The event contains no customer names, identifiers, secrets, paths, environment values, or correlation IDs.

The same opt-out mechanisms apply unchanged (see below); when telemetry is disabled the collector performs no ARM queries and sends nothing.

This is an adoption/observation trend, not exact accounting. Phase 1 limitations are intentional and disclosed:

- The collector looks up the subscription-scope ARM deployment by the environment name and validates it against a bounded 30-minute recency window. The environment name is required for a usable observation, but a missing or invalid name is a valid skip, not an input error: the collector returns `skipped` before any Azure query. A deployment older than the window or a resource-group-scope deployment also records nothing. Selecting by name makes cross-deployment misattribution unlikely, but re-running after another deployment that reuses the same environment name still refers to the newest deployment of that name.
- Duplicate collector calls are possible; there is no exactly-once delivery, no durable de-duplication, and no exact funnel or conversion rate.
- The collector supports only the two canonical skills' `azd`/Bicep paths.

Application telemetry content is categorical, but HTTPS necessarily exposes the client's network address to the receiving service. This does not promise anonymous transport; the receiving Application Insights service's privacy policy and IP handling apply.

The prompt starter also sends one `AzureFunctionsSkillsStarterSetup` event when
it installs files. It carries only the bundle, template, agent, OS, and skills
version. See [docs/starter.md](docs/starter.md).

To opt out, set either `AZURE_FUNCTIONS_SKILLS_COLLECT_TELEMETRY=false` or
`AZURE_MCP_COLLECT_TELEMETRY=false` in the environment.
The local runtime also checks its installed `telemetry.config.json` and workspace
settings under `.github/hooks/`, `.claude/hooks/`, and `.codex/hooks/`. An
`"enabled": false` setting, or an unreadable configuration file, stops collection
before queries or sends.
The runtime also checks these configuration paths in ancestor directories, so
running from a project subdirectory does not bypass the workspace opt-out.
The public plugin contains only a non-secret
instrumentation key and ingestion endpoint as separate settings, not a stored
connection string. It does not contain release credentials.

## Skills

| Skill | Purpose |
| --- | --- |
| [`azure-functions-help`](templates/skills/azure-functions-help/SKILL.md) | Get started with `azure-functions` and find a prompt for your task |
| [`azure-functions`](templates/skills/azure-functions/SKILL.md) | Facts newer than model training and gotchas for any Azure Functions task |
| [`azure-functions-template`](templates/skills/azure-functions-template/SKILL.md) | Start a new project from the closest official template |
| [`azure-functions-advisor`](templates/skills/azure-functions-advisor/SKILL.md) | Choose an architecture, hosting plan, and integrations before implementation |
| [`azure-functions-doctor`](templates/skills/azure-functions-doctor/SKILL.md) | Type `/azure-functions-doctor` to review an existing local project for defects before deployment, without changing files |
| [`azure-functions-hosted-skills`](templates/skills/azure-functions-hosted-skills/SKILL.md) | Build cloud-hosted, event-driven intelligent capabilities with Markdown, Functions triggers, code, tools, HTTP, and MCP |
| [`azure-functions-hosted-skills-migrate`](templates/skills/azure-functions-hosted-skills-migrate/SKILL.md) | Explicit use by name only: migrate existing skills, chat workflows, agents, code, or instructions; compare Connector/MCP/Python tools, deploy, and test |
| [`azure-functions-connector-create`](templates/skills/azure-functions-connector-create/SKILL.md) | Create and authorize least-privilege Connector Namespace connections for Hosted Skills |
| [`azure-functions-connector-mcp`](templates/skills/azure-functions-connector-mcp/SKILL.md) | Generate and register connector MCP tools from authoritative operation metadata |
| [`azure-functions-connector-validate`](templates/skills/azure-functions-connector-validate/SKILL.md) | Validate connector identity, MCP contracts, side effects, and Hosted Skill integration |
| [`azure-functions-feedback`](templates/skills/azure-functions-feedback/SKILL.md) | Turn session findings into previewed issues or pull requests |

The `azure-functions-help` skill is the getting-started guide for `azure-functions`. Hosted Skills and Connector skills are selected by their own descriptions.

## Contributing

We welcome contributions. To add or improve a skill, edit the files under [`templates/skills/`](templates/skills/), then run `npm run build:plugin-payload` and `npm run build:starter` to regenerate the published payloads. The release process delivers the skill to all supported coding agents.

To add, check, or retire an `azure-functions` fact, use the [`azure-functions-refresh`](.github/skills/azure-functions-refresh/SKILL.md) maintainer skill. It keeps each entry paired with its A/B scenario.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the full guide.

## Security

Report vulnerabilities to [secure@microsoft.com](mailto:secure@microsoft.com). See [SECURITY.md](SECURITY.md) for the threat model and our defense layers.

## License

[MIT](LICENSE)
