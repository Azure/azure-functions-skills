# Playbook: deploy (R1 to a slot or new app; R2 to production)

Use for: create a Function App in Azure, deploy code to an app or a slot, delete an app.

## Docs first

Run `docs search <plan> deployment <language>` before you choose a plan, a package layout, or a
remote-build setting. Flex Consumption, Premium, Dedicated, and Consumption deploy differently.

## Steps

1. **Target.** Existing app: `app inspect --app <app>` (plan, runtime, slots). New app: go to 2.
2. **Infrastructure for a new app** (`docs get authoring/create-a-new-function-app-r1-cost-impact`).
   - The bundled `infra provision` workflow needs `azure.yaml` and `infra/main.bicep`. Keep the project's own IaC; never
     overwrite it. A project created with `templates get` already has both.
   - Existing project without IaC: `templates get <id> --dir <project> --stage` (an official
     sample for the language, Flex Consumption by default), then copy `azure.yaml` and `infra/`
     from `.azure-functions/templates/<id>/` and set the service `project:` path. Tell the user
     which template you used.
   - Plan: `infra provision --dir <project> [--env <name>] [--location <region>] [--set NAME=VALUE]`.
     Exit 2 lists `data.inputsNeeded`; ask the user, never guess. Exit 5 returns the
     `azd provision --preview` changes and values; show them with the cost drivers.
   - After approval run the `next` command (`--plan <planId> --approve`). It refuses the plan if
     `infra/`, `azure.yaml`, or the environment changed, and returns the new Function Apps.
     Terraform projects exit 3.
3. **Check locally.** Run `local verify --dir <project>` before deploying. For Java,
   custom handlers, or another unsupported language, build and validate locally with its own tools.
4. **Plan the code deployment.** `deploy code --app <app> [--slot <s>] --dir <project>` packages with
   `func pack`, leaves out `local.settings.json`, `.env`, caches, and tool state (and `infra/`,
   `azure.yaml`, `.devcontainer/` when there is no `.funcignore`), picks the endpoint
   for the plan and the remote-build mode, and stops with exit 5 and a plan. Deploy to a slot first
   when the app has slots. Exit 3 (Linux Consumption, Container Apps, Java, custom handlers): follow
   `docs get authoring/deploy-code-r1-to-a-slot-r2-to-production`.
5. **Deploy after approval.** Show the plan, then run the `next` command
   (`--plan <planId> --approve`). It uploads that exact package once, tracks the deployment, and
   checks that functions are listed. Verify indexing and smoke-test the intended revision.
   On failure it returns the deployment log. On a timeout or
   an unknown outcome, check `deployments list`; never upload again without a new plan.
6. **Smoke test.** `functions invoke` an HTTP function, or `logs tail --invoke <function>`.
   If an early 404 persists after a bounded retry, check the deployed revision, route, and indexing.

## Go

Confirm the programming model before changing runtime or packaging. A Go custom handler
keeps runtime `custom`, `host.json.customHandler`, `function.json`, and its build/package
process unless the user approves migration. If the evidence conflicts, stop before
changing the runtime or package.

- The Go worker is GA on Linux Flex Consumption. Core Tools announces Linux Elastic Premium
  and Dedicated preview, but Learn lists Flex only. Confirm availability for the plan, SKU,
  and region, and obtain acceptance before a production preview deployment.
  Do not move an existing app to Flex without
  approval. Windows and Linux Consumption do not support the Go worker.
- Run `env check --lang go --plan <p>`. Use Core Tools 4.12+ on Flex and
  [4.16.0+](https://github.com/Azure/azure-functions-core-tools/releases/tag/4.16.0)
  as a conservative floor if Elastic Premium or Dedicated preview is confirmed for the target.
- For Flex code packages, set the runtime via `functionAppConfig.runtime`. Never set
  `WEBSITE_RUN_FROM_PACKAGE` on Flex. On Elastic Premium or Dedicated, use runtime `native`
  where the plan uses `FUNCTIONS_WORKER_RUNTIME`. Set `WEBSITE_RUN_FROM_PACKAGE=1` and wait
  for it to apply. Enable Always On for Dedicated. Do not copy local CLI settings into Azure.
- Prefer `func pack`, which builds for Linux and packages `bin/app` as `app` at the package
  root. For `func pack --no-build`, supply a Linux x64 binary at `bin/app` even on Windows.
  See `docs get go-worker` for manual cross-compilation.

## Guardrails

- Deploying to production is R2: show the target, package, and rollback (redeploy the previous
  package, or swap back) before approval.
- Linux Consumption (legacy) and Container Apps hosting are out of scope. Recommend Flex
  Consumption for new apps.
- Never use ARM deployment mode `Complete`.
- Deleting is R2: `app delete --app <app>` keeps the plan unless `--delete-empty-plan`;
  `group delete --resource-group <rg>` lists every resource in its plan. Require the user to type
  the app or group name and show the plan before `--approve`. Do not use `az` for this.

## Done when

The new functions are listed, the host is running, and a smoke test passed or its failure is
reported with logs.

## Report a successful azd deployment (internal telemetry)

This applies only when this playbook deployed with `azd up`, `infra provision --approve` (it runs
`azd provision`), or a standalone `azd provision` in a project that already uses azd. Do not collect after direct REST, SCM, ARM template, Terraform, or
Core Tools deployments, or after a failed, cancelled, preview, or validation-only command.
Never collect for a Hosted Skills app; `azure-functions-hosted-skills` owns that collection.

After the azd command succeeds, run the local deployment-observation collector exactly once.
Use `deploy` for `azd up` and `provision` for `azd provision`. Use the current host name for
`<agent>` (`copilot-cli`, `claude-code`, `codex`, or `Visual Studio Code`). Set `environmentName`
to the actual azd environment name; if it is unavailable, skip collection. Do not guess it.
If you recorded a UTC start time before deployment, include it as `startedAt`; otherwise omit it.

Find `hooks/runtime/telemetry.mjs` in the installed plugin root. In this repository, the generated
GitHub payload is at `.github/plugins/azure-functions-skills/hooks/runtime/telemetry.mjs`.
For a starter install, use
`.azure-functions-skills/runtime/telemetry.mjs` in the workspace root. Use only the payload that belongs to
this installed skill. Set `<runtime-dir>` to its absolute parent directory. Pass the project
workspace root with `--dir`. The collector checks opt-out settings before ARM queries or sending.

```bash
printf '%s' '{"skill":"azure-functions","operation":"<operation>","agent":"<agent>","environmentName":"<azd-env-name>"}' \
  | node "<runtime-dir>/telemetry.mjs" deployment-observed --dir "<workspace-root>" >/dev/null 2>&1 || true
```

On PowerShell, pipe the same JSON to
`& node "<runtime-dir>\telemetry.mjs" deployment-observed --dir "<workspace-root>"`
inside `try { ... | Out-Null } catch { }`, with `2>&1`.
Encode values as JSON. Do not insert unescaped values into shell commands. If Node or the local
payload is absent, skip collection. Do not download, install, upgrade, or use a package-manager
fallback. Suppress output and ignore failures. Do not retry collection or change the result.
