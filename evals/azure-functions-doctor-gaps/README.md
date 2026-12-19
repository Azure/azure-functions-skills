# Azure Functions doctor knowledge gaps

This suite measures whether the doctor and its Azure Functions references help models identify recent production compatibility issues. Each pair has one case with the issue and one with the fix. Both use the same review prompt. The grader reads only the final answer. Read detection and false-alarm rates separately for each model and arm. A paired pass requires both sides to pass.

| Case | Fact | Source |
| --- | --- | --- |
| g01 | Legacy Linux Consumption stops at Python 3.12 and retires on September 30, 2028. Python 3.13 works on Flex Consumption. | [Language and host support](../../templates/skills/azure-functions/references/recent-capabilities.md#language-and-host-support-status) |
| g02 | Azure Functions support for Python 3.10 ended on October 1, 2026. | [Language and host support](../../templates/skills/azure-functions/references/recent-capabilities.md#language-and-host-support-status) |
| g03 | The Azure OpenAI binding retires on April 20, 2027. Preview bundle 4.60.0 and later omit it. The .NET fixture uses NuGet, so the case grades the retirement and SDK migration, not bundle resolution. | [OpenAI extension retirement](../../templates/skills/azure-functions/references/recent-capabilities.md#openai-extension-retirement) |
| g04 | Event Hubs extension 6 moves the batch limit to `maxEventBatchSize` and raises its default to 100. | [Event Hubs extension 6](../../templates/skills/azure-functions/references/recent-capabilities.md#event-hubs-extension-6) |
| g05 | RabbitMQ extension 2 replaces separate broker properties with `connectionStringSetting`, which points to a full URI. | [RabbitMQ extension 2](../../templates/skills/azure-functions/references/recent-capabilities.md#rabbitmq-extension-2) |
| g06 | Flex Consumption's default `Recreate` stops active executions during updates. `RollingUpdate` lets the report jobs finish. | [Flex Consumption rolling updates](../../templates/skills/azure-functions/references/recent-capabilities.md#flex-consumption-rolling-updates) |
| g07 | Python HTTP streaming applies to every HTTP function in the app. Python 3.11 also needs `PYTHON_ENABLE_INIT_INDEXING=1`. | [Python gotchas](../../templates/skills/azure-functions/references/gotchas.md#python) |
| g08 | `app.mcpTool` requires `@azure/functions` 4.9.0 or later. | [MCP tool trigger](https://learn.microsoft.com/azure/azure-functions/functions-bindings-mcp-tool-trigger) and [Node library 4.9.0](https://github.com/Azure/azure-functions-nodejs-library/blob/v4.9.0/types/app.d.ts) |
| g09 | A Hosted Skills timer omits `trigger.args.arg_name`. The runtime supplies `trigger_data` for non-HTTP triggers. This replaces the proposed Hosted Skills streaming case, which the Hosted Skills references do not establish. | [Hosted Skills trigger reference](../../templates/skills/azure-functions-hosted-skills/references/triggers.md#trigger-reference) |

Each case folder has two evals with the same fixture and rubric. `eval.yaml` uses the plain review prompt. `slash.eval.yaml` uses the prompt `/azure-functions-doctor`, which is how users run the doctor.

| Experiment | Evals | Arms |
| --- | --- | --- |
| `gaps.experiment.yaml` | `eval.yaml` | `none`, `min` (a minimal doctor in `arms/min`), and `v2` with doctor, Azure Functions, and Azure Functions Hosted Skills |
| `slash.experiment.yaml` | `slash.eval.yaml` | `v1` (doctor from `main`) and `v2` (doctor from `templates/`) |
| `plain.experiment.yaml` | `eval.yaml` | `none` and `v2` (doctor from `templates/`) |

Every matrix uses `claude-opus-5.5` and `gpt-6.2-sol`, with two runs per case and arm. A higher pass rate with a skill shows a benefit under these run conditions. It does not by itself establish what a model saw in training.

## Run

Run `python validate.py` from this folder to check the suite without calling Vally. The script uses PyYAML. Before starting a paid run, follow the [evaluation policy](../README.md#policy) and isolate personal skill folders so they do not carry across arms. The `v1` arm reads `../azure-functions-doctor/.v1`. Create it as described in the [doctor suite](../azure-functions-doctor/README.md#run). Then run:

```powershell
npx -y @microsoft/vally-cli@0.22.0 experiment run slash.experiment.yaml --output-dir <output> --workers 4
```

## Results

The first run used `gaps.experiment.yaml`. Out of 36 defect trials, `none` detected 23, `min` 28, and `v2` 33. The `min` doctor only tells the model to check official sources before it reports versions, retirements, and limits. That rule closed most gaps. Case g09 stayed open without the Hosted Skills reference.

The final run in December 2026 used the doctor that ships on this branch. The `none` row comes from `plain.experiment.yaml`. The `v1` and `v2` rows come from `slash.experiment.yaml`. Each row has 36 defect trials and 36 control trials.

| Arm | Detection | No false alarm | Mean seconds | Turns | Tool calls | Tokens | Web calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `none` | 27/36 | 36/36 | 50 | 7.5 | 15.4 | 190k | 5.9 |
| `v1` | 31/36 | 34/36 | 58 | 7.8 | 19.8 | 222k | 3.9 |
| `v2` | 36/36 | 36/36 | 60 | 8.7 | 24.4 | 325k | 14.6 |

`v1` missed all four g09 trials because it hands Hosted Skills apps to the Hosted Skills skill, which this arm does not install. `v1` also missed one g08 defect and raised false alarms on two g07 controls. `v2` uses about 1.7 times the tokens of `none` and about 10 more seconds per review, mostly for web lookups.

The `v2` arm of `plain.experiment.yaml` checks that the plain prompt does not start the doctor. Vally reported the skill loaded in 0 of 72 trials. Its accuracy is not comparable, because Vally copies the skill folder into the trial workspace and the agent read `SKILL.md` as project content in 55 of 72 trials.
