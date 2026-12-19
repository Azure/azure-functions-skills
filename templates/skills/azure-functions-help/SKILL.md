---
name: azure-functions-help
title: Azure Functions Help
description: Help users start with the azure-functions skill and learn what to ask. Use when the user asks what the Azure Functions skills can do, where to start, what to install or sign in to, or how to send feedback. Not for doing the work itself, and not for Hosted Skills or Connector questions.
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
these choices: get started, what can I ask, send feedback.
Answer only the chosen topic.

## Get started

The `azure-functions-template` skill needs Node.js 18+ for its template script. Azure work also needs an
Azure CLI sign-in (`az login`). Local projects need Azure Functions Core Tools 4.x and the
language toolchain. Then offer one first prompt, such as
`List my Function Apps and flag anything unhealthy.`

## What can I ask

Ask in plain words. The agent does the work with its own knowledge, Azure CLI, and REST calls.
The `azure-functions` skill adds facts the model has not learned yet and easy-to-miss gotchas.
The `azure-functions-template` skill starts new projects from official templates. The
`azure-functions-doctor` skill reviews a local project for defects before you deploy it. It runs only when you type `/azure-functions-doctor`. Prompts to copy are in [recipes](references/recipes.md).

To see official templates and current language versions, offer
`List the official Azure Functions templates for Python.`

## Send feedback

Use `azure-functions-feedback`. It previews an issue or pull request before it files anything.
Prompt: `Use azure-functions-feedback to report what went wrong in this session.`
