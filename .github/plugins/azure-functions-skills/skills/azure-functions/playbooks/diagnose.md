# Playbook: diagnose (R0 first)

Use for: errors, failures, functions missing, host not running, slow or cold starts, timeouts,
scaling questions, "it worked yesterday".

## Docs first

Once you have an error code, message, or symptom, run `docs search <error or symptom>` and use
the Learn troubleshooting section it returns. Do not guess causes from memory.

## Steps

1. Resolve the target: `app inspect --app <app>`. Read its `findings` first.
2. `host status --app <app>`: is the host running, and does it report errors? `health --app <app>`
   rules out a platform incident; `metrics --app <app> --since <window>` shows when 5xx or
   executions changed.
3. `logs query --app <app> --preset errors --since 1h` (then `exceptions` or `failures`).
4. `changes --app <app> --since 24h` and `deployments list --app <app>`: what changed before
   the problem started?
5. Reproduce if useful: `logs tail --app <app> --seconds 30 --invoke <function>`.
6. Missing functions after deployment: check the deployment, then sync triggers once (operate).
7. Connectivity errors (storage, Key Vault, Service Bus, private endpoints): switch to the
   network playbook and follow `networking/diagnose-connectivity-r0`.
8. Scale or instance questions: `logs query --preset instances` and
   `docs get inspection/observed-scale-how-many-instances-actually-ran`.

## Guardrails

- Do not change anything while diagnosing. Propose the fix, name its tier, and switch to the
  matching playbook after the user agrees.
- Restart at most once. Repeated restarts hide the cause.
- Application Insights can lag a few minutes. If logs are empty, say so and use `logs tail`.

## Done when

You named the most likely cause with evidence (finding, log line, or change), and proposed the
fix and its risk tier.

## Fallback recipes

`inspection/health`, `inspection/logs-application-insights`, `inspection/live-log-stream`,
`inspection/what-can-and-cannot-be-observed`.
