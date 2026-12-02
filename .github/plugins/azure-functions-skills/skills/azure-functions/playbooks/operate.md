# Playbook: operate (runtime control)

Use for: restart, start, stop, swap slots, sync triggers, call or run a function.

## Steps

| Operation | Tier | Command |
| --- | --- | --- |
| Restart | R1 | `restart --app <app>` |
| Swap a slot into production | R2 | `slots swap --app <app> --slot <source> --check-function <http function>` |
| Swap two slots | R1 | `slots swap --app <app> --slot <source> --target <slot>` |
| Call an HTTP function | R0 for GET, else R1 | `functions invoke --app <app> --function <name> [--path ...] [--query k=v]` |
| Run a non-HTTP function | R1 | `functions invoke --app <app> --function <name> [--body <input>]` |
| Stop, start, sync triggers | R2 stop, R1 others | `docs get operations`, then `rest` |

If the outcome is not already approved, run write commands without `--approve` to get the plan
and wait for approval before rerunning. Add `--slot <name>` to target a slot.

## Guardrails

- If the user already approved the outcome, run changes needed to reach it with `--approve`.
  Do not stop at the plan. List each change in your reply.
- **Stop** takes the Functions host offline, not ARM management. SCM state is separate.
  State the outage before approval.
- **Swap into production**: run `slots list` first and show the source slot's last deployment,
  sticky settings, and the rollback (the same swap again).
- If slots use Azure Files for content, check for duplicate shares and use unique names where
  required. Do not make `WEBSITE_CONTENTSHARE` sticky.
- On `KeyRejected`, verify the target host, slot key, and auth path. Trigger sync and the tool's
  one retry do not guarantee recovery.
- Running a function processes real data. Ask for the input and confirm side effects. `202`
  means queued, not succeeded; check logs.
- Restart at most once to fix a failing app, then switch to the diagnose playbook.
- Flex Consumption has no slots.

## Done when

The tool verified the new state (host running, swap status, response status) and you reported it.
