# Durable Functions extension migration

Use this reference for the Durable Functions extension version, not the language programming model or the isolated worker package version.

- Start with migration from 1.x to 2.x (`docs get learn:durable-task/durable-functions/durable-functions-versions#migrate-from-1x-to-2x`).
- To select a current target, use the version summary (`docs get learn:durable-task/durable-functions/durable-functions-versions#version-summary`). Do not assume v2 is the latest release.
- If orchestration instances are running, use deployment with no downtime (`docs get learn:durable-task/durable-functions/durable-functions-zero-downtime-deployment`).

Check the task hub name and stored state before a deployment. The default task hub name changes between v1 and v2. Do not replace storage, delete state, or change the storage provider as an implicit part of this update.

## Extension v1 to v2

Do not present v2 as the final target for a v1.x app. Bundle 1 includes DurableTask 1.x in the
observed releases (`docs get migrate/bundles-v4`); current bundle 4 can cross both the
DurableTask 1-to-2 and 2-to-3 boundaries.

Read the host and code changes (`docs get learn:durable-task/durable-functions/durable-functions-versions#update-your-durable-functions-code`).
Preserve the old task hub explicitly or plan a safe state migration. Check caller
error handling when raising events to missing instances. Verify language support
(`docs get learn:durable-task/durable-functions/durable-functions-versions#upgrade-the-durable-functions-extension`)
before identifying the starting version.

## Extension v2 to v3

Read the v2-to-v3 migration (`docs get learn:durable-task/durable-functions/durable-functions-versions#migrate-from-v2x-to-v3x`),
the Azure Storage SDK changes (`docs get learn:durable-task/durable-functions/durable-functions-versions#updated-azure-storage-sdk`),
and the encoding and downgrade rules (`docs get learn:durable-task/durable-functions/durable-functions-versions#downgrade-compatibility-v3x-to-v2x`).

Do not assume any earlier bundle is a safe rollback target. For example,
bundle 4.17.0 contains 2.13.2,
so a simple rollback to that bundle does not meet the stated minimum.
Check the exact resolved package, persisted message format, worker model,
and release guidance before approving rollback.

## Netherite and storage providers

Do not apply Azure Storage backend details unchanged to Netherite.
Identify the existing provider and its extension version first.
The provider comparison (`docs get learn:durable-task/common/durable-task-storage-providers`)
(updated 2026-06-02) states that Netherite does not support identity-based
connections or Flex Consumption. It gives a support end date of
**2028-03-31**, not an already completed retirement at the check date.

There is no supported automatic state migration between provider backends.
Do not change provider, task hub, hosting plan, or authentication as an
implicit bundle update. Plan separately approved state handling and
integration tests for running instances, replay, external events and
rollback. A host.json edit or an offline test cannot prove durable-state
compatibility.

## Definition of done

Run `check project --dir <folder>` and `local verify --dir <folder>` for local
evidence. Test persisted state and replay separately in an authorized environment.
For each app and phase, record `pass`, `fail`, `blocked`, or `not-applicable` for
each stable ID with the artifact, evidence, and applicability reason. A missing
tool or permission is a blocker, not a reason to mark a check not applicable.

| ID | Required condition | Evidence and applicability |
| --- | --- | --- |
| DF-01 | The current extension version, storage provider, and task hub name are recorded, and the target comes from the version summary | Resolved package or bundle release, `host.json`, and the dated source |
| DF-02 | The task hub name stays, or the user approves a state migration plan | `host.json` diff and approval; N/A only when no state exists |
| DF-03 | Host settings use the `storageProvider`, `tracing`, and `notifications` structure | `host.json` diff; N/A when the start version is v2 or later |
| DF-04 | Client bindings use `durableClient`, and callers handle the exception for an event to a missing instance | Source diff and caller review; N/A when the start version is v2 or later |
| DF-05 | The storage provider, hosting plan, and authentication do not change as part of this update | Settings and `host.json` diff |
| DF-06 | A rollback target meets the documented minimum DurableTask version, or rollback is reported as unsafe | Resolved package of the rollback target and the source |
| DF-07 | Running instances, replay, and external events are tested in an authorized environment, or reported as not verified | Test evidence or blocker |
