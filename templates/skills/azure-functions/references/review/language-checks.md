# Language-specific Doctor Checks

Load only the section for the detected project language.

## C# / .NET

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `CS-001` | Blocking Task usage | - | `.Result` / `.Wait()` |
| `CS-002` | Execution model compatibility | In-process (support ended 2026-11-10) or another unsupported TFM/model combination | Recommend a supported isolated target |
| `CS-003` | Cancellation support | - | No `CancellationToken` where applicable |
| `CS-004` | Client reuse | - | `new HttpClient()` or Azure SDK client per invocation |
| `CS-005` | Worker SDK / extension versions | Minimum required version not met | Old but not blocked |

## Node.js / TypeScript

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `JS-001` | Programming model | Unsupported package/model combination | v3 model used for new project |
| `JS-002` | Floating promises | - | Promise not awaited/returned in handler |
| `JS-003` | Deploy artifact dependencies | - | Dev dependencies likely included |
| `JS-004` | TypeScript output | v4 `package.json.main` (including globs) or v3 `function.json.scriptFile` resolves to missing output | Evidence of stale build output |
| `JS-005` | ESM/CJS mismatch | Entry point cannot load | Evidence of loader incompatibility; `.mjs` and `.cjs` can coexist |
| `JS-006` | Client reuse | - | SDK client instantiated in handler |

## Python

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `PY-001` | Programming model | Unsupported model/runtime combination | v1 model used for new project. Both `function.json` functions and v2 `FunctionApp` or `Blueprint` registrations are in the project (mixed models). Python signals exist but no model is found |
| `PY-002` | Blocking operations | - | `requests`, `time.sleep`, sync I/O in async path |
| `PY-003` | Python dependency manifest | `requirements.txt` missing for remote build | Dependencies may be incomplete. Local and container builds can resolve dependencies from another manifest. |
| `PY-004` | Client reuse | - | Azure SDK client created per invocation |
| `PY-005` | Worker indexing flag | Known old runtime + v2 model requires flag and flag missing | Runtime unknown and old-host compatibility risk |
| `PY-006` | Worker extensions | Worker extensions used on Python 3.13 or later, or required enabling setting missing on a version that supports them | Custom extension pattern unclear |
| `PY-007` | `azure-functions` package | Package unavailable or version does not support the APIs used | Verify the minimum against the APIs used |
| `PY-008` | Blueprint registration | Decorated Blueprint is deterministically unregistered | Registration is dynamic and cannot be resolved statically |
| `PY-009` | Platform-managed worker dependency | - | `azure-functions-worker` is declared by the application |
| `PY-010` | Native dependency compatibility | - | Compiled packages may lack wheels for the deployment OS/architecture |

Do not fail all Python v2 projects just because `AzureWebJobsFeatureFlags=EnableWorkerIndexing` is absent. Newer host versions enable worker indexing by default.

`PY-008` through `PY-010` are also listed in `source-only-checks.md`. Report each one
only one time. For `PY-008`, first resolve imported Blueprints statically, and
inspect dynamic registration only when static resolution fails. Native
packages such as `numpy`, `cryptography`, and `orjson` are common legitimate
dependencies; never describe them as malicious solely because they contain
compiled code. The relevant risk is wheel and build compatibility with the
Function App operating system and architecture.

For `PY-010`, examine the dependency manifest for these packages at minimum:
`cryptography`, `grpcio`, `lxml`, `numpy`, `opencv-python`, `orjson`,
`pandas`, `pillow`, `psycopg2`, `pyodbc`, `scipy`, and `ujson`. Report other
packages with compiled code too. For each one, tell the user to use remote
build or to make sure that wheels exist for the deployment OS and architecture.

## Java

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `JV-001` | Maven/Gradle plugin compatibility | Version below a documented minimum for the feature, or demonstrated incompatibility | Support floor unknown |
| `JV-002` | Java version compatibility | Unsupported Java version | Nearing EOL / mismatch |
| `JV-003` | Client reuse | - | SDK client created per invocation |
| `JV-004` | App name / deployment metadata | Impossible or conflicting deployment target | Target unclear |

## PowerShell

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `PS-001` | Managed dependencies | Invalid configuration, enabled without `requirements.psd1`, or enabled on Flex | On Flex, bundle modules instead |
| `PS-002` | `profile.ps1` startup cost | - | Slow or blocking work at startup |
| `PS-003` | Module installation in invocation | - | `Install-Module` in function path |

## Go

Apply worker checks only after confirming the model from source, modules, and
configuration. `native` alone does not identify Go. If neither model is established,
record the missing evidence and leave the model unknown. Do not report a Go custom
handler's `custom` runtime or required `function.json` as worker defects.

| ID | Check | Fail | Warning |
|----|-------|------|---------|
| `GO-001` | Goroutine panic safety | - | Invocation-critical work not joined, failures not returned, or user-started goroutines lack panic recovery |
| `GO-002` | Worker module pinning | - | Worker module tracks `main` or an untagged pseudo-version |
| `GO-003` | Client reuse | - | Azure SDK or `http.Client` constructed per invocation instead of at package scope |
| `GO-004` | Worker runtime value | Local `FUNCTIONS_WORKER_RUNTIME` is not `native` in a confirmed Go worker app | Setting absent in a confirmed Go worker app |
| `GO-005` | Indexing model conflict | Confirmed metadata conflict blocks indexing | Validate registration names, routes, and schedules separately |
| `GO-006` | Extension activation | Required SDK-type factory registration missing | Host extension availability or event delivery not verified |
| `GO-007` | Context propagation | - | `context.Context` ignored, or long work not cancellable |
| `GO-008` | Startup cost | - | Blocking work in `init()` or before `worker.Start` |
| `GO-009` | Toolchain version | Go below the selected worker or extension module's minimum (core: 1.24) | Required version cannot be established |
| `GO-010` | Unsupported feature | Unsupported additional input, non-HTTP output binding, or Durable entity in a Go worker app | Trigger or extension support, or preview acceptance, is unverified |

Notes:

- `GO-001`: An unrecovered panic terminates the worker and its in-flight invocations. Join invocation-critical work and return failures. Use `sdk.Recover` for best-effort work. The worker already recovers panics on the handler goroutine.
- `GO-004`: worker apps use `native` locally, not `go` or `golang`. Match the target plan in Azure. Flex uses `functionAppConfig.runtime`.
- `GO-005`: Successful worker indexing uses worker metadata. A stray file does not establish a conflict. Keep custom-handler metadata unless the user approves migration.
- `GO-006`: Add blank imports for SDK-type factories that require them, such as `_ "github.com/azure/azure-functions-golang-worker/triggers/blob"`. Generic host triggers need a compatible host extension. Check event delivery separately.
- `GO-010`: HTTP responses via `http.ResponseWriter` and the `durableClient` input from `durabletask.ClientInput()` are supported. Go Durable availability depends on the target. See the [Go worker reference](../go-worker.md) for requirements. Use the Azure SDK for Go for unsupported input or output bindings.
- Entry-point checks that assume an interpreted script file do not apply. Go deploys a compiled binary, so there is no `scriptFile` or `entryPoint` to resolve.
- Linux Flex Consumption is GA. Confirm Linux Elastic Premium or Dedicated preview availability for the target. Windows and Linux Consumption do not support the Go worker.
