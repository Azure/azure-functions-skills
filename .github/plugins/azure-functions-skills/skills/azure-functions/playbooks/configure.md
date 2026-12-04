# Playbook: configure (R1; R2 when removing or replacing)

Use for: app settings, connection strings, Key Vault references, CORS, site configuration,
managed identity, scale and runtime, keys, slots, enable or disable a function.

## Docs first

Run `docs search <setting or feature> --plan <plan>` before you choose a setting name or value
(for example identity-based connections, `AzureWebJobsStorage__*`, Flex scale limits). Use the
names and values the Learn section gives; do not invent them.

## Steps

1. Resolve the target and read current state (`app inspect`, `settings list`, or `slots list`).
2. Make the change with a tool command when one exists. If the outcome is not already approved,
   run it without `--approve` to get the plan (exit 5), show the plan, and wait before rerunning.

| Change | Command |
| --- | --- |
| Add or change settings | `settings set --app <app> --set N=V [--sticky]` |
| Secret value | `settings set --app <app> --name <n> --value-file -` (stdin) |
| Key Vault reference | `settings set --app <app> --name <n> --value "@Microsoft.KeyVault(SecretUri=...)"` |
| Remove settings | `settings delete --app <app> --name <n>` |
| Anything else (CORS, identity, scale, keys, slot create, function disable) | `docs get` the recipe below, then `rest` |

3. Trust the command's verification. Read again only if `findings` says it was not verified.

## Guardrails

- If the user already approved the outcome, run changes needed to reach it with `--approve`.
  Do not stop at the plan. List each change in your reply.
- Collection PUTs replace everything: read, merge, and write the full collection.
- On Flex Consumption, the tool rejects settings that Flex does not allow; follow its `fix`.
- Check the reported Key Vault reference status. Verify the selected identity: by default the
  system-assigned identity is slot-specific. `keyVaultReferenceIdentity` can select a shared
  user-assigned identity. Request RBAC or access-policy changes only if access is missing.

## Done when

The change is verified and you reported before and after values (secrets as presence only).

## Fallback recipes

`authoring/site-configuration-and-cors-r1`, `authoring/managed-identity-r1`,
`authoring/flex-consumption-scale-and-runtime-r1`, `authoring/premium-and-dedicated-scale-r1`,
`authoring/keys-r2-for-rotation-or-deletion`, `authoring/deployment-slots-r1-create-r2-delete`,
`authoring/enable-or-disable-one-function-r1`, `authoring/connection-strings-r1`.
