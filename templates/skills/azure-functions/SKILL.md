---
name: azure-functions
title: Azure Functions
description: Use when the user invokes /azure-functions or explicitly asks to use the Azure Functions skill. Does every Azure Functions task from the coding agent, not the portal, with the bundled tool and Learn docs cache: answer Azure Functions product questions; inspect apps, functions, plans, settings, health, metrics, logs, and deployments; create projects, apps, and deploy code; change settings, Key Vault references, CORS, identity, scale, slots, keys, and networking; diagnose errors and connectivity; review (issues, end of support) or migrate (host, runtime, model) a project or app when asked; and start, stop, restart, swap, sync, run functions. Do not use when the conversation is creating, running, or deploying a Hosted Skill, or the app has agents.config.yaml, depends on azurefunctions-agents-runtime, or imports create_function_app() from that runtime; use azure-functions-hosted-skills. Use azure-functions-connector-* for Connector Namespace work.
category: task
---

# Azure Functions (v2)

> **Language**: Always respond in the same language the user is using.

## Rule 1: docs before memory

Azure Functions changes often. Before you write code or configuration, choose a setting, or
state a limit, run `docs search <topic> [--lang <l>] [--plan <p>]` and `docs get <id>`, and use
what the Learn section says. Search the web only if `docs search` returns nothing relevant.
Reading, verifying, and re-running tests do not need a docs lookup. When the user fixes a
choice (a framework version, plan, or language), state any support risk once and do what
they asked; do not override it.

## Rule 2: pick one playbook, then follow it

Open only the playbook that matches the request. Mixed requests: inspect first, then the write.

| Request | Playbook |
| --- | --- |
| Product question (limits, quotas, specs, support dates, "what is", "can I") with no app to inspect | No playbook. `docs search` → `docs get`, answer from the sections, and link each Learn URL from `data.url`. Use `lifecycle` for support dates. |
| Show, list, find, health, what changed | [playbooks/inspect.md](playbooks/inspect.md) |
| Errors, failures, missing functions, slow, connectivity | [playbooks/diagnose.md](playbooks/diagnose.md) |
| Settings, Key Vault, CORS, identity, scale, keys, slots | [playbooks/configure.md](playbooks/configure.md) |
| VNet, private endpoints, access restrictions | [playbooks/network.md](playbooks/network.md) |
| New project, add a function or trigger, run locally | [playbooks/create.md](playbooks/create.md) |
| Create an app in Azure, deploy code, delete an app | [playbooks/deploy.md](playbooks/deploy.md) |
| Restart, start, stop, swap, sync, call or run a function | [playbooks/operate.md](playbooks/operate.md) |
| Asked to review, check, audit, doctor; best practices; ready to deploy; EOL, deprecated | [playbooks/review.md](playbooks/review.md) |
| Asked to migrate, upgrade, update host, runtime, model, isolated, bundles, extensions | [playbooks/migrate.md](playbooks/migrate.md) |

## The tool

Run with Node 18+. `<skill-dir>` is the directory that contains this file.
`node <skill-dir>/scripts/functions.mjs <command> [flags]` (`help`, `<command> --help`).
It uses the current `az` (then `azd`) sign-in and prints one JSON envelope. Do not share raw
output that may contain sensitive values:
`ok`, `status`, `summary`, `data`, `findings`, `next` (`--lean` prints `data` only).
`--app` takes a name or resource ID; `--slot <name>` targets a slot. Write commands without
`--approve` print the plan (exit 5) and change nothing.
Explicit approval covers the stated target and operation, including required role assignments
and settings. Do not ask again for those steps; get approval for anything outside that scope.

| Command | Use for |
| --- | --- |
| `env check` | Local tools (Core Tools, language, az/azd) and sign-in; run before local work |
| `templates list` | Official project templates and supported runtime versions |
| `templates get` | Write a template to an empty folder, or stage it for an existing project |
| `local verify` | Start the host, list indexed functions, call an eligible HTTP function if available, then stop the host |
| `infra provision` | Preview azd Bicep provisioning (exit 5), then provision and list the new apps |
| `deploy code` | Package with `func pack`, plan (exit 5), then upload, track, and check functions |
| `lifecycle` | Support dates from a snapshot with live ARM language records overlaid (`--offline`: bundled snapshot only) |
| `check project` | Rule-based scan of a local project (config, lifecycle, deprecated, secrets) |
| `migrate scan` | Inventory a C# in-process project for isolated migration: packages, attributes, startup, logging, serialization, settings |
| `check app` | Rule-based scan of a deployed app (lifecycle, plan, settings, access, alerts) |
| `app find` | List Function Apps |
| `app inspect` | Plan, runtime, scale, storage, identity, network, findings |
| `functions list` | Functions, triggers, routes, auth levels |
| `functions invoke` | Call a function once (key never printed) |
| `settings list` | Names, sticky flags, connection string types, and Key Vault reference status. No values. |
| `settings set` | Add or change settings (merged, verified) |
| `settings delete` | Remove settings (others kept, verified) |
| `keys list` | Key names, never values |
| `host status` | Host state, version, errors |
| `health` | Resource Health state and recent events (+ host state when Unknown) |
| `metrics` | Azure Monitor metrics (plan defaults or `--metric`; `data.unavailable`; App Insights `data.requests` when no Http5xx) |
| `deployments list` | Deployment history |
| `logs query` | Application Insights presets or KQL |
| `logs tail` | Bounded Kudu stream. `--invoke` runs real code and attempts to enable Windows file logging. |
| `changes` | Activity Log |
| `restart` | Restart once and verify |
| `app delete` | Delete an app (R2; plan kept unless `--delete-empty-plan`) |
| `group delete` | Delete a resource group after listing its resources (R2) |
| `slots list` | Slots, sticky settings, shared content share |
| `slots swap` | Swap once and verify |
| `vnet integrate` | Regional VNet integration |
| `network inspect` | VNet integration, private endpoints of the app and its storage/Key Vault, private DNS zones, links, records, and mismatches |
| `vnet remove` | Remove VNet integration |
| `rest` | HTTPS calls to allowlisted ARM, Kudu SCM, and Log Analytics hosts |
| `rest batch` | Several dependent REST writes with one approval, in order, stopping at the first failure |
| `docs list` | Recipe topics and the Learn index version |
| `docs search` | Recipes and Microsoft Learn sections |
| `docs get` | Read one recipe or Learn section |
| `api find` | Look up an Azure REST operation and api-version |

## When the tool has no command

1. `docs search` → `docs get <recipe>` → run its calls with `rest`.
2. `api find` → `rest` with the returned path and api-version.
3. Nothing matches: say so and stop. **Never guess a URL, api-version, or body.**

Do not open `references/` files directly; read them through `docs get`. For supported hosts,
use `az rest` or `curl` only if `rest` fails with exit 1. Use a separate authenticated client
for operations outside the allowlist, such as Microsoft Graph.

| Exit | Do this |
| --- | --- |
| 0 | Report the result. |
| 2 | Fix the flags from `summary`; retry once. |
| 3 | Not supported: use the fallback above. |
| 4 | Azure error. Read: retry via its recipe. Write: re-read state first. |
| 5 | Show the plan. Rerun with `--approve` if the user already approved its scope; otherwise ask first. Follow any saved-plan steps. |
| 6 | Show the missing sign-in, resource, role, or plan support and how to fix it. |
| 1 | Report `summary`, then use the fallback above. |

## Guardrails

| Tier | Meaning | Before the call |
| --- | --- | --- |
| R0 | Read only | Nothing. |
| R1 | Reversible write (setting, CORS, scale, restart, sync, deploy to a slot) | Target ID, before/after, user approval. |
| R2 | Destructive or outage (stop, swap to production, delete, key rotation, deploy to production, collection replace) | R1 plus impact and rollback, approval for this exact call. |

- Resolve the target first; never act on a guessed app.
- Show secrets only as presence. Collection PUTs replace everything: read, merge, write all.
- Check the command's verification result. For generic `rest` writes, use the recipe's readback
  to verify final resource state.
- Never resend an uncertain write; read state first.
- One tool command per shell call; pass multi-line input with `--body-file` or `--kql-file`.
- Report the resource touched, the result, and the verification.
