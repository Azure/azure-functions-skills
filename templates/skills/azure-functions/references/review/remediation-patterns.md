# Best Practices Remediation Patterns

Use these patterns only after presenting findings and receiving explicit user approval for the selected fixes.

## Safe remediation workflow

1. Restate the selected finding and proposed change.
2. Confirm impact, rollback, and whether a restart or deployment may occur.
3. Prefer IaC/source patches when the user's project contains the authoritative configuration.
4. Change the live resource with tool commands (`settings set`, `rest`) only when the user confirms the live resource is the source of truth.
5. Redact secrets in commands and output.
6. Re-run `check app` (and `health` or `metrics` for runtime changes) after changes.

## Remediation types

| Type | Examples | Default behavior |
| --- | --- | --- |
| Report-only | Unsupported runtime, weak observability, missing tags | Explain and recommend next step |
| App setting update | `FUNCTIONS_EXTENSION_VERSION`, extension bundle-related settings, telemetry settings | Show exact setting names and ask before applying; configure playbook (`settings set`) |
| Identity/RBAC | Managed identity enablement, role assignments for Storage/Event Hubs/Service Bus/Key Vault | Show the request or IaC; require approval before execution; configure playbook |
| Network/security | HTTPS-only, TLS, FTPS, public network access, private endpoints | Treat as potentially disruptive; require explicit approval; network playbook |
| Source/IaC patch | `host.json`, Bicep/Terraform, workflow files | Use file edits and run `check project` and `local verify` |
| Deployment/runtime change | plan migration, runtime upgrade, slot swap, restart | Deploy, migrate, or operate playbook as appropriate |

## Validation after fixes

- Static configuration changes: rerun `check app` and `app inspect`.
- Runtime/health changes: rerun `health`, `metrics --since <window>`, and `logs query --preset errors`.
- Trigger/binding changes: `functions list` to confirm indexing, then `functions invoke --app <app> --function <name>` (operate playbook; needs approval) or enqueue a test event when safe.
- Source/IaC changes: run project build/tests and `local verify` before deploying.
- Security/RBAC changes: verify access with least privilege and confirm no secret values are printed.

## Go-specific remediation

Apply the same approval gate as every other change. These are source patches, so prefer a build plus local run before deployment.

| Finding | Remediation |
| --- | --- |
| Panic risk in an invocation-critical goroutine | Make `err` the named return of the `g.Go` closure, `defer sdk.RecoverTo(ctx, &err)`, and return any error from `g.Wait()` to the caller. With a `WaitGroup`, defer `wg.Done` **before** `RecoverTo` so the error is assigned before `Wait` unblocks. |
| Client created per invocation | Move the client to package scope, initialized once with `sync.Once`, and reuse it across invocations. |
| Worker module tracks `main` or a pseudo-version | `go get github.com/azure/azure-functions-golang-worker@<published-tag>` then `go mod tidy`. Note the module path is lower-case. |
| `FUNCTIONS_WORKER_RUNTIME` is `go` or `golang` | Use `native` locally and on deployed plans that use the setting. On Flex, select Go in the code-package runtime configuration instead. |
| Confirmed metadata conflict in a Go worker app | Fix the conflicting metadata and confirm equivalent `app.*` registration. Keep required metadata for custom handlers. |
| Extension trigger never fires | Check the host extension and event delivery. For an SDK-type factory that requires registration, add its blank import, such as `_ "github.com/azure/azure-functions-golang-worker/triggers/blob"` for Go Blob. |
| `go` directive below the worker minimum | Raise the `go` directive in `go.mod` and install a matching toolchain. |

After a Go source change, run `local verify` (or `func start`) and invoke the trigger for real. `func start` performs the `go build` itself, so a separate build step is not needed.

## Escalation rules

- Switch to the diagnose playbook when a best-practice finding is tied to an active failure.
- Switch to the deploy playbook when approved changes require deployment.
- Broad cross-service compliance, cost, quota, or RBAC analysis is outside this skill; say so instead of guessing.
