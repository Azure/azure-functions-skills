# Playbook: inspect (R0, read only)

Use for: show, list, find, is it healthy, what is configured, what changed, how many instances ran.

## Docs first

Before you explain a setting, limit, or plan behavior, run `docs search <topic> --plan <plan>`
and cite the Learn section you used. Do not answer product facts from memory.

## Steps

1. Run `app inspect --app <app>` first. It returns region, plan, SKU, OS, runtime, slots, scale,
   identity, network, and storage in one call. If you have only a partial name, use
   `app find --name <part>` to resolve it and ask the user if more than one app matches.
2. Add other reads only for what `app inspect` does not cover:

| Question | Command |
| --- | --- |
| Functions, triggers, routes, auth levels | `functions list --app <app>` |
| App settings, connection strings, Key Vault references | `settings list --app <app>` |
| Key names | `keys list --app <app> [--function <name>]` |
| Host running, version, errors | `host status --app <app>` |
| Platform health (Resource Health) | `health --app <app>` |
| Executions, 5xx, instances over time | `metrics --app <app> [--since 24h] [--metric <a,b>]` |
| Deployment history | `deployments list --app <app>` |
| Sticky settings and slot details beyond names | `slots list --app <app>` |
| What changed | `changes --app <app> --since 24h` |
| Logs | `logs query --app <app> --preset <errors\|exceptions\|failures\|requests\|traces\|instances>` |
| Near-real-time telemetry | Application Insights Live Metrics, when configured |
| Existing Kudu logs (eligible plans) | `logs tail --app <app> --seconds 30` without `--invoke` |

3. Report `summary` and `findings`. Follow `next` only when it answers the user's question.

## Guardrails

- Read only. If the user then asks for a change, switch to the matching playbook.
- Do not pass `--invoke` during inspection. Without it, `logs tail` reads existing Windows file
  logs without changing the app.
- Secrets appear only as presence. Never print key values or secret settings.

## Done when

You answered the question with data from the commands above, and named the app and slot.

## Fallback recipes

`docs get` any of: `inspection/metrics`, `inspection/observed-scale-how-many-instances-actually-ran`,
`inspection/what-can-and-cannot-be-observed`, `inspection/activity-log-what-changed`.
