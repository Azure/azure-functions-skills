# Gotchas

This list covers Azure Functions behavior that is easy to miss, grouped by capability. It is a pointer list, not an authoritative source: confirm behavior at the linked source before relying on an entry.

Maintenance:
- Add an entry when the model repeatedly gets a behavior wrong and official documentation does not make it obvious.
- Remove an entry once the model handles it correctly without this file.
- Update `Last verified` whenever the entry is checked against its source.

---

## Security and admin endpoints

- **Last verified:** 2026-12
- **Watch for:**
  - `functionsRuntimeAdminIsolationEnabled=true` blocks `/admin` even when the caller sends the master key. Check this setting before you blame keys or network rules.
  - `202 Accepted` from `POST /admin/functions/{name}` means queued, not succeeded. Confirm the run in logs.
  - For `403 Ip Forbidden`, check `publicNetworkAccess`, private DNS, and access rules first. Do not loosen restrictions to work around it.
- **Source:** https://learn.microsoft.com/azure/azure-functions/security-concepts, https://learn.microsoft.com/azure/azure-functions/functions-app-settings

## Monitoring and scale

- **Last verified:** 2026-12
- **Watch for:**
  - Flex Consumption `InstanceCount` is an average over the interval, not an instantaneous count. REST `Count` counts measurements and does not match the portal's Count chart.
  - Flex Consumption has no `Http5xx` or `FunctionExecutionCount`. Use `OnDemandFunctionExecutionCount`, `AlwaysReadyFunctionExecutionCount`, or Application Insights `requests`.
  - Linux Consumption has no standard `Microsoft.Web/sites` metrics. Use Application Insights.
  - Linux Premium and Dedicated do not support `FunctionExecutionCount` or `FunctionExecutionUnits`.
  - To see scale decisions, set `SCALE_CONTROLLER_LOGGING_ENABLED=AppInsights:Verbose` and query traces where `Category == "ScaleControllerLogs"`. It adds log volume.
  - Count instances from telemetry with `dcount(AppRoleInstance)` per minute. Idle instances do not appear.
- **Source:** https://learn.microsoft.com/azure/azure-functions/monitor-functions-reference, https://learn.microsoft.com/azure/azure-functions/configure-monitoring

## Deployment

- **Last verified:** 2026-12
- **Watch for:**
  - To confirm your own deployment, record `id` and `received_time` from `GET /api/deployments/latest` before upload. Afterward, accept only a deployment with a new `id` and a later `received_time`. `complete=true` with `status=4` is success, `status=3` is failure.
  - Flex `/api/publish` does not always return a `Location` header or a deployment ID.
  - Kudu log streaming is not available on Flex Consumption.
  - The host ID is the first 32 characters of the app name. Two non-Flex apps or slots that share a storage account and a 32-character prefix collide.
- **Source:** https://learn.microsoft.com/azure/azure-functions/storage-considerations

## Python

- **Last verified:** 2026-12
- **Watch for:**
  - HTTP streaming switches every HTTP function in the app. Mixed old and streaming HTTP functions do not work, so migrate all of them, including blueprints.
  - On Python 3.12 and earlier, HTTP streaming needs `PYTHON_ENABLE_INIT_INDEXING=1`. Python 3.13 and later do not.
  - The streaming `Response` does not default to `text/plain` like `func.HttpResponse`. Set the media type.
  - Blob SDK type bindings support only synchronous SDK types. The bound value is a `BlobClient`, not a stream. Replace `read()` with `download_blob().readall()`.
  - Python 3.13 and later drop worker extensions and shared memory data transfer. Report either as a blocker before an upgrade.
  - An app that depends on `azurefunctions-agents-runtime` is a Hosted Skills app. Use the Hosted Skills skill.
- **Source:** https://learn.microsoft.com/azure/azure-functions/functions-bindings-http-webhook-trigger#enable-http-streams, https://learn.microsoft.com/azure/azure-functions/functions-reference-python
