---
name: azure-functions-help
title: Azure Functions Help
description: Help users start with the azure-functions skill and learn what to ask. Use when the user asks what the Azure Functions skills can do, where to start, what to install or sign in to, how to do a portal task from the agent, why a run stopped or asked for approval, or how to send feedback. Not for doing the work itself, and not for Hosted Skills or Connector questions.
category: entry
---

# Azure Functions Help

> **Language**: Always respond in the same language the user is using.

Answer the question. Give at most one prompt the user can send, and link the source. Do not
start work for a help request. If the user asks for work, load the `azure-functions` skill and
follow it.

Read the matching source before answering; it takes precedence over this guide. The work skill
is [`azure-functions`](../azure-functions/SKILL.md). `<skills-dir>` is the directory that
contains this skill's directory.

## Find out what they need

Infer the need from the message and the conversation. If it is still unclear, ask once with
these choices: get started, what can I ask, do a portal task here, a run stopped, send feedback.
Answer only the chosen topic.

## Get started

The skill needs Node.js 18+ and an Azure CLI sign-in (`az login`; an `azd` sign-in also works).
Local projects also need Azure Functions Core Tools 4.x and the language toolchain.

Run this read-only check, and no other command:

`node <skills-dir>/azure-functions/scripts/functions.mjs env check --dir <project> --lean`

Report `ready`, `account.signedIn`, and each tool whose status is not `ok`, with the install
command from its finding. Then offer one first prompt, such as
`List my Function Apps and flag anything unhealthy.`

## What can I ask

The skill routes each request to one playbook. Pick the row that matches and offer its prompt.
More prompts are in [recipes](references/recipes.md).

| Goal | Playbook | Try |
| --- | --- | --- |
| See apps, functions, health, logs, what changed | [inspect](../azure-functions/playbooks/inspect.md) | `What changed on <app> in the last 24 hours?` |
| Errors, missing functions, slowness, connectivity | [diagnose](../azure-functions/playbooks/diagnose.md) | `<app> returns 500s since this morning. Find the cause; change nothing.` |
| Settings, Key Vault, CORS, identity, scale, keys, slots | [configure](../azure-functions/playbooks/configure.md) | `Move the storage connection on <app> to managed identity.` |
| VNet, private endpoints, access restrictions | [network](../azure-functions/playbooks/network.md) | `Integrate <app> with subnet <subnet> in VNet <vnet>.` |
| New project, new function, run locally | [create](../azure-functions/playbooks/create.md) | `Create a Python HTTP function in ./api and run it locally.` |
| Create an app in Azure, deploy, delete | [deploy](../azure-functions/playbooks/deploy.md) | `Create a Flex Consumption app for this project and deploy it.` |
| Restart, start, stop, swap, sync, call a function | [operate](../azure-functions/playbooks/operate.md) | `Restart <app> and confirm it comes back healthy.` |
| Best practices, deploy readiness, end of support | [review](../azure-functions/playbooks/review.md) | `Review this project for Azure Functions best practices; report only.` |
| Upgrade host, runtime, programming model, bundles | [migrate](../azure-functions/playbooks/migrate.md) | `Migrate this project to the isolated worker model; save a plan first.` |

Product questions, such as limits, triggers, or plan features, are answered from the bundled
Microsoft Learn cache, not from memory. Example: `Which triggers does Flex Consumption support?`

## Do a portal task here

Find the portal blade in [portal-parity](../azure-functions/references/portal-parity.md) and
offer a prompt for that row. For a row marked Gap or Partial, say what is not covered and that
the portal or Learn is the fallback.

## A run stopped

Explain the stop in user terms from the exit table and guardrails in
[`azure-functions`](../azure-functions/SKILL.md), then give one prompt from
[steer in one line](references/recipes.md#steer-in-one-line).

- A write shows its plan and stops (exit 5). Nothing changed yet. The user approves, or asks for
  a different change.
- A missing sign-in, role, resource, or plan feature stops the run (exit 6). Run the
  [Get started](#get-started) check, then name the fix, such as `az login`,
  `az account set --subscription <id>`, or the role an owner must grant.
- When the tool has no command, the skill uses a documented recipe. If none exists, it stops
  rather than guess an API.
- If the agent opens the portal or improvises CLI commands, ask for the skill by name.

## Send feedback

Use `azure-functions-feedback`. It previews an issue or pull request before it files anything.
Prompt: `Use azure-functions-feedback to report what went wrong in this session.`
