# Playbook: review (R0 only)

Use only when the user explicitly asks to **review, check, audit, or doctor** a Functions project
or app, asks for a **best practices** or production-readiness review, asks whether it is **ready to deploy**, or asks about **end of support, EOL, retirement,
or deprecated** runtimes, plans, or settings. Do not start a review on your own while doing other
work. Errors in a running app go to the diagnose playbook instead.

## Steps

1. Pick the scope:
   - Local project (`host.json` folder): `check project --dir <folder>`.
   - Deployed app: resolve it (`app find` / `app inspect`), then `check app --app <app>`.
   - Both when the user asks "before I deploy" and the app already exists.
   - More than one `host.json`: ask which app, or check each one separately.
2. Read the tool's `findings` first. They are rule-based (`source: rule-data`, `lifecycle`) and
   carry `status`, `deadline`, and `evidence`. Do not repeat these checks by hand.
3. Then judge what a script cannot. Open only the recipes that match the project:

| Project has | Recipe |
| --- | --- |
| Always | `docs get review/source-only-checks` (rows the tool did not report) |
| Code to review | `docs get review/ai-semantic-checks` |
| Language-specific code | `docs get review/language-checks` (only that language's section) |
| A dependency manifest | `docs get review/supply-chain-checks` |
| Bicep, ARM, Terraform, azd, or a deployed app | `docs get review/iac-azure-resource-checks` |
| A deployed app (best practices, production readiness) | `docs get review/best-practices-checklist` |

   If the user narrows the scope (for example "only security"), open only those recipes.
   For a deployed app, `check app` already returns `data.facts.access` (public access, IP and SCM
   restrictions, Easy Auth, basic auth) and `data.facts.alertRules`; use them instead of reading
   those resources again. Collect other evidence with read commands before judging: `app inspect`,
   `settings list`, `functions list`, `health`, `metrics --since 7d`, and `logs query --preset
   errors --since 24h`. Use the checklist's severity guide for rows the tool did not rate.
4. Before stating a fix, run `docs search <topic>` and use the Learn section it returns.

## Report

- First a short summary: language and model, plan (if deployed), the count per severity, and the
  most important issue.
- Then one row per finding, highest severity first: ID or code, severity, title, location
  (`file:line` or the setting/property name), evidence, fix. Report each issue once.
- Lifecycle findings (`lifecycle.*`): give the deadline and say the upgrade is a migration. Do
  not change versions, plans, or settings during the review.
- Only report real problems. Never print setting values or secrets; names only.
- If the user wants a file, write a JSON array of `{id, category, severity, status, title,
  message, file?, line?, recommendation?}` to the path they give.

## Guardrails

- Read only. Propose each fix with its risk tier; apply it through the matching playbook
  (configure, network, deploy) only after the user agrees. `docs get review/remediation-patterns`
  lists the fix type, approval rule, and validation for each kind of change.
- `lifecycle` overlays live ARM language records on the published or bundled base.
  Host, plan, and bundle data come from the base. `--offline` uses the bundle alone.
  Report the applicable `data.provenance` when a finding depends on a date.

## Done when

Every in-scope check ran or was marked not applicable, and the user has the prioritized list.
