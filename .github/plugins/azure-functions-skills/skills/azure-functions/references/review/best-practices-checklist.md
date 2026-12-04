# Deployed App Best Practices Checklist

Use this checklist after collecting evidence with the tool: `check app`, `app inspect`, `settings list`, `functions list`, `health`, `metrics`, `logs query`, and `changes`. Apply only sections relevant to the requested scope and collected evidence. Items already reported by `check app` need no second finding.

## Runtime and programming model

- Functions host is v4.
- Language runtime is supported and current enough for the selected stack.
- .NET in-process support ended on 2026-11-10. Report it as unsupported and recommend isolated worker.
- JavaScript/TypeScript apps use the v4 programming model when practical.
- Python apps use the v2 programming model when practical.
- Python Function Apps run on Linux.
- Apps using the Go worker pin a published compatible release rather than tracking `main`. Record acceptance for preview hosting and extensions separately.
- Go apps join invocation-critical goroutines and return their failures. Recover panics in user-started goroutines to avoid terminating the worker.
- Apps using the Go worker run on Linux Flex Consumption (GA) or on Linux Elastic Premium or Dedicated with confirmed preview availability and acceptance.
- Durable Functions workloads consider Durable Task Scheduler when appropriate.
- Verify Go Durable availability on the target. See the [Go worker reference](../go-worker.md) for requirements. Do not introduce Durable implicitly during a migration.

## Host and app configuration

- Flex Consumption: the platform manages the host version. Code packages select the language and version in `functionAppConfig.runtime`. The worker-only container preview uses `deployment.storage.type=Registry` and omits `runtime`. Do not set `FUNCTIONS_EXTENSION_VERSION` or `FUNCTIONS_WORKER_RUNTIME` manually. A platform-managed value in readback is not proof of a rejected write.
- Other plans: `FUNCTIONS_EXTENSION_VERSION` is configured for Functions v4.
- Other plans: `FUNCTIONS_WORKER_RUNTIME` matches the deployed model. The Go worker uses `native`, not `go` or `golang`. A Go custom handler keeps `custom` until an approved migration.
- Non-.NET apps use extension bundle `[4.*, 5.0.0)` unless there is a justified exception. Go is a non-.NET runtime, so this applies to Go as well.
- Required app settings are present; unresolved `%SETTING_NAME%` placeholders are treated as configuration issues.
- `local.settings.json` is used only for local development and is not committed with secrets.
- `WEBSITE_RUN_FROM_PACKAGE` / package deployment settings are consistent with the deployment method.

## Security and networking

- HTTPS-only is enabled.
- TLS version is current for production use.
- FTPS is disabled or restricted when not needed.
- Anonymous HTTP triggers are intentional and documented.
- Public network access, VNet integration, and private endpoints match the app's sensitivity and architecture.
- App settings, connection strings, SAS tokens, and keys are not exposed in output.

## Identity and RBAC

- Managed identity is enabled when the app accesses Azure resources.
- Identity-based connections are preferred over raw connection strings where supported.
- Identity-based host storage can use `AzureWebJobsStorage__accountName` with standard Azure DNS. Use service URIs for sovereign clouds or custom DNS, and check credential settings for the selected identity.
- Storage, Event Hubs, Service Bus, Key Vault, App Configuration, and Durable Task Scheduler role assignments follow least privilege.
- RBAC changes are proposed separately and require approval before execution.

## Storage and triggers/bindings

- Blob triggers prefer Event Grid source where appropriate.
- Blob triggers on Flex Consumption have required queue endpoint, Event Grid subscription, and always-ready considerations.
- Queue triggers have poison-message handling and visibility-timeout settings appropriate for workload behavior.
- Service Bus triggers account for lock renewal, sessions, settlement, retry, and concurrency.
- Event Hubs triggers account for consumer group, checkpointing, partition ownership, batch size, and throughput.
- Cosmos DB triggers account for lease container, change feed behavior, and throughput.
- Timer triggers have schedule, timezone, and missed-execution behavior documented.

## Observability and operations

- Application Insights is enabled for production apps.
- Request, dependency, exception, and trace telemetry are available or gaps are documented.
- Sampling is intentional and cost-aware.
- Alerts exist for failed executions, exceptions, dependency failures, throttling, and availability where appropriate.
- Recent Activity Log changes are reviewed when configuration drift is suspected.
- Tags and ownership metadata are present where required by the environment.

## Scale, performance, and cost

- Hosting plan matches workload needs; Flex Consumption is preferred for new serverless deployments when suitable.
- Premium or Dedicated plans are justified by networking, cold start, duration, or workload requirements.
- Always-ready instances are justified by latency or trigger bootstrap requirements.
- Max instance, memory, and concurrency settings are intentional.
- One Function App per independently scaling workload is considered for horizontal scaling.
- App Insights ingestion, always-ready units, storage transactions, and overprovisioned plans are called out as cost drivers.

## Severity guide

| Severity | Guidance |
| --- | --- |
| Critical | App cannot start, functions cannot index, secrets are exposed, production telemetry is absent, or public anonymous access is unintended. |
| High | Unsupported runtime, insecure auth/networking, broken identity/storage configuration, or trigger setup likely to lose or block events. |
| Medium | Missing alerts, weak cost/scale posture, suboptimal host settings, incomplete RBAC modernization, or missing operational metadata. |
| Low | Documentation gaps, optional modernization, naming/tagging improvements, or future optimization opportunities. |
