---
name: azure-functions-refresh
description: "Find Azure updates that models have not learned and propose changes to the azure-functions skill references. Use only when a maintainer asks to refresh, backfill, or audit the azure-functions recent-* or gotchas references, or explicitly invokes this skill."
---

# Refresh model-unknown references

This is a repository maintenance skill. It is not shipped in the plugin.

The `azure-functions` skill keeps only facts that models do not know. This skill finds new candidates and stale entries. A maintainer reviews every change.

## Run

`state.json` holds the refresh state:

- `collectedThrough` is the date of the last `collect`. `collect` starts there when you omit `--since`, and moves it to today.
- `supportedModels` lists the newest top Claude model and the newest top GPT model.
- `lastStaleCheck` records the date and models of the last `stale` run.

Before you run anything, compare `supportedModels` with the models you can use. If a newer top Claude or GPT model is available, replace the old one in `state.json`, then run the stale check in [Retire entries models have learned](#retire-entries-models-have-learned).

Run all stages with `--out` set to a folder outside the repository.

```powershell
$s = '.github/skills/azure-functions-refresh/scripts/refresh.mjs'
$env:GITHUB_TOKEN = gh auth token
node $s collect --out <dir>
node $s probe --out <dir>
node $s judge --out <dir>
node $s report --out <dir>
```

- `collect` reads the Azure Updates API and GitHub releases for the products in `watchlist.json`.
- `probe` asks the model about each title with no tools, no MCP servers, and no instructions. The answer shows what the model knows from training alone.
- `judge` compares each answer with the announcement. It marks the item `known`, `partial`, or `unknown`, and decides whether the item changes how a Functions app is designed.
- `report` writes `report.md` with the candidate list. Runtime version items are excluded because the stack manifest covers them.

`--model` defaults to the first entry of `supportedModels`.

## Turn candidates into entries

`report.md` groups candidates by `kind`. Each kind needs a different amount of text. A smoke test showed this: a generic "check current docs" line fixed enhancements, but not new concepts or retirements.

1. Merge preview and GA announcements of one feature into one item with the latest status.
2. Drop candidates that only add a model to a catalog, add a region, or ship an SDK in a language Functions does not run.
3. Write each candidate into the reference file for its product: Functions in `recent-capabilities.md`, Foundry in `recent-foundry.md`, App Service and Container Apps in `recent-hosting.md`, API Management, Logic Apps, messaging, and Azure Monitor in `recent-integration.md`, and storage, Key Vault, Cosmos DB, and networking in `recent-data-network.md`. All files are under `templates/skills/azure-functions/references/`. For a product other than Functions, write only how the change affects a Functions app. Drop the candidate when it has no Functions effect, because that product's own skill covers it. Skip a candidate that another azure-functions skill already owns, such as Connector Namespace. Write each kind as follows:
   - `new-concept`: a full entry. Link an official sample or quickstart in **Source**, and tell the reader to fetch it before writing code. A model guesses the API of a concept it has never seen. A large concept with its own workflow belongs in its own skill instead.
   - `retirement`: a full entry with a **Do instead** line naming the replacement. A model follows the user's request for the old feature unless the entry says what to use.
   - For each full entry, add `evals/<slug>/eval.yaml` in the same change. `<slug>` is the `##` heading in lowercase, with each run of other characters replaced by `-`. Write one realistic prompt where a model without the entry makes the wrong decision, and a rubric that checks that decision. Start the prompt with the no-web line that `refresh.mjs evals` checks for. Without it, the no-skill arm finds the fact on the web and the entry looks learned. Copy the shape of an existing scenario.
   - In each full entry, write every fact the rubric checks as its own sentence in **Do instead** or **Watch for**, in the words the answer should use. Name the exact value, such as `kind: BlobStorage`. Models asked for a short answer drop facts that sit in a subordinate clause or only in **What it is**. Keep each rubric criterion to the decision the entry teaches, so one missed side clause does not fail it. Use exactly two criteria. The judge passes a trial when more than half of the criteria pass, so a third criterion lets an answer that misses the new fact pass.
   - `enhancement`: one line under `## Recent enhancements`, with the date and the link. The model already knows the feature name and can look it up.
   Put a behavior that breaks code in `gotchas.md` instead. Open each source before writing; do not copy the judge note unchecked.
4. Update the topic lists in `templates/skills/azure-functions/SKILL.md` and `templates/skills/azure-functions-advisor/SKILL.md` so the new entries can be found. A model cannot search for a feature it does not know exists. The advisor has no references of its own; it reads these files.
5. Run `node $s evals`. It fails until every full entry has a scenario, every scenario has an entry, and the advisor lists every `recent-*.md` file.
6. Regenerate the payloads and open a draft PR. Do not merge without maintainer review.

## Retire entries models have learned

Run this check when `supportedModels` changes, and at least once a month.

```powershell
node $s evals
node $s stale --out <dir>
npx @microsoft/vally-cli experiment run .github/skills/azure-functions-refresh/evals/recent.experiment.yaml --output-dir <dir>
npx @microsoft/vally-cli experiment run .github/skills/azure-functions-refresh/evals/advisor.experiment.yaml --output-dir <dir>
```

- `evals` checks that entries and scenarios match, and sets the models in both experiment files from `supportedModels`.
- `stale` probes every one-liner with each supported model and writes `stale.md`.
- The experiment runs every scenario with and without the skill on each supported model. To rerun one scenario, add `--eval-filter "**/<slug>/eval.yaml"`.
- The advisor experiment runs `evals/advisor/` with `azure-functions-advisor` and `azure-functions` together. Each scenario needs facts from two reference files, so it fails when the advisor's topic list misses a file.

Act on the results as follows:

1. Delete each one-liner in `stale.md` that every model knows.
2. If the `skills=none` variant of a scenario passes at least 2 of 3 runs on every model, delete the entry and its `evals/<slug>` folder.
3. If the `skills=none` variant fails but the model states the fact correctly, the model knows the fact and still makes the mistake. Move the failing part to `gotchas.md` as one short rule. Delete the rest of the entry and its `evals/<slug>` folder.
4. If the `skills=skill` variant fails, fix the entry or the scenario. If an advisor scenario fails, fix the advisor's topic list.
   When you delete an entry, rewrite any `evals/advisor/` rubric that checks its fact.
5. List full entries whose **last verified** date is more than 12 months old in the PR body. A maintainer decides whether to keep them.
6. Run `node $s evals` again, regenerate the payloads, and open a draft PR. Do not merge without maintainer review.

Never run these checks or the A/B test in PR CI.

To change the scope, edit `watchlist.json`. Product names must match the `products` field of the Azure Updates API exactly.
