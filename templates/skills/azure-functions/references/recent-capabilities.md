# Recent capabilities and changes

This list covers Azure Functions capabilities and changes that may be newer than the model's training data, or that the model tends to get wrong. It is a pointer list, not an authoritative source: confirm status, versions, and limits at the linked source before relying on an entry.

Maintenance:
- Add an entry when a new runtime, extension, or hosting change makes remembered knowledge produce wrong code or configuration.
- Remove an entry once the model handles it correctly without this file, or when official documentation covers the missing facts.
- Update `Last verified` whenever the entry is checked against its source.

---

## Language and host support status

- **Status:** Changes every few months. Never retire this entry; keep it a pointer, not a table (last verified 2026-12)
- **What it is:** The template manifest lists the supported, preview, deprecated, and default versions per language. Read `runtimeVersions` for the language in the manifest linked under Source, or run `list --lang <language>` from the `azure-functions-template` skill. The manifest has no dates.
- **Applies when:** Choosing or upgrading a language version, or answering whether a version is still supported.
- **Watch for:**
  - Legacy Linux Consumption stops at Python 3.12 and Node.js 22; newer versions need Flex Consumption. Linux Consumption retires on 2028-09-30. Functions host 3.x on Linux Consumption stopped running after 2026-09-30. Netherite storage for Durable Functions ends on 2028-03-31.
  - The manifest has no end-of-support dates. Announced dates: Node.js 20 ended 2026-04-30. Python 3.10 ended 2026-10-01. .NET 8, .NET 9, and PowerShell 7.4 ended 2026-11-10. Node.js 22 ends 2027-04-30. Java 8, 11, and 17 end 2027-09-01.
- **Source:** https://cdn.functions.azure.com/public/templates-manifest/manifest.json, https://learn.microsoft.com/azure/azure-functions/supported-languages, https://learn.microsoft.com/azure/azure-functions/functions-versions

## Go worker

- **Status:** GA on Flex Consumption since 2026-11-17. Durable support and the standalone Durable Task SDK for Go are preview (last verified 2026-12)
- **What it is:** A native Go worker. Learn covers plan support, Go versions, registration, `func pack`, and Durable requirements. Read the Go developer reference first.
- **Applies when:** Writing, building, or deploying a Go Functions app.
- **Watch for:**
  - The module path is lowercase, `github.com/azure/azure-functions-golang-worker`, although the GitHub repository is `Azure/azure-functions-golang-worker`. Go module paths are case-sensitive.
  - Detect the Go worker by that dependency, `worker.Start` in source, or `FUNCTIONS_CLI_NATIVE_LANGUAGE=go`. `FUNCTIONS_WORKER_RUNTIME=native` or an executable alone does not prove it.
  - `func start` builds for the local OS, for example `bin\app.exe` on Windows. Never package that binary. `func pack` builds a Linux x64 binary at `bin/app`.
  - With `func pack --no-build`, supply a Linux ELF x64 binary at `bin/app` with no `.exe` extension: `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o bin/app .`.
  - SDK-type triggers such as Blob need a blank import, for example `_ "github.com/azure/azure-functions-golang-worker/triggers/blob"`.
  - Unsupported input bindings and non-HTTP output bindings use the Azure SDK for Go instead.
  - Durable uses the `middleware/durabletask` module and `durabletask.ClientInput()`. Entities and Flex worker-only containers are not supported.
  - A Go app has no `scriptFile` or `entryPoint`. Checks that look for an interpreted entry file do not apply.
- **Source:** https://learn.microsoft.com/azure/azure-functions/functions-reference-go, https://azure.github.io/azure-functions-golang-worker/, https://github.com/Azure/azure-functions-golang-worker/releases

## .NET 11 isolated worker

- **Status:** Documented on Learn (last verified 2026-12)
- **What it is:** .NET 11 uses `Azure.Functions.Sdk` 1.0.1 or later and an explicit `Microsoft.Azure.Functions.Worker` reference. Learn recommends Worker 2.50.0 or later.
- **Applies when:** Creating or upgrading a .NET project.
- **Watch for:** In-process model support ended on 2026-11-10. .NET 10 and later on Linux Consumption must move to Flex Consumption first.
- **Source:** https://learn.microsoft.com/azure/azure-functions/dotnet-isolated-process-guide

## Extension bundle 4 contents

- **Status:** Learn does not list which extension versions each bundle contains; the GitHub releases do, each with its `extensions.json` (last verified 2026-12)
- **What it is:** Bundle 4 crosses Event Hubs 5 to 6, DurableTask 2 to 3, and RabbitMQ 1 to 2. For example, 4.39.1 (2026-09-04) contains CosmosDB 4.16.1, EventHubs 6.5.3, EventGrid 3.5.0, RabbitMQ 2.1.0, Storage 5.3.7, and DurableTask 3.15.0.
- **Applies when:** Updating `extensionBundle` in `host.json`, or explaining a behavior change after a bundle update.
- **Watch for:** A minor bundle update can change host settings, so review it like a major update. Bundle 3 does not always contain Event Hubs 5. 4.41.1 was abandoned; check the latest release before naming a version. When the old resolved bundle version is unknown, list the possible extension changes instead of assigning one extension version to a whole bundle major.
- **Source:** https://github.com/Azure/azure-functions-extension-bundles/releases

## Event Hubs extension 6

- **Status:** Learn shows the current `host.json` settings but not what changed (last verified 2026-12)
- **What it is:** The default `maxEventBatchSize` changes from 10 to 100 in 6.0.0. Settings move from `extensions.eventHubs.eventProcessorOptions.maxBatchSize` and nested `prefetchCount` to `extensions.eventHubs.maxEventBatchSize` and `extensions.eventHubs.prefetchCount`.
- **Applies when:** Migrating to extension 6 or bundle 4.
- **Watch for:** If the old app did not set the batch size, decide whether to set 10 explicitly. Remove the nested `eventProcessorOptions` object. Keep `batchCheckpointFrequency` at the `eventHubs` level. Values such as 256 and 512 in Learn samples are examples, not defaults.
- **Source:** https://learn.microsoft.com/azure/azure-functions/functions-bindings-event-hubs#hostjson-settings

## RabbitMQ extension 2

- **Status:** GA since 2022-07-05, but Learn still lists the removed properties as current. Trust the release and the tagged source over Learn (last verified 2026-12)
- **What it is:** Extension 2.0.0 removed `hostName`, `port`, `userNameSetting`, and `passwordSetting`. Use `connectionStringSetting`, which names an app setting that holds the full `amqp://` or `amqps://` URI.
- **Applies when:** Writing or migrating RabbitMQ bindings, including any move to bundle 4.
- **Watch for:** RabbitMQ bindings run on Elastic Premium and Dedicated, not on Flex Consumption or Consumption. Keep TLS certificate validation on.
- **Source:** https://github.com/Azure/azure-functions-rabbitmq-extension/releases/tag/v2.0.0

## Flex Consumption worker-only container

- **Status:** Preview. Learn only mentions "Linux (worker-only preview)" in the plan table (last verified 2026-12)
- **What it is:** A Flex Consumption app that runs a worker container image. `functionAppConfig.deployment.storage.type` is `Registry`, and `functionAppConfig.runtime` is omitted.
- **Applies when:** Deploying a container image to Flex Consumption.
- **Watch for:** Go Durable is not supported in this mode.
- **Source:** https://learn.microsoft.com/azure/azure-functions/functions-scale

## OpenAI extension retirement

- **Status:** Retires on 2027-04-20. Preview extension bundle 4.60.0 and later no longer include it (last verified 2026-12)
- **What it is:** The Azure OpenAI bindings, such as `textCompletion`, `assistant*`, `embeddings`, and `semanticSearch`, are being removed.
- **Applies when:** The user asks for an OpenAI, assistant, embeddings, or RAG binding, or an existing app uses one.
- **Do instead:** Call the OpenAI, Microsoft Foundry, or Azure AI Search SDK directly from the function, with a managed identity. Do not write new code on the extension even when the user names it. Pinning the bundle to `[4.*, 4.60.0)` or referencing the .NET NuGet packages keeps old apps building, but neither extends support.
- **Source:** https://learn.microsoft.com/azure/azure-functions/functions-bindings-openai

## MCP extension: tools, resources, prompts, and MCP Apps

- **Status:** Tool trigger GA since 2025-11. Resource triggers GA since 2026-04. MCP Apps GA since 2026-06 (last verified 2026-12)
- **What it is:** The Functions MCP extension hosts a remote MCP server. It has tool, resource, and prompt triggers. MCP Apps combine a tool trigger with a resource trigger so a tool returns an interactive UI. A separate option hosts an existing MCP SDK server as a self-hosted remote server on Flex Consumption (preview).
- **Applies when:** Building an MCP server, exposing functions to agents, or returning UI from a tool.
- **Watch for:**
  - Fetch the trigger page for your language before writing code. The attribute and decorator names are newer than most training data.
  - Minimums: Core Tools 4.0.7030; C# isolated with Worker 2.51.0 and `Azure.Functions.Sdk` 1.0.0; Node.js `@azure/functions` 4.9.0; Python `azure-functions` 1.24.0; Java library 3.2.2. PowerShell is not supported.
  - The SSE transport uses host storage queues. With identity-based storage, grant Storage Queue Data Contributor and Storage Queue Data Message Processor.
- **Source:** https://learn.microsoft.com/azure/azure-functions/functions-bindings-mcp, https://learn.microsoft.com/azure/azure-functions/functions-bindings-mcp-resource-trigger, https://learn.microsoft.com/azure/azure-functions/self-hosted-mcp-servers

## Durable agents with Microsoft Agent Framework

- **Status:** GA for C# and Python since 2026-11-17 (last verified 2026-12)
- **What it is:** The Durable Task extension for Microsoft Agent Framework checkpoints agent sessions and tool calls in the Durable Task Scheduler. Functions is one hosting option. Durable Task also integrates with Pydantic AI, and with LangGraph and the Vercel AI SDK in preview.
- **Applies when:** An agent must survive restarts, run for hours, or wait for a human.
- **Watch for:** Durable Task is not an agent framework. Keep the agent framework and add the integration package. Fetch the framework guide before writing code.
- **Source:** https://learn.microsoft.com/azure/durable-task/sdks/durable-agents-microsoft-agent-framework, https://learn.microsoft.com/azure/durable-task/sdks/durable-task-for-ai-agents

## Durable Task Scheduler

- **Status:** Dedicated SKU GA since 2025-11. Consumption SKU GA since 2026-05. Several features added 2026-11 (last verified 2026-12)
- **What it is:** A managed backend for Durable Functions and the Durable Task SDKs. It replaces Azure Storage, MSSQL, and Netherite as the recommended backend.
- **Applies when:** Choosing a Durable backend, or securing or scaling one.
- **Watch for:**
  - Consumption SKU is pay per use and caps at about 500 actions per second. Dedicated SKU is capacity based.
  - GA: private endpoints on both SKUs, and customer-managed keys on Dedicated. Preview: cross-region disaster recovery on Dedicated, and task queues with per-queue throughput set by the `DTS_TaskQueue` tag.
  - Orchestration versioning (preview) controls which worker version runs an orchestration. Use it instead of hand-rolled version checks when deploying breaking orchestrator changes.
- **Source:** https://learn.microsoft.com/azure/durable-task/scheduler/durable-task-scheduler, https://learn.microsoft.com/azure/durable-task/scheduler/durable-task-scheduler-task-queues, https://learn.microsoft.com/azure/azure-functions/durable/durable-functions-orchestration-versioning

## Flex Consumption rolling updates

- **Status:** GA since 2026-06 (last verified 2026-12)
- **What it is:** `functionAppConfig.siteUpdateStrategy.type` set to `RollingUpdate` drains and replaces instances in batches. The default, `Recreate`, restarts every instance and kills in-progress executions.
- **Applies when:** The user needs zero-downtime deployment on Flex Consumption, or long executions must finish across a deploy.
- **Watch for:** Old and new code run side by side during the update, so changes must be backward compatible. There is no progress signal. A single-instance app still sees a brief gap.
- **Source:** https://learn.microsoft.com/azure/azure-functions/flex-consumption-site-updates

## Node.js Service Bus SDK type bindings

- **Status:** Preview since 2025-12 (last verified 2026-12)
- **What it is:** With `sdkBinding: true` and the `@azure/functions-extensions-servicebus` package, a Service Bus trigger receives a `ServiceBusMessageContext`. It exposes the messages and `actions` such as `complete` and `abandon`.
- **Applies when:** A Node.js function must settle messages itself.
- **Watch for:** Set `autoCompleteMessages: false` when settling by hand. `message.body` is a `Buffer`; parse it yourself.
- **Source:** https://github.com/Azure/azure-functions-nodejs-extensions/tree/main/azure-functions-nodejs-extensions-servicebus

## Azure Functions Hosted Skills

- **Status:** Preview (last verified 2026-12)
- **What it is:** A Python Functions app defines an AI step as an `.agent.md` file. When a trigger fires (HTTP, timer, queue, Service Bus, Event Grid, blob, or a connector), the runtime calls a model, runs the tools it requests (MCP servers, connectors, Python tools, or sandboxed code), and returns the result. It runs on Flex Consumption, Premium, or Dedicated plans.
- **Applies when:** An event needs AI reasoning, often with tools, before an action, such as triage, enrichment, validation, or data repair.
- **Do instead:** Consider Hosted Skills before hand-writing model-calling code in a Python function, when its triggers and tools fit. To build one, use the `azure-functions-hosted-skills` skill, not this one.
- **Watch for:** It is in preview and Python only. HTTP functions in the same app must stream. Check the per-event cost and latency of model calls on high-volume paths.
- **Source:** https://learn.microsoft.com/azure/azure-functions/functions-hosted-skills
## Recent enhancements

The model knows these features. Each line names what changed; fetch the link before ruling an option out.

- 2026-11 Flex Consumption runs custom Linux container images for OS-level dependencies (preview). https://learn.microsoft.com/azure/azure-functions/functions-scale
- 2026-11 Network Troubleshooter v2 diagnoses Storage, Service Bus, Azure Files, and managed identity connectivity (preview, portal). https://azure.microsoft.com/updates?id=578980
- 2026-09 Flex Consumption supports site-scoped TLS/SSL certificates, custom domains, mutual TLS, and end-to-end TLS (GA). https://learn.microsoft.com/azure/azure-functions/flex-consumption-how-to
- 2026-06 Built-in Grafana dashboards for Functions in the portal (GA). https://azure.microsoft.com/updates?id=562492
- 2026-02 Flex Consumption quota and deployment troubleshooting diagnostics (GA). https://azure.microsoft.com/updates?id=556008
- 2025-10 Flex Consumption supports availability zones, and Key Vault and App Configuration references behind network restrictions (GA). https://learn.microsoft.com/azure/azure-functions/flex-consumption-plan
- 2025-08 Flex Consumption has a 512 MB instance size and diagnostic settings (GA). https://learn.microsoft.com/azure/azure-functions/flex-consumption-plan
- 2025-08 Roslyn analyzer for Durable Functions orchestrator constraints in .NET isolated, on by default from DurableTask worker extension 1.6.0 (preview). https://azure.microsoft.com/updates?id=500473
- 2025-07 Kafka trigger runs on the Consumption plan (preview). https://learn.microsoft.com/azure/azure-functions/functions-bindings-kafka
- 2025-07 The Durable Functions PowerShell SDK is the standalone `AzureFunctions.PowerShell.Durable.SDK` module (GA). https://learn.microsoft.com/azure/azure-functions/durable/durable-functions-powershell-v2-sdk-migration-guide
- 2025-06 OpenTelemetry support (preview). https://learn.microsoft.com/azure/azure-functions/opentelemetry-howto
