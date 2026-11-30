# IaC and Azure Resource Doctor Checks

Use this file only when IaC files are present or Azure resource access is available.

## IaC checks

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `AS-004` | Azure Files content settings | Required Windows Consumption/Premium content settings omitted and no no-Azure-Files pattern | Not inferable from source |
| `ST-008` | Flex Consumption deployment storage | Missing `functionAppConfig.deployment.storage`; unsupported `WEBSITE_RUN_FROM_PACKAGE` or Azure Files content settings | Incomplete identity/network posture |
| `SC-003` | CORS wildcard | Wildcard origin with credentials support | Wildcard origin without credentials |
| `SC-004` | HTTPS enforcement | `httpsOnly=false` for public app | Not declared |
| `SC-006` | FTP/FTPS | Plain FTP allowed | FTP enabled but FTPS-only |
| `SC-008` | TLS version | `minTlsVersion` < `1.2` | Not declared |
| `SC-010` | Admin endpoint isolation | - | Public app without `functionsRuntimeAdminIsolationEnabled` on a plan that supports it. Skip Linux Consumption. `/admin` requires the master key by default. |
| `PF-005` | Scale limit | Invalid scale limit | Very low production scale limit |

## Azure resource checks

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `ST-002` | Storage with ADLS/HNS | HNS enabled on the polling Blob trigger's source account | Event Hubs uses ADLS-backed host storage, which Learn advises against |
| `ST-003` | Shared storage account | Confirmed collision-prone shared host storage for Durable/Event Hubs/high-volume apps | Same literal setting reused |
| `ST-004` | Host ID collision (not Flex) | Same effective ID and storage account | Compare apps and slots, including overrides. The generated ID uses the first 32 app-name characters. |
| `ST-005` | Storage lifecycle policy | Policy targets `azure-webjobs*` / `scm` containers | Policy exists but exclusions unknown |
| `ST-006` | Storage region | - | Different regions can increase latency. Same-region is recommended and required by portal creation, not every deployment path. |
| `ST-007` | Azure Files mount use | Mount on unsupported plan/OS | Writable mount without cleanup/quota/read-only rationale |

## Tooling

- Runtime stack metadata: `lifecycle`. Deployed app rules: `check app --app <app>`.
- Other ARM reads: the tool's read commands or `rest` (it uses the current `az`/`azd` sign-in).
- Azure resource checks require a sign-in; `env check` reports it.
- IaC-only checks may not require Azure login.
