# Playbook: migrate (R2 local changes; R3 for Azure changes)

Use only when the user explicitly asks to **migrate, upgrade, or update** a Functions project
or app: host version, language or runtime version, programming model, .NET in-process to
isolated, extension bundles, binding extensions, or Durable Functions. A `lifecycle.*` finding
from `check`, or a review that recommends a migration, is not a request; offer this playbook and
wait. A request for a report or plan does not authorize code changes.

## Steps

1. Inspect the current state. For a local C# in-process migration, run
   `migrate scan --dir <folder>` first and use its checklist. For other local migrations,
   run `check project --dir <folder>` and read the project files.
   Deployed: `check app --app <app>` and `app inspect --app <app>`. Use `lifecycle --lang <l>` to pick a
   supported target; do not take versions from old examples. Azure access is not needed for
   local work.
   Distinguish the app's own source and manifest from an `extensions.csproj`, generated
   files, and nested or unrelated apps. An extension project's TFM or
   `Microsoft.NET.Sdk.Functions` reference does not prove that the app is .NET in-process
   or that the extension project needs retargeting. Resolve unclear project roles before
   selecting a migration. See `docs get migrate/extensions`.
2. Select the scenario rows that match what you observed, not only the user's words. Read only
   those recipes and their stated dependencies:

| Observed | Recipe |
| --- | --- |
| Host v3 (`FUNCTIONS_EXTENSION_VERSION` `~3`, old SDKs) | `docs get migrate/host-v4` |
| C# in-process (`Microsoft.NET.Sdk.Functions`, `FUNCTIONS_WORKER_RUNTIME=dotnet`) | `docs get migrate/dotnet-isolated` |
| .NET version (TFM) update | `docs get migrate/dotnet-version` |
| Node.js model v3 (`function.json` per function) to v4 | `docs get migrate/node-model-v4` |
| Go custom handler (`host.json.customHandler` and Go module or executable) to Go worker | `docs get migrate/custom-handlers-to-go` |
| Python model v1 (`function.json`) to v2 (decorators) | `docs get migrate/python-model-v2` |
| Python Blob `func.InputStream` to SDK types | `docs get migrate/python-blob-sdk` |
| Python HTTP endpoints to streaming | `docs get migrate/python-http-streaming` |
| Other language or host version | `docs get migrate/runtime-versions`; for Python, follow the language-stage handoff below |
| Extension bundle v1, v2, or v3 | `docs get migrate/bundles-v4`; also load `docs get migrate/extensions` and, when Durable is used, `docs get migrate/durable-v2` |
| Binding extension packages | `docs get migrate/extensions` |
| Durable Functions extension | `docs get migrate/durable-v2` |
| Existing Bicep, ARM, or deploy scripts to update | `docs get migrate/infrastructure` |
| Existing GitHub Actions or Azure Pipelines to update | `docs get migrate/pipelines` |

   No row matches: report what you found and the missing scenario, and stop before converting.
   More than one row: ask which to run first. Then `docs search <topic>` for the current
   Learn section; prefer it over a dated snapshot in a recipe.
3. Present one gap report and plan: current state, proposed target, required changes, unchanged
   behavior, checks, unknowns, and sources. Ask only for decisions that remain open. Do not ask
   again for scope already approved. For a large migration, save the plan to a file the user
   approves and update it at each stage so the work can resume. If a separate language
   update is relevant, record whether it happens now, later, or not at all. For a planned
   update, include the required Functions follow-up even if another tool does the update.
4. Make only the approved changes, one stage at a time; each stage leaves a working app. Keep
   host, language, programming model, and extension versions as separate stages. Keep existing
   behavior and unrelated settings. Update build, IaC, and pipeline files only when the
   migration requires it. Recheck the selected app and project roles before applying or
   resuming a saved conversion. If evidence changes, revise the plan before editing.
5. Verify: build, run existing tests, then use `local verify --dir <folder>` to check host startup
   and indexing. `local verify` starts and stops the host itself; do not also run `func start`
   for the same check. Check `data.invocation` for the HTTP call, if any. Test non-HTTP delivery
   and processing separately. Use the language's own local workflow for Java and custom handlers.
   Run `check project` again. Report completed changes,
   failed checks, and anything not verified, with the recipe's completion IDs when it has them.
   List every Azure-side change the recipe marks as required (for example, the app's
   `FUNCTIONS_WORKER_RUNTIME` value) as a pending step with its own approval. Do not leave it
   out because it was not applied.

## Language-stage handoff

A language or TFM update that the recipe marks as a separate stage is a handoff. For Python, use
`docs get migrate/python-language` and return to the selected recipe once the version stage
passes. For .NET, the dotnet-isolated recipe names the official .NET upgrade agent and the
handoff packet. Do not
install agents or tools without the user's consent. Do not simulate a delegation. If it is not
available, record the blocked stage and its resume point. After it returns, review the diff,
apply the recipe's Functions follow-up, and verify again.

## Guardrails

- Local evidence limits what you can claim: a local host run does not prove cloud identity,
  networking, scale, or delivery. Do not claim Azure success from local checks.
- Do not change the hosting plan, app settings, or deploy as part of the migration. Those are
  separate approved steps through the configure, deploy, or operate playbooks. Use a slot for
  Azure testing only on plans that support slots. On Flex, use a separate test app and consider
  rolling updates for production.
- Never print secrets; read settings by name only.

## Done when

Every in-scope stage is applied and verified or recorded as blocked with a resume point, and the
user has the report.
