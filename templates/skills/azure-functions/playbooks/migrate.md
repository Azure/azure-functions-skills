# Playbook: migrate (R2 local changes; R3 for Azure changes)

Use only when the user explicitly asks to **migrate, upgrade, or update** a Functions project
or app: host version, language or runtime version, programming model, .NET in-process to
isolated, extension bundles, binding extensions, or Durable Functions. A `lifecycle.*` finding
from `check`, or a review that recommends a migration, is not a request; offer this playbook and
wait. A request for a report or plan does not authorize code changes.

## Steps

1. Inspect the current state. Local: `check project --dir <folder>` and read the project files.
   Deployed: `check app --app <app>` and `app inspect`. Use `lifecycle --lang <l>` to pick a
   supported target; do not take versions from old examples. Azure access is not needed for
   local work.
2. Select the scenario rows that match what you observed, not only the user's words. Read only
   those recipes and their stated dependencies:

| Observed | Recipe |
| --- | --- |
| Host v3 (`FUNCTIONS_EXTENSION_VERSION` `~3`, old SDKs) | `docs get migrate/host-v4` |
| C# in-process (`Microsoft.NET.Sdk.Functions`, `FUNCTIONS_WORKER_RUNTIME=dotnet`) | `docs get migrate/dotnet-isolated` |
| .NET version (TFM) update | `docs get migrate/dotnet-version` |
| Node.js model v3 (`function.json` per function) to v4 | `docs get migrate/node-model-v4` |
| Python model v1 (`function.json`) to v2 (decorators) | `docs get migrate/python-model-v2` |
| Other language or host version | `docs get migrate/runtime-versions` |
| Extension bundle v1, v2, or v3 | `docs get migrate/bundles-v4` |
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
   approves and update it at each stage so the work can resume.
4. Make only the approved changes, one stage at a time; each stage leaves a working app. Keep
   host, language, programming model, and extension versions as separate stages. Keep existing
   behavior and unrelated settings. Update build, IaC, and pipeline files only when the
   migration requires it.
5. Verify: build, existing tests, then `local verify --dir <folder>` (host starts, the expected
   functions are registered, triggers run). Run `check project` again. Report completed changes,
   failed checks, and anything not verified, with the recipe's completion IDs when it has them.

## Language-stage handoff

A language or TFM update that the recipe marks as a separate stage is a handoff. For .NET, the
dotnet-isolated recipe names the official .NET upgrade agent and the handoff packet. Do not
install agents or tools without the user's consent. Do not simulate a delegation. If it is not
available, record the blocked stage and its resume point. After it returns, review the diff,
apply the recipe's Functions follow-up, and verify again.

## Guardrails

- Local evidence limits what you can claim: a local host run does not prove cloud identity,
  networking, scale, or delivery. Do not claim Azure success from local checks.
- Do not change the hosting plan, app settings, or deploy as part of the migration. Those are
  separate approved steps through the configure, deploy, or operate playbooks; use a slot when
  the user wants to test in Azure first.
- Never print secrets; read settings by name only.

## Done when

Every in-scope stage is applied and verified or recorded as blocked with a resume point, and the
user has the report.
