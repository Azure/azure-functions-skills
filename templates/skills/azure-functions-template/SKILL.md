---
name: azure-functions-template
title: Azure Functions Templates
description: "Scaffold a new Azure Functions project from an official template. Use only when creating a new Functions app or project from scratch, including inside an existing repo, or when the user asks which official Functions templates exist. Not for adding functions to or changing an existing app; use azure-functions. Not for Hosted Skills; use azure-functions-hosted-skills."
category: task
---

# Azure Functions templates

A template is worth using only when its use case is close to the request. Otherwise create an empty project with `func init` and `func new`, or write the code directly.

## Find close templates

Never guess a template id or a language version. `scripts/templates.mjs` reads the official template manifest. It needs Node.js 18+ and no Azure sign-in. Run `node scripts/templates.mjs <command> --help` for every option.

```bash
node scripts/templates.mjs list --lang python
```

Read each row's `summary` and keep the templates whose trigger and use case match the request. `--resource` and `--search <words>` narrow the list, but `--search` matches literal words only. `list` also returns `data.runtimeVersions` for each language. Use the default version unless the user asks for another.

## Confirm the starting point

- If the language is unstated, ask when the user can answer. Otherwise use the language already in the repo.
- When the user can answer and one to three templates are close, list them one line each and ask whether to start from one or from an empty project. If none is close, start from an empty project without asking.
- When nobody can answer, use the closest template only if its language, trigger, and added services all match the request. Otherwise start from an empty project. Report the choice and why.

## Apply the template

```bash
node scripts/templates.mjs get <id> --dir <folder>
```

`get` writes a new project into an empty folder. When the folder has files, it stages the template under `.azure-functions/templates/<id>` for you to merge. It never overwrites a file.

After the project exists, load the `azure-functions` skill for any change to it.
