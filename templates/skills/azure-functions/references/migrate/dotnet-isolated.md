# C# in-process to isolated worker

Use with the steps in the migrate playbook. This scenario owns Functions
model/configuration work. It does not own the separate C#/.NET language or TFM update.
Do not copy a guide's new TFM into the model-only phase.

## Quick recipe

Most apps need only this section. Open the sections below only when the app hits a case
the recipe does not cover, or when you must write a governed migration plan.

1. Run `migrate scan --dir <folder>`. Use its checklist as the edit list.
2. In the app `.csproj`, keep the current `TargetFramework`. Remove `Microsoft.NET.Sdk.Functions`
   and `Microsoft.Azure.Functions.Extensions`. Replace each `Microsoft.Azure.WebJobs.Extensions.*`
   reference with the matching `Microsoft.Azure.Functions.Worker.Extensions.*` package. Add
   `Microsoft.Azure.Functions.Worker`. For HTTP functions, add
   `Microsoft.Azure.Functions.Worker.Extensions.Http.AspNetCore` and
   `<FrameworkReference Include="Microsoft.AspNetCore.App" />`. Change the project SDK to
   `Sdk="Azure.Functions.Sdk/<version>"` (1.0.0+, 1.0.1+ for .NET 11) for every supported TFM.
   Add `<Using Include="System.Threading.ExecutionContext" Alias="ExecutionContext" />`
   (C# 10; on .NET Framework also set `<LangVersion>10</LangVersion>`).
3. Add `Program.cs` that builds `FunctionsApplication.CreateBuilder(args)`, calls
   `ConfigureFunctionsWebApplication()` for HTTP apps, moves every `FunctionsStartup`
   registration over, and runs the host. Delete the startup class and its assembly attribute.
4. In each function, change `[FunctionName("x")]` to `[Function("x")]` with the same name.
   Move `ILogger` method parameters to a constructor `ILogger<T>`. Change `[Queue]`/`IAsyncCollector`
   outputs to a return value or a multi-output type with `[QueueOutput]`.
5. System.Text.Json replaces Newtonsoft.Json. Change `[JsonProperty]` to `[JsonPropertyName]`,
   or register a Newtonsoft serializer, so wire formats stay the same.
6. In `local.settings.json` `Values`, set `"FUNCTIONS_WORKER_RUNTIME": "dotnet-isolated"`.
   The deployed app needs the same change (Flex: `functionAppConfig.runtime.name`). Do not
   apply it here; list it in the report as a required pending step with its own approval.
7. Decide Application Insights for the worker. The connection string often exists only in the
   deployed app settings, so check them too (`settings list` shows names only), not just local files. If either
   has it, read `docs get learn:dotnet-isolated-process-guide#application-insights` and either add
   the worker integration (packages and `Program.cs` registration) or record why host relay is
   enough. If neither has it, say so and that the worker integration is needed once it is enabled.
   Report the choice either way.
8. Run `dotnet build`, the existing tests, and `local verify --dir <folder>`. Confirm every
   function name still registers.

When the user fixes the target framework, keep it. If it is out of support, say so once in
the report and finish the conversion; do not block or retarget.

## Confirm applicability

Apply this scenario only to an identified C# in-process Functions app. Run
`check project --dir <folder>` and confirm the function source, app project,
and available worker setting. Do not classify the app as in-process from
`extensions.csproj` or its `Microsoft.NET.Sdk.Functions` reference alone. The
extension project can support a non-.NET app or C# script. Its TFM is not evidence
of the app's TFM. Use `docs get migrate/extensions` to review the project's role
and compatibility. Do not replace its packages or worker settings as part of an
app conversion. If evidence is missing or conflicts, block the affected
conversion and record what must be confirmed. Recheck before resuming the plan.

## Official sources and applicability

Research reviewed on 2026-09-18. Record current source dates and actual target applicability
in each migration plan; these snapshots are not permanent version pins.
Use a snapshot below as the recorded source for a decision when it applies to the actual
target. Request the page again for a different target, a newer requirement, a conflict,
or a necessary detail that the snapshot does not contain.

| Source | Use |
| --- | --- |
| Migration guide (`docs get learn:migrate-dotnet-to-isolated-model`) | Project, packages, startup, signatures, configuration, and deployment transition; page date 2026-09-14, source commit `f6a684c01948c31fa1bb769feced429f575c0090` |
| Isolated worker guide (`docs get learn:dotnet-isolated-process-guide`) | Supported targets, SDK resolution, HTTP, logging, serialization, publish; page date 2026-09-14, source commit `c6ee03c9ef1c10cef4a9bc01a4b8d31192448490` |
| Supported languages (`docs get learn:supported-languages`) and [.NET support](https://dotnet.microsoft.com/platform/support/policy/dotnet-core) | Host/model/runtime/OS/plan support and expiry |
| [C# language versions](https://learn.microsoft.com/dotnet/csharp/language-reference/configure-language-version) and [SDK selection](https://learn.microsoft.com/dotnet/core/versions/selection) | Distinguish language syntax, SDK, runtime, and target framework |
| Supported bindings (`docs get learn:functions-triggers-bindings#supported-bindings`) | Find the official page for every trigger/input/output binding actually used |
| Binding extensions (`docs get learn:functions-bindings-register`) | Extension registration and package model |
| Durable migration (`docs get learn:durable-task/durable-functions/durable-functions-migrate`) | Durable API/history changes only when used; older SDK examples do not override current general SDK guidance |
| Local development (`docs get learn:functions-develop-local`) and slots (`docs get learn:functions-deployment-slots`) | Actual local checks and separately approved slot operations |

The migration guide assumes host 4.x. For host 1.x/2.x/3.x, consult the linked
host upgrade guides (`docs get learn:migrate-version-3-version-4`)
and the 1.x guide (`docs get learn:migrate-version-1-version-4`).
Do not silently add host, language, or platform changes to this scenario.
Record unmet prerequisites and obtain a separate plan decision.
C# scripts need an explicitly scoped conversion to a project before this scenario.

In-process, .NET 8, and .NET 9 support ended on 2026-11-10.
Supported isolated targets are .NET 10, .NET 11, and .NET Framework 4.8.1.
Confirm Framework TFM, executing runtime, Windows, and dependency support separately.
Linux Consumption does not support .NET 10 or later. Do not change it to Flex without a separate
approved hosting-plan decision. A near-EOS intermediate needs an owner, expiry, support window,
next target, and rollback point; it is not final completion of a requested later update.

## Additional prerequisites and baseline

Run `env check --dir <folder> --lang dotnet` and `lifecycle --lang dotnet`.
Record the effective .NET SDK, executing runtimes/shared frameworks, `global.json`,
targeting packs, current TFM, test framework, and relevant build/CI settings.
A newer SDK building an old TFM is not a language/runtime migration.
Do not change runtime roll-forward to hide a missing runtime.
For Framework, check Windows reference assemblies/build tools and runtime separately.

Resolve effective `NuGet.Config`, machine/user/directory settings, package source mapping,
corporate feeds, authentication, proxy, TLS, cache, and permitted temporary paths.
Use approved existing configuration. No TLS bypass, permanent feed replacement, or
unrelated tool installation. See [NuGet configuration](https://learn.microsoft.com/nuget/consume-packages/configuring-nuget-behavior).

After inspecting hooks, record concrete commands and cwd in the plan, for example:

```text
dotnet --info
dotnet restore <Functions-project.csproj>
dotnet build <Functions-project.csproj> --no-restore
dotnet test <existing-test-project.csproj>
local verify --dir <folder>
```

These are templates, not approval to run. Identify the actual projects and test commands;
tests can invoke restore, scripts, or services. Verify from the approved project or
output directory with the correct SDK and Core Tools integration. Do not launch a
second host implicitly through another build command.
Record baseline outputs and business fixtures before changing expected behavior.
If no existing tests exist, record that fact; it does not remove trigger E2E requirements.

## Model/config conversion, with the current TFM unchanged

1. Confirm a supported same-TFM isolated target, compatible worker/extensions, host, OS,
   and SKU. Do not retarget in-process to a TFM it does not support. If no supported
   same-TFM path exists, show the actual support/package constraint, not just a build
   error. Mark model work blocked, report it, and use the playbook's language-stage handoff
   for an approved prerequisite. Record the model work the follow-up must finish afterward.
2. Change the project SDK to `Azure.Functions.Sdk` with an effective version, either inline
   or through `global.json` `msbuild-sdks`. The current guide requires this SDK for
   supported isolated targets, not only after a TFM update.
   Keep `Microsoft.Azure.Functions.Worker` explicit. Remove `Microsoft.NET.Sdk.Functions`,
   `Microsoft.Azure.Functions.Worker.Sdk`, and `FunctionsEnableWorkerIndexing`.
   Remove redundant `OutputType` and `AzureFunctionsVersion` properties when following
   the new SDK's defaults; inspect custom build logic before changing it.
   Add the threading alias from the guide's project file in this stage, not after a
   language update:

   ```xml
   <Using Include="System.Threading.ExecutionContext" Alias="ExecutionContext" />
   ```

   It is a C# 10 global using, not a .NET 10 feature. It builds on `net8.0` as is. For
   `net48`/`net481`, the default C# 7.3 rejects it (CS8370); set `<LangVersion>10</LangVersion>`
   or later in the same stage, or omit the alias if no source needs it.
3. Resolve four distinct inputs: selected .NET SDK, Functions project SDK, application
   dependency graph, and generated host-extension graph. Restore the Functions project
   directly; solution/traversal restore alone can omit the extension post-restore hook.
   Do not edit, reference, or directly build `obj\azure_functions.g.csproj`.
   Check custom extension discovery: derived `WebJobsStartupAttribute` and project-reference
   `ExtensionInformationAttribute` metadata have documented limits.
4. Replace app-level WebJobs extension references/code with the applicable isolated
   `Microsoft.Azure.Functions.Worker.Extensions.*` APIs. Remove
   `Microsoft.Azure.Functions.Extensions`. Only add extensions the app uses.
   Legitimate WebJobs dependencies in the SDK-generated host project or transitive graph
   are not an app migration defect. Do not delete them or ban the name across all artifacts.
5. Move `FunctionsStartup` registrations to `Program.cs`; preserve service lifetimes,
   configuration, options, initialization, and middleware behavior. Remove the old class
   and assembly attribute after transfer. The process must build and run its host.
   DI migration is required independently of any HTTP integration choice.
6. Map `[FunctionName]` to `[Function]` while retaining exact function names.
   Update trigger/input/output attributes, arguments, and supported types from each
   binding's isolated documentation. Replace output parameters with supported return/
   multi-output shapes. Replace `IAsyncCollector<T>` or `IBinder` only with a supported
   output or client approach that retains the contract. Use `FunctionContext` where
   invocation context is needed; the threading `ExecutionContext` alias is not its substitute.
7. Convert method-parameter `ILogger` injection to constructor `ILogger<T>` or a supported
   `FunctionContext` logger. Separate host filters in `host.json` from worker filters.
   Preserve required levels, categories, correlation, exceptions, and telemetry.
   Follow the selected Application Insights or OpenTelemetry setup and target versions;
   do not enable both pipelines blindly or assume guide examples override app contracts.
   This is a required check. The app sends telemetry to Application Insights when
   `APPLICATIONINSIGHTS_CONNECTION_STRING` or `APPINSIGHTS_INSTRUMENTATIONKEY` is in local or
   deployed app settings, or it references Application Insights packages. Read
   `docs get learn:dotnet-isolated-process-guide#application-insights`, choose direct
   integration (packages plus `Program.cs` registration) or relay through the host, and write
   the choice and its reason in the plan and the report. When no source has it, report that and
   when the worker integration becomes necessary. A silent report fails DI-10.
8. For HTTP apps, select a supported HTTP model and keep startup, references, request/
   response types, serialization, and async stream I/O consistent. ASP.NET Core integration
   uses `ConfigureFunctionsWebApplication`, its HTTP extension, and applicable framework
   reference. The built-in worker HTTP path uses its supported types/startup instead.
   Do not force `Http.AspNetCore` into a non-HTTP app. The guide's recommendation to keep
   an ASP.NET shared-framework reference for performance is not a non-HTTP completion rule.
9. Preserve JSON property names, null/enum/date behavior, encoding, and output contracts.
   The default changes from Newtonsoft.Json to System.Text.Json can silently ignore old
   serialization attributes. Update attributes or configure the appropriate serializer.
   ASP.NET HTTP serialization and general worker serialization are distinct pipelines.
   Compare original fixtures; never rewrite expectations to match the migration.
10. Set the worker runtime setting and keep the binding settings.
    - Put `"FUNCTIONS_WORKER_RUNTIME": "dotnet-isolated"` in the `Values` section of `local.settings.json`.
    - Do this when the file exists. Also create the file when the local host needs it to start.
    - Keep `local.settings.json` git-ignored and out of publish output. Put no secrets in it for this change.
    - A temporary shell environment variable alone is not evidence for DI-13.
    - Write `FUNCTIONS_WORKER_RUNTIME=dotnet-isolated` as the exact setting in the plan and in the final report.
    - For Azure and IaC, propose `FUNCTIONS_WORKER_RUNTIME=dotnet-isolated` on plans that use it.
      For Flex code packages, set `properties.functionAppConfig.runtime.name` to `dotnet-isolated`
      and set `runtime.version` to the target version. Do not add the legacy Azure app setting on Flex.
    - The Azure change is required, not optional. An isolated package on an app that still says
      `dotnet` does not run its functions. List it in the report as a pending step with its own approval
      (`settings set` through the configure playbook, on a slot or test app first), and name the
      order: change the setting together with the first isolated deployment.
    - Do not deploy. A proposal is not proof of the deployed state.
    - In the plan and the report, write the setting as one positive sentence on its own line.
      Example: "Set FUNCTIONS_WORKER_RUNTIME=dotnet-isolated in local.settings.json."
    - Write the old in-process value `dotnet` only in a separate sentence.
    - Preserve connection setting names and effective `host.json` values.
      Translate version-specific extension settings if their schema changed.
      Worker-only configuration does not supply host binding settings.
      Keep `host.json` in the build and publish output.
11. Build, run existing tests, and apply the completion table below. A coherent conversion
    can have temporary errors, but its accepted checkpoint must meet its required gates.

Use the latest stable versions that are compatible with the approved tuple, and record
the resolved versions. As dated evidence, the guide lists Worker minima of 2.50.0 for
.NET 10, 2.0.0 for .NET 9, and 1.16.0 for .NET 8/Framework, with Functions SDK 1.0.0+.
For .NET 11, use `Azure.Functions.Sdk` 1.0.1 or later and reference Worker explicitly.
Learn recommends Worker 2.50.0 or later.
The migration example uses Worker 2.52.0 and HTTP AspNetCore 2.1.0 for .NET 10.
Minima and examples are not permanent pins or permission to update the TFM.

## Binding and environment checks

For each used binding, save its isolated/version-specific source and chosen API mapping
in the plan. The binding index (`docs get learn:functions-triggers-bindings#supported-bindings`)
links Timer, Storage, Cosmos DB, Service Bus, Event Hubs, Event Grid, Durable, Kafka,
RabbitMQ, SQL, and other supported bindings. Follow only the relevant paths.
Preserve entity/connection names, cardinality, retries, settlement, sessions, cancellation,
checkpointing, duplicates, schedules, and shared-library consumers as applicable.

For Durable, check orchestrator/activity/entity APIs, replay safety, serializer, task-hub
identity, and persisted-history compatibility. Keep customer hubs and live instances untouched.
A new synthetic orchestration does not prove existing history can resume.

Choose checks from observed risks: JSON fixtures, HTTP valid/error responses, controlled
message success/failure, partition/checkpoint behavior, timer semantics, Durable replay,
and custom binding discovery. Use only approved environments. Do not inject failure or
restart tests into a live service. No universal log line proves every listener is ready.

Event Grid local replay (`docs get learn:event-grid-how-tos`)
can test host dispatch for the selected schema. It does not prove subscription validation,
delivery/retry, filtering, dead-lettering, or real identity. The reviewed guidance identifies
no official Event Grid or Key Vault emulator; do not claim universal nonexistence.
Azurite covers selected Storage APIs, not all services or production scale.
Service Bus/Event Hubs emulator restart loses data/entities and cannot prove production
retention. Check exact images, dependencies, transports, identity limits, and persistence.
For [Cosmos Linux vNext](https://learn.microsoft.com/azure/cosmos-db/emulator-linux),
some APIs return success without implementation; .NET needs HTTPS. Check telemetry and
approved certificate trust. An emulator health probe is not a Functions listener check.

## Separate .NET language handoff

Enter the playbook's language-stage handoff only for a requested and approved update, or for an approved
prerequisite. The .NET version update is not this skill's work.

Check whether the official .NET upgrade agent is available in the actual client.
If it is not installed, you cannot install it for the user: each client adds it through
its own marketplace, extension, or installer step that needs the user's own confirmation.
Do not do the version update here instead. Give the user the steps for the actual client
from the official
[GitHub Copilot upgrade installation guide](https://learn.microsoft.com/dotnet/core/porting/github-copilot-upgrade/install?pivots=github-copilot-app)
(page reviewed on 2026-07-07), which has separate steps for Visual Studio, VS Code,
Copilot CLI, the Copilot app, and GitHub.com. Then ask the user to confirm that the agent
is in the client's agent list. Starting the agent can download software, so get
permission before you use it. If the user declines, or the installation fails, record a
blocked handoff with the cause.

Delegate through the agent's own discovery and use the capability that the installed
version exposes. Do not invent a tool name. If direct delegation is not available, give
the user the agent-switch instructions with the saved handoff packet. The external agent
can require its own confirmation UI; supplied answers do not guarantee unattended
operation. A client that cannot use the prepared answers is a blocked handoff, not
permission to bypass the UI.

The handoff packet includes the target TFM and projects, permitted toolchain changes,
the baseline and checkpoint, incomplete model work, completed Functions settings, the
original behavior, Git-operation permissions, and all pending completion IDs. The
external agent must not redo accepted model work, change SKU, create branches or
commits, or expand scope without authorization. Its `azure-functions-upgrade` scenario
is not a reason to restart this model migration.

When the agent returns, review the diff, apply the Functions follow-up below, and
evaluate every remaining completion ID. Finish the Functions follow-up before final acceptance.

## Functions follow-up after the language stage

Check the selected TFM, effective SDK resolution, CI/build/publish paths, and compatible
Worker/extensions again. Use `net10.0` only when .NET 10 is the approved destination.
If the model phase completed, retain `Azure.Functions.Sdk` and the explicit Worker
reference. Requirements applicable to that completed model-only phase must not have
been deferred until the language update.
If the model phase was blocked on a language prerequisite, apply the recorded full
model/config conversion now in a distinct phase, including project SDK, Worker, DI,
bindings, serialization, and settings. Evaluate DI-01 through DI-16 on this artifact;
do not report the blocked earlier phase as passed.

Rerun direct project restore/build, existing tests, host registration/log checks, and
required E2E against the returned artifact. Recheck every applicable ID and invalidate
prior proof affected by SDK, dependencies, configuration, or source changes.
Do not infer failure from a missing legacy `functions.metadata` file: verify the selected
SDK's actual indexing and packaging behavior.

## Definition of done

These stable IDs are shared by planning, phase review, final review, and evaluation.
For each app and phase, record `pass`, `fail`, `blocked`, or `not-applicable`, with artifact,
proof, and applicability reason. A future check can be pending in the live plan; at delivery,
missing required proof is blocked. N/A needs a condition below, not a tool or permission gap.
Optional improvements do not change this required checklist.
Use the cheapest proof that settles each row. Reuse output you already have, such as the DI-02
build output, before running a new command. Run a publish, deploy, or live service call only
when the requested scope or the row itself needs it.

| ID | Required condition | Evidence and applicability |
| --- | --- | --- |
| DI-01 | Supported host/model/TFM/OS/SKU/toolchain tuple; model stage keeps its current TFM | Dated support, effective project values, phase diffs; unavailable support or required prerequisite remains blocked |
| DI-02 | Restore and build succeed | Direct Functions project commands, exit results, effective SDK and application/host-extension graphs for the current artifact |
| DI-03 | Existing unit/local tests succeed | Actual commands and original expectations; N/A only if inventory proves no such tests exist, not when they cannot run |
| DI-04 | `func` starts with expected functions, required listeners, and expected logs without unresolved errors | Expected versus actual function inventory, host/worker/listener evidence and redacted logs; function list alone is insufficient |
| DI-05 | Agreed trigger E2E succeeds with original business outputs | Input, environment, actual result, expected result, and artifact for each scenario; unavailable/denied required service checks are blocked, not N/A |
| DI-06 | Explicit `Microsoft.Azure.Functions.Worker` reference resolves compatibly | Actual app package declaration and resolved graph; central version management is allowed |
| DI-07 | App direct WebJobs/legacy Functions packages and code are migrated | App references/imports/types replaced with applicable Worker/extension APIs; generated host-extension and legitimate transitive WebJobs dependencies are excluded from the prohibition |
| DI-08 | Function attributes, trigger/input/output types and arguments are isolated-compatible | Per-function mapping retains names, routes, authorization, cardinality and outputs; no unsupported collector/binder/signature remains |
| DI-09 | `Program.cs` owns required DI/startup and starts the worker host | Registrations/lifetimes/configuration preserved; old `FunctionsStartup` class/attribute removed; no old startup is required when none existed |
| DI-10 | Isolated logging and telemetry preserve required behavior | Supported logger acquisition, separate host/worker filters, expected logs and correlation; when the app uses Application Insights, the recorded choice of direct worker integration or host relay, and its packages and `Program.cs` registration when direct |
| DI-11 | HTTP integration, startup, types, async I/O, and HTTP serialization agree | Applicable official HTTP mode and runtime requests; N/A for no HTTP triggers, not an obligation to add HTTP dependencies |
| DI-12 | JSON and output contracts remain unchanged | Original fixtures for names/nulls/enums/dates/encoding and current outputs; account for Newtonsoft attributes and separate serializer pipelines |
| DI-13 | Worker/runtime configuration and binding settings are correct | Local `FUNCTIONS_WORKER_RUNTIME=dotnet-isolated`; plan-specific Azure and IaC change listed in the report as a required pending step; retained connection names; effective `host.json`. A shell-only variable is insufficient evidence; deployed state needs separate proof |
| DI-14 | Current Functions project SDK and compatible build setup are effective | `Azure.Functions.Sdk` inline or effective `global.json`, no obsolete Worker.Sdk/indexing property, correct generated-helper handling and SDK-compatible output; the `ExecutionContext` alias added in this stage (with `LangVersion` 10+ on .NET Framework) or omitted with a reason |
| DI-15 | Packaging includes required host configuration and excludes local secrets/settings | Project item settings (`host.json` copied, `local.settings.json` not published) and the DI-02 build output; no secret-bearing file in the diff; run `dotnet publish` only when packaging or deployment is in the requested scope; do not deploy to prove packaging |
| DI-16 | Used binding, Durable, and shared-consumer contracts are preserved | Selected behavior/replay/consumer evidence; N/A only for absent surfaces with inventory proof; new Durable instances do not prove old history |
| DI-POST-01 | After language handoff, the effective TFM and affected toolchain/CI paths match the approved destination | Returned diff and resolved values; `net10.0` only for approved .NET 10; N/A if no language stage is requested/needed |
| DI-POST-03 | Functions follow-up and all affected checks pass on the returned artifact | New restore/build/tests/host/E2E evidence and ID reconciliation; N/A only if no language stage; requested but unavailable handoff stays blocked |

For a mixed app, evaluate DI-11 and DI-16 per applicable surface instead of marking the
whole row N/A because one function lacks that feature.
No language stage makes conditional POST rows N/A with a reason. A requested but missing
handoff makes them blocked. A genuine unchanged baseline test failure stays a reported
failure/exception, not passing DI-03.
Final requested-scope completion needs all applicable mandatory checks and cleanup.
Retain useful partial model results when E2E, language handoff, or platform checks block.
