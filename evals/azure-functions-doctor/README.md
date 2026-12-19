# azure-functions-doctor evaluation

This suite measures whether `azure-functions-doctor` finds real defects in a local
Azure Functions project without raising false alarms on code that follows the
documented pattern.

## Design

The suite has 10 cases. Each case has two fixtures that differ only in the defect:

- `<case>-defect` contains one production defect. The grader passes the answer only if it
  names that defect.
- `<case>-control` fixes the defect with the documented pattern. The grader fails the
  answer only if it reports the fixed pattern as a defect.

Eight cases come from the doctor handoff set: `c02`, `c05`, `c07`, `c10`, `d03`, `n03`,
`p03`, and `t03`. Two come from the v1 doctor scenarios: `v1py`, which is based on
`python-deep-v2-async-antipatterns`, and `v1eh`, which is based on
`node-deep-eventhub-no-idempotency`.

Every stimulus uses the same prompt, which asks for a pre-deployment review without
file changes. Fixtures contain no hints and no `local.settings.json`. The graders read
only the final answer.

The experiment compares three skill arms on two models:

| Arm | Skills |
| --- | --- |
| `none` | No skill |
| `v2` | `templates/skills/azure-functions-doctor` and `templates/skills/azure-functions` |
| `v1` | The v1 `azure-functions-doctor` from `main` |

A case passes as a pair when both of its sides pass in the same run.

## Run

Runs call paid models. Follow the [evaluation policy](../README.md#policy).

1. Materialize the v1 arm from `main`. The `.v1/` folder is ignored by Git.

   ```powershell
   cd evals/azure-functions-doctor
   mkdir .v1
   git archive origin/main templates/skills/azure-functions-doctor | tar -x -C .v1 --strip-components=2
   ```

2. Move your personal skill folders aside, such as `~/.agents/skills` and
   `~/.claude/skills`. A local run loads them into every arm.

3. Run the experiment.

   ```powershell
   npx -y @microsoft/vally-cli@0.22.0 experiment run doctor.experiment.yaml --output-dir <output>
   ```

4. Restore your personal skill folders.

## Results

The run from December 2026 covered 240 trials: 20 stimuli, 3 arms, 2 models, and 2 runs.
Seventeen trials ended with `Session disconnected while waiting for a response`. They were
rerun, and only those trials were replaced. Three defect rubrics required exact method names,
so all ten defect rubrics now accept a clear defect and file. All arms were rerun for the three
stimuli that had failed under the old rubrics.

| Arm | Detection | No false alarm | Pair pass | Mean seconds | Turns | Tool calls | Tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `none` | 40/40 | 39/40 | 39/40 | 41 | 4.9 | 9.4 | 96k |
| `v2` | 40/40 | 40/40 | 40/40 | 46 | 6.6 | 15.1 | 178k |
| `v1` | 38/40 | 40/40 | 38/40 | 58 | 7.4 | 17.1 | 186k |

Both models found almost every defect without a skill, so this suite cannot separate the
arms on accuracy. The differences of one or two trials are within noise. Cost is the clear
difference: `v2` is about 12 seconds faster than `v1` per review. Both skill arms use
about 1.8 times the tokens of `none`. Harder cases are needed to measure the value of
the skill.

### Final run with the slash prompt

Users run the doctor by typing `/azure-functions-doctor`. Each case folder also has `slash.eval.yaml`, which repeats `eval.yaml` with that prompt. `slash.experiment.yaml` compares `v1` and `v2`, where `v2` installs only the doctor from `templates/`. `plain.experiment.yaml` runs `none` with the plain prompt. The run in December 2026 replaced two `v1` trials that ended in session errors.

| Arm | Detection | No false alarm | Mean seconds | Turns | Tool calls | Tokens | Web calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `none` | 40/40 | 40/40 | 38 | 4.9 | 9.5 | 96k | 2.9 |
| `v1` | 40/40 | 36/40 | 54 | 6.6 | 16.0 | 164k | 1.9 |
| `v2` | 40/40 | 40/40 | 50 | 6.5 | 19.4 | 191k | 11.8 |

`v1` reported the correct Service Bus connection in all four `c05-control` trials as a defect. The suite is still at its ceiling on detection. The [knowledge gaps suite](../azure-functions-doctor-gaps/README.md) covers facts that models miss.