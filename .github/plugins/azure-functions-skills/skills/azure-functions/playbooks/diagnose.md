# Playbook: diagnose (R0 first)

Use for: errors, failures, functions missing, host not running, slow or cold starts, timeouts,
scaling questions, "it worked yesterday".

## Docs first

Once you have an error code, message, or symptom, run `docs search <error or symptom>` and use
the Learn troubleshooting section it returns. Do not guess causes from memory.

## Steps

1. Resolve the target: `app inspect --app <app>`. Read its `findings` first.
   After approval, fix every setting marked `stale-key` in `data.storageKeys`, not just the first.
   When storage uses an account key (`stale-key` or a `StorageKeyAuth` finding), also propose an
   identity-based connection as an R1 follow-up (`AzureWebJobsStorage__accountName` plus role
   assignments, `docs get authoring/managed-identity-r1`). A key rotation cannot break it. Do
   not apply it unasked.
2. `host status --app <app>`: is the host running, and does it report errors? `health --app <app>`
   reports detected resource impact. `Available` does not exclude undetected issues. Check
   Azure Service Health for subscription-relevant incidents. Use `metrics` for changes in 5xx or executions.
3. `logs query --app <app> --preset errors --since 1h` (then `exceptions` or `failures`).
4. `changes --app <app> --since 24h` and `deployments list --app <app>`: what changed before
   the problem started?
5. If reproduction is needed, finish the reads and get separate approval through the operate
   playbook. `logs tail --invoke` runs real code and attempts to enable Windows file logging.
6. Missing functions after deployment: check the deployment, then sync triggers once (operate).
7. Connectivity errors (storage, Key Vault, Service Bus, private endpoints): switch to the
   network playbook and follow `networking/diagnose-connectivity-r0`.
8. Scale or instance questions: `logs query --preset instances` and
   `docs get inspection/observed-scale-how-many-instances-actually-ran`.

## Guardrails

- Do not change anything while diagnosing. Propose the fix, name its tier, and switch to the
  matching playbook after the user agrees.
- Restart at most once. Repeated restarts hide the cause.
- If queries are empty, report the gap. On eligible plans, `logs tail` without `--invoke` can
  read existing logs without changing the app. Use Application Insights Live Metrics when
  configured, or native streams for direct Container Apps.

## Done when

You named the most likely cause with evidence (finding, log line, or change), and proposed the
fix and its risk tier.

## Fallback recipes

`inspection/health`, `inspection/logs-application-insights`, `inspection/live-log-stream`,
`inspection/what-can-and-cannot-be-observed`.
