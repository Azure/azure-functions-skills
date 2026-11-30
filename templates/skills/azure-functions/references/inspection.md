# Inspection Mode (R0, read only)

Read [core/ARM-CORE.md](core/ARM-CORE.md) and [core/COMMON-CLI.md](core/COMMON-CLI.md) first.
Read [core/HOST-CORE.md](core/HOST-CORE.md) only for host status.

**Inspection never writes.** If the user asks for a change during inspection, finish the read,
then switch to Authoring or Operations and follow that reference's approval rules.

All paths below are relative to `https://management.azure.com` unless they start with `https://`.

## 1. Find and summarize the app

1. Resolve the app (ARM-CORE "Resolve the target app").
2. Read the app, plan, and site config:

| Item | Request | Fields to show |
| --- | --- | --- |
| App | `GET {site}?{av}` | `kind`, `location`, `properties.state`, `enabled`, `defaultHostName`, `httpsOnly`, `publicNetworkAccess`, `virtualNetworkSubnetId`, `identity.type`, `functionAppConfig.runtime`, `functionAppConfig.scaleAndConcurrency`, `lastModifiedTimeUtc` |
| Plan | `GET <properties.serverFarmId>?{av}` | `sku`, `properties.status`, `reserved`, `zoneRedundant`, `maximumElasticWorkerCount` |
| Site config | `GET {site}/config/web?{av}` | `linuxFxVersion`, `netFrameworkVersion`, `powerShellVersion`, `alwaysOn`, `minTlsVersion`, `ftpsState`, `http20Enabled`, `cors`, `healthCheckPath`, `ipSecurityRestrictions` (count) |
| Slots | `GET {site}/slots?{av}` | `name`, `properties.state` |

3. Classify the plan (ARM-CORE "Plan detection") and state it in the summary.
4. For network details or connectivity problems, continue with [networking.md](networking.md) §1–§2.

## 2. App settings and connection strings (redacted)

Prefer `settings list`. It shows names, sticky flags, connection string types, and Key Vault
reference status. It omits all values. The raw REST responses below contain values.

- `POST {site}/config/appsettings/list?{av}` → `properties` (name → value).
- `POST {site}/config/connectionstrings/list?{av}` → `properties` (name → `{value, type}`).
- `GET {site}/config/slotConfigNames?{av}` → which names are slot-sticky. Use the parent app, not `{slotSite}`.

For raw REST reads, report names and presence, not setting values.
For Flex code packages, read `functionAppConfig.runtime`, not legacy runtime settings.
Identify host storage via `AzureWebJobsStorage`, `AzureWebJobsStorage__accountName`, or
`AzureWebJobsStorage__blobServiceUri`, `__queueServiceUri`, and `__tableServiceUri`.
Flex deployment storage is separate and can use a different account. Other notable settings:
`APPLICATIONINSIGHTS_CONNECTION_STRING`, `WEBSITE_RUN_FROM_PACKAGE`, `AzureWebJobs.<fn>.Disabled`.

## 3. Functions, triggers, and keys

| Item | Request |
| --- | --- |
| Function list | `GET {site}/functions?{av}` → per item: `name` (after `/`), `properties.config.bindings`, `properties.isDisabled`, `properties.invoke_url_template` |
| One function | `GET {site}/functions/{functionName}?{av}` |
| Function keys | `POST {site}/functions/{functionName}/listkeys?{av}` |
| Host keys | `POST {site}/host/default/listkeys?{av}` → `masterKey`, `functionKeys`, `systemKeys` |

- Trigger type = the binding whose `direction` is `in` and whose `type` ends with `Trigger`.
- Show key **names only** (value `***`) unless the user explicitly asks for one specific key.
- An empty function list on a running app usually means trigger sync failed or the deployment
  did not index. Suggest Operations "Sync triggers" and the deployment checks below.

## 4. Deployments

- SCM history: `GET https://<scm-host>/api/deployments` and `.../api/deployments/latest`
  (see [core/SCM-CORE.md](core/SCM-CORE.md)). Show `id`, `status`, `status_text`, `deployer`,
  `start_time`, `end_time`, `complete`.
- Failed deployment log: `GET https://<scm-host>/api/deployments/{id}/log`.
- Flex Consumption: also show `functionAppConfig.deployment.storage` (container URL and auth type)
  from the app GET. Do not read blobs in that container.

## 5. Health

The tool's `health --app <app>` covers app state and Resource Health (current plus recent events).

| Item | Request |
| --- | --- |
| App state | `GET {site}?{av}` → `state`, `availabilityState`, `usageState` |
| Resource Health | `GET {site}/providers/Microsoft.ResourceHealth/availabilityStatuses/current?api-version=2022-10-01` → `availabilityState`, `summary`, `reasonType`, `occuredTime` |
| Diagnose and solve | `GET {site}/detectors?{av}` lists detectors; `GET {site}/detectors/{detectorName}?{av}&startTime=<ISO>&endTime=<ISO>` runs one |
| Host status | `GET https://<defaultHostName>/admin/host/status` with the master key (HOST-CORE) |

Pick detectors whose metadata matches the symptom, using response `name` as the identifier.
`properties.dataset` contains tables and rendering properties. Summarize insights and severity
when the detector supplies them. Do not dump raw tables.

## 6. Metrics

The tool's `metrics --app <app>` picks the plan defaults below, checks names against the metric
definitions, and summarizes each series. The raw request is:

`GET {site}/providers/Microsoft.Insights/metrics?api-version=2023-10-01&metricnames=<list>&timespan=<ISO start>/<ISO end>&interval=PT1H&aggregation=Total,Average`

| Plan | Useful metric names |
| --- | --- |
| Flex Consumption | `OnDemandFunctionExecutionCount`, `OnDemandFunctionExecutionUnits`, `AlwaysReadyFunctionExecutionCount`, `Http5xx`; instance count per §6a |
| Windows Consumption / Premium / Dedicated | `FunctionExecutionCount`, `FunctionExecutionUnits`, `Http5xx`, `Requests`, `HttpResponseTime` (seconds, Average), `MemoryWorkingSet` |
| Linux Premium / Dedicated | Check metric definitions. `FunctionExecutionCount` and `FunctionExecutionUnits` are not supported. |
| Linux Consumption | Standard `Microsoft.Web/sites` metrics are unavailable. Use application telemetry where configured. |

If the service returns `BadRequest` for a metric name, drop that name and retry once with the rest.
List valid names with `GET {site}/providers/Microsoft.Insights/metricDefinitions?api-version=2023-10-01`.

When a default is not defined for the app (for example `Http5xx` on Flex Consumption), the tool lists it
in `data.unavailable` and, if Application Insights is connected, adds `data.requests`
(`requests`, `failed`, `http5xx`) from the `requests` table for the same window. Application Insights
ingestion latency varies. Query again after a short wait instead of trusting an empty count
right after a test call.

## 6a. Observed scale (how many instances actually ran)

Configured limits (§1) are not actual scale. Use these sources and say which one each number
comes from. Pick a window that covers the load in question.

| Source | Plans | Request and reading |
| --- | --- | --- |
| Instance count metric | Flex Consumption | Look up `InstanceCount` in `metricDefinitions`. The REST catalog lists `Average` and `PT1M`. REST `Count` counts measurements. Do not assume it matches the portal's Count chart. Neither is an instantaneous census. |
| Per-instance metric split | Where metric and dimension are defined | Query `MemoryWorkingSet` with `interval=PT1M`, `aggregation=Average`, and `$filter=Instance eq '*'`. Each series has a fixed `Instance` label. For each interval, count distinct labels with a non-null data point. Report instances that sent the metric, not all running instances. |
| Current instances | Where the ARM read returns instance IDs | `GET {site}/instances?{av}` → `value[].name`. Failed or empty reads leave the count unknown. |
| Instances reporting telemetry | All plans with Application Insights | KQL below. Idle or unsampled instances are not represented. |

```kusto
union AppRequests, AppTraces
| where _ResourceId =~ "<app-insights-id>" and AppRoleName =~ "<actual-app-role>"
| where isnotempty(AppRoleInstance)
| summarize Instances=dcount(AppRoleInstance) by bin(TimeGenerated, 1m)
| order by TimeGenerated asc
```

Report the peak and the time it was reached, the configured maximum (Flex
`maximumInstanceCount`, Premium `maximumElasticWorkerCount` / `functionAppScaleLimit`, Dedicated
`sku.capacity`), and whether the peak hit that limit. If executions rise while instances stay
flat at the limit, say that scale is capped; if instances stay at one with no limit, look at the
trigger's scale signal (for example queue length) instead of guessing.

Scale controller logging uses the preview setting `SCALE_CONTROLLER_LOGGING_ENABLED=AppInsights:Verbose`.
Verify support for the target before proposing the setting change. It adds log volume.
Then query `AppTraces | where _ResourceId =~ "<app-insights-id>" and AppRoleName =~ "<actual-app-role>" and tostring(Properties.Category) == "ScaleControllerLogs"`.

## 7. Logs (Application Insights)

Prefer the tool: `logs query --app <name> [--preset errors|exceptions|failures|requests|traces|instances] [--since 1h]`
or `--kql "<query>"`. It resolves the component and filters by app. Use the steps below only when
the tool returns exit 3 or 4.

1. Use the Application Insights component ID if supplied. Otherwise find the key in
   `APPLICATIONINSIGHTS_CONNECTION_STRING` (preferred for new apps) or legacy
   `APPINSIGHTS_INSTRUMENTATIONKEY`, and query Resource Graph for
   `resources | where type =~ 'microsoft.insights/components' and properties.InstrumentationKey =~ '<key>' | project id`.
   Never print the key. If you cannot resolve the reference, ask for the component ID.
2. Query the component directly (no workspace lookup needed):
   `POST https://api.loganalytics.azure.com/v1<app-insights-id>/query` with a token for resource
   `https://api.loganalytics.azure.com` and body `{"query":"<KQL>","timespan":"P1D"}`.
   Use the classic table names (`requests`, `exceptions`, `traces`, `dependencies`).

A component can be shared by several apps. Filter by the actual `cloud_RoleName`
(`AppRoleName` in workspace tables). Use `itemCount` (`ItemCount` in workspace tables)
for sampled request totals. Filter to function-invocation telemetry before calling a total executions.

```kusto
requests
| where cloud_RoleName =~ '<actual-app-role>'
| summarize count=sum(itemCount), failures=sumif(itemCount, success == false), p95ms=percentilew(duration, itemCount, 95) by operation_Name
| order by failures desc, count desc
| take 30
```

```kusto
exceptions
| where cloud_RoleName =~ '<actual-app-role>'
| summarize count=count(), latest=max(timestamp) by operation_Name, problemId, outerMessage
| order by count desc
| take 20
```

```kusto
traces
| where cloud_RoleName =~ '<actual-app-role>' and severityLevel >= 2
| summarize count=count(), latest=max(timestamp) by severityLevel, message
| order by count desc
| take 20
```

Traces may contain secrets or personal data. Summarize; do not paste full messages unless asked.
For near-real-time monitoring, use Application Insights Live Metrics when configured.

If a preset returns no rows but the app ran, read finding `NoRowsForRoleName`: it lists the
`cloud_RoleName` values that do have telemetry (slots and custom role names differ from the app
name). Rerun with `--kql` and that name. If a query is rejected (`KqlRejected`), quote column
names that are KQL keywords as `['count']`.

## 7a. What can and cannot be observed

Answer "can I see X?" questions with this table before running anything.

| Question | Observable with | Not observable |
| --- | --- | --- |
| Is the host up, which version, which errors | `host status` (`--full` for every field) | Per-instance host state |
| Which functions exist, triggers, disabled | `functions list` | Function code (use the workspace) |
| Executions, failures, durations | `logs query --preset requests\|failures` requires Application Insights. Exported `FunctionAppLogs` can include invocation IDs, timestamps, failures, and host logs. | Complete duration coverage is not guaranteed by resource logs. |
| How many instances ran | §6a (`--preset instances` and metrics) | Instance count without telemetry or metrics |
| How many instances run now | ARM `/instances`, if it returns IDs | Failed or absent reads mean unknown, not zero. |
| Who changed what | `changes` (Activity Log, control plane only) | App setting values before the change; data-plane calls |
| Live output | Kudu stream on eligible plans, Application Insights Live Metrics when configured, or native system and console streams for direct Container Apps | Live Metrics and Container Apps streams are not Kudu streams. |
| Key values | Names via `keys list` | Values (the tool never prints them) |

## 7b. Live log stream

`logs tail --app <name> [--slot <s>] [--seconds 30] [--invoke <function>]` watches the Kudu log
stream for a bounded time and returns the new lines plus the current instance list. To show that a
call reaches the logs, pass `--invoke <function>` only after approving reproduction. It runs real
code, including for HTTP GET. The tool calls it after the stream opens. Do not start a separate
background stream or shell job.

- Windows: without `--invoke`, the tool reads existing file logs without changing the app.
  With `--invoke`, it attempts to enable file logging. Explain that change before seeking approval.
- Linux Premium/Dedicated: the container log is streamed; no marker is written.
- Flex Consumption and Container Apps: bundled Kudu streaming exits 3. Use Application Insights
  Live Metrics or queries when configured. Direct Container Apps also has native streams.
- `NoLogLines`: nothing new happened in the window; trigger the function or widen `--seconds`.
- The stream carries what the Functions host writes (Executing/Executed, host errors, and worker
  logs the host receives). .NET isolated apps that export with OpenTelemetry or the Application
  Insights worker SDK send their own `ILogger` messages straight to Application Insights; read
  those with `logs query --preset traces --since 15m`.
- Lines are redacted and de-duplicated; still summarize rather than paste many lines.

## 8. Activity Log (what changed)

`GET /subscriptions/{sub}/providers/Microsoft.Insights/eventtypes/management/values?api-version=2015-04-01&$filter=eventTimestamp ge '<ISO start>' and resourceUri eq '<site id>'&$select=eventTimestamp,operationName,status,caller,level,correlationId`

URL-encode the `$filter` value. Show the newest 20 events. Treat `caller` as personal data: show
it only when the user asks who made a change.

## Output

Lead with a short summary (plan, state, health, notable risks), then the details the user asked
for. Mark every redacted value. State which reads failed and why.
