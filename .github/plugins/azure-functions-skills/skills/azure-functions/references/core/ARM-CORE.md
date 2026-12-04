# ARM Core

REST rules for Azure Resource Manager calls made by `azure-functions`.
CLI translation (bash and PowerShell) is in [COMMON-CLI.md](COMMON-CLI.md).

## Endpoint and api-version

- Base URL: `https://management.azure.com`
- `Microsoft.Web` (sites, slots, plans, functions, keys, config, detectors): **`api-version=2024-11-01`**.
  This is the skill's compatibility pin, not the latest GA spec. Use a newer version only
  for operations verified against that version. The 2026-09-01 spec covers the sampled App Service operations.
- Other providers used by this skill:

| Provider | api-version |
| --- | --- |
| `Microsoft.ResourceGraph/resources` | `2022-10-01` |
| `Microsoft.ResourceHealth/availabilityStatuses/current` | `2022-10-01` |
| `Microsoft.Insights/metrics` | `2023-10-01` |
| `Microsoft.Insights/eventtypes/management/values` (Activity Log) | `2015-04-01` |
| `Microsoft.Resources/deployments` | `2024-03-01` |

Abbreviations used in every reference:

- `{site}` = `/subscriptions/{sub}/resourceGroups/{rg}/providers/Microsoft.Web/sites/{app}`
- `{slotSite}` = `{site}/slots/{slot}`. Use explicit slot operations where supported.
  `GET {site}/config/slotConfigNames` stays at the parent app.
- `{av}` = `api-version=2024-11-01`

## Authentication

- Use the signed-in Azure CLI identity. `az rest` attaches the ARM token automatically.
- For `curl`, get a token with `az account get-access-token --resource https://management.azure.com`.
- Never print tokens. Never write them to files in the repository.
- On 401, ask the user to run `az login` (or `az login --tenant <tenant>`). Do not retry silently.
- On 403, report the missing permission (for example `Microsoft.Web/sites/config/list/action`)
  and the user's need for a role such as Website Contributor. Do not try another identity.

## Resolve the target app (always first)

1. If the user gave a full resource ID, use it after one GET to confirm it exists and is a
   Function App (`kind` contains `functionapp`).
2. Otherwise, query Azure Resource Graph across all accessible subscriptions:

```http
POST https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01
Content-Type: application/json

{
  "query": "Resources | where type =~ 'microsoft.web/sites' and kind contains 'functionapp' and name =~ '<app-name>' | project id, name, resourceGroup, subscriptionId, location, kind, sku=properties.sku, state=properties.state"
}
```

3. Exactly one result: use it. Zero results: report it and ask for the subscription or exact name.
   More than one result: show the candidates and ask the user to choose. Never pick one.
4. To list apps without a name, drop the `name =~` filter and add `| order by name asc | take 50`.
5. Escape single quotes in names by doubling them. Reject names containing characters outside
   `[A-Za-z0-9-]` before inserting them into a query.

Record the resolved `subscriptionId`, `resourceGroup`, `name`, and `id`; reuse them for every call.
This query covers `Microsoft.Web` sites, including the legacy Container Apps integration.
It does not discover Functions hosted directly on `Microsoft.App/containerApps`.

## Plan detection

Read `{site}` and its `properties.serverFarmId` plan. Classify:

| Signal | Plan |
| --- | --- |
| `properties.functionAppConfig` present, or plan `sku.name` = `FC1` | Flex Consumption |
| plan `sku.tier` = `Dynamic` (`Y1`) | Consumption (legacy) |
| plan `sku.tier` = `ElasticPremium` (`EP1`-`EP3`) | Premium |
| `properties.managedEnvironmentId` present on a `Microsoft.Web` site | Legacy Azure Container Apps integration |
| anything else | Dedicated (App Service) |

`kind` containing `linux` means Linux. Several operations differ by plan; references say where.

## Long-running operations

- `201` and `202` can start asynchronous operations. Check the operation contract, response
  headers, and `properties.provisioningState` before treating a response as final.
- Poll `Azure-AsyncOperation` first, or `Location` if absent. Honor `Retry-After`.
  The async response reports terminal states such as `Succeeded`, `Failed`, and `Canceled`.
  A `Location` endpoint can signal completion by HTTP status without a JSON `status`.
- If non-terminal `provisioningState` is the only signal, poll the resource. The bundled
  tool follows this order. Never report completion while Azure reports a pending state.
  For manual polling, stop after 15 minutes and report the last observed state.
  `az rest` does not poll for you.
- Read the resource back after successful completion.

## Retries and errors

- Reads (`GET`, and `POST .../list*` or query calls): retry `429`, `500`, `502`, `503`, `504`,
  at most 3 times, honoring `Retry-After`.
- Writes: retry automatically only on `429` (the request was not processed). After a `5xx` or a
  timeout the write may have succeeded. Re-read the state first; if the change is not there, get
  approval again before repeating it. Never auto-repeat non-idempotent actions (swap, restart,
  stop, key regeneration, function run, deploy).
- Never retry a write that returned `4xx` other than `429`. Report `error.code` and `error.message`.
- `409 Conflict` on a site often means another operation is in progress. Wait and re-read state,
  then ask before retrying the write.
- `404` on `{site}`: re-run resolution; the app may be in another subscription or deleted.

## Write discipline

- `PUT .../config/appsettings` and `PUT .../config/connectionstrings` **replace the whole
  collection**. Always: list (POST `.../list`) → merge the change → PUT the full collection.
- Prefer `PATCH {site}` and `PATCH {site}/config/web` with only the changed properties.
- For JSON bodies, write the body to a temporary file outside the repository and pass it with
  `--body @<file>`. Delete the file after the call; it may contain secrets.
- After every write, GET the resource again and show the verified value (redacted when secret).
