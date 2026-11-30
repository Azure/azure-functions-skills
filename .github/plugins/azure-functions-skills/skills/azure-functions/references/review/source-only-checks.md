# Source-only Doctor Checks

Do these checks first in every analysis. They need only the project files. `check project` already runs the scriptable ones; use this list for the rest and to explain its findings.

## Runtime and configuration

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `CF-001` | `host.json` exists | Missing | - |
| `CF-002` | `host.json` JSON parse | Parse error | - |
| `CF-003` | `host.json.version` | Missing or not `"2.0"` | - |
| `RT-002` | Host version | `~2`, `~3`, unsupported | Windows `~4` follows v4; an exact version such as `4.0.12345` pins the host. Linux uses a version-specific `linuxFxVersion` image. Flex cannot pin the host. |
| `RT-003` | Language runtime version | Unsupported/EOL according to `lifecycle` | Nearing EOL or preview. Node.js: no `engines.node` in `package.json`, or a value that you cannot parse |
| `RT-004` | Extension bundle/extension compatibility | Required extension cannot be resolved | Bundle ID or range does not resolve to an active release |
| `AS-001` | Worker runtime | Missing or invalid where the setting is required | Missing only in local settings when language can be inferred; Flex code packages use `functionAppConfig.runtime` in Azure |
| `AS-002` | Host storage | Confirmed missing deployed host storage connection, including on Flex | Local setting absent or `UseDevelopmentStorage=true` in production-oriented config. Flex deployment storage is separate. |
| `AS-003` | Deprecated settings | - | A setting from the deprecated settings list below, or another obsolete platform setting |
| `AS-006` | Observability setting | - | No Application Insights connection setting or equivalent |
| `AS-007` | Identity-based connection shape | Missing required grouped keys | Mixed secret and identity settings |
| `AS-008` | Durable Functions host configuration | - | Apps or slots sharing a backend have the same effective task hub name. Check defaults, `host.json`, and `AzureFunctionsJobHost__…` overrides. App-derived names can already be distinct. |

## Bindings and dependencies

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `DP-002` | Binding type validity | Unknown trigger/binding type | Extension presence unclear |
| `DP-003` | Entry point resolution | Configured entry point file missing | Generated output may be stale |
| `DP-004` | Binding connection setting references | Connection unresolved after checking exact settings, grouped identity prefixes, and defaults such as host storage for an empty Blob connection | Unused connection setting |
| `DP-005` | Dependency size | - | Large dependency tree or dev dependencies likely included |
| `DP-006` | Python dependency consistency | Confirmed missing package | Probable missing package |
| `DP-008` | Retry configuration | Invalid retry config | Retry-capable trigger without explicit retry strategy |
| `PY-008` | Python Blueprint registration | Decorated Blueprint is not registered | Registration is dynamic or unresolved |
| `PY-009` | Python worker dependency | - | Application declares the platform-managed `azure-functions-worker` |
| `PY-010` | Python native dependencies | - | Verify deployment-compatible wheels or remote build |

## Security and packaging

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `SC-001` | Secrets in source | Connection strings, storage keys, SAS tokens, client secrets committed | Suspicious high-entropy string |
| `SC-005` | `local.settings.json` handling | Tracked by git or included in deploy artifact | Missing from `.gitignore` |
| `PF-006` | Test/dev code in deploy artifact | Test files included in deploy output and likely loaded | A development directory exists and `.funcignore` does not exclude it. For Python, examine `tests/`, `.venv/`, `venv/`, `__pycache__/`, and `*.pyc` |
| `PF-008` | Large deployment package | Exceeds practical deployment limit | Large files or generated artifacts included |

## Notes

- `host.json.version` is the schema version, not the Functions runtime version.
- Use `lifecycle` for language version checks. It overlays live ARM language records on the published or bundled snapshot. `--offline` uses the bundle alone.
- Prefer Fail only for startup blockers, unsupported configurations, parse errors, and confirmed secrets.
- Treat native Python dependency detection as compatibility information, not
  evidence of a vulnerable or malicious package.
- `AS-001`: `native` is valid for the Go worker, but does not identify Go by itself. Confirm with source or modules before replacing `go` or `golang` with `native`. A Go custom handler legitimately uses `custom`.
- `DP-003` does not apply to the Go worker. It deploys a binary and indexes from code. Report `function.json` only if the app is confirmed to use the Go worker. Custom handlers need this metadata.
- `DP-002`: the Go worker registers triggers in code and returns HTTP responses via `http.ResponseWriter`. The preview `durabletask.ClientInput()` registers a supported `durableClient` input. Check its compatibility and preview requirements. For other unsupported inputs and non-HTTP outputs, use the Azure SDK for Go. Do not apply these limits to unmigrated custom handlers.
- The extension bundle range is commonly written with a wildcard, `[4.*, 5.0.0)`. That is the documented form and must not be reported as outdated.
- For `RT-004`, check that `Microsoft.Azure.Functions.ExtensionBundle` resolves to an active 4.x release. `[4.*, 5.0.0)` and `[4.0.0, 5.0.0)` are equivalent.

## Reference values

Use these values when you cannot get current data. Runtime support checked on 2026-11-30.

### Fallback runtime versions for `RT-003`

Use this table only when `lifecycle` fails. In the finding, tell the user that the result comes from a fallback list and can be out of date.

| Runtime | Supported versions |
|---------|--------------------|
| Functions host (`FUNCTIONS_EXTENSION_VERSION`) | `~4` |
| Node.js | 22 and 24 GA; 26 Linux-only preview. Legacy Linux Consumption stops at 22. |
| Python | 3.11–3.14 GA; 3.15 preview. Legacy Linux Consumption stops at 3.12. |
| .NET | 10 and 11; .NET Framework 4.8.1 separately. A selectable stack is not necessarily supported. |
| Go | Core worker: Go 1.24+. Selected extensions can require 1.25+. Linux Flex is GA. Confirm preview availability for Elastic Premium or Dedicated. |

### Deprecated settings for `AS-003`

`WEBSITE_NODE_DEFAULT_VERSION` remains valid on Windows. Outside Flex, Linux selects Node.js
through `linuxFxVersion`. Flex code packages use `functionAppConfig.runtime.version`.

| Setting | Recommendation |
|---------|----------------|
| `AzureWebJobsDashboard` | Deprecated since Functions v2. Remove this setting |
