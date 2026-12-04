# Playbook: network (R0 read; R1 add; R2 remove or block callers)

Use for: VNet integration, subnet delegation, outbound routing, private endpoints, access
restrictions, public network access, and connectivity diagnosis.

## Docs first

Run `docs search <feature> --plan <plan>` first (for example `vnet integration subnet size flex`,
`private endpoint storage functions`). Plan support and subnet rules differ by plan.

## Steps

1. Read the network state with `network inspect --app <app>`. Use the reported findings to
   decide which resource, if any, needs a change.
2. Choose the change:

| Change | Command |
| --- | --- |
| VNet integration | `vnet integrate --app <app> (--subnet <id> \| --vnet <vnet> --create-subnet \| --create-vnet)` |
| Remove VNet integration | `vnet remove --app <app>` |
| Outbound routing, access restrictions | `docs get` the recipe below, then `rest` |
| Private endpoint, DNS, or any change of several dependent writes | `docs get` the recipe below, then one `rest batch --file <steps.json>` |
| App must reach locked-down storage | `docs get learn:configure-networking-how-to#2-create-a-secured-storage-account`, then one `rest batch`: VNet integration, a private endpoint and private DNS zone per storage service the host uses (blob, queue, table; file only with a content share), and only then `publicNetworkAccess: Disabled` |

3. Preview the plan. Explicit approval for the stated target and operation covers required
   role assignments and settings. If approval is missing or the scope changes, ask before
   running with `--approve`. Follow any saved-plan steps.
4. For "cannot reach X" questions, follow `networking/diagnose-connectivity-r0` before changing
   anything.

## Guardrails

- Restricting inbound access or disabling public access can block callers, including the
  deployment pipeline. State who loses access before approval (R2).
- Private endpoints add cost. Say so before approval.
- Before changing storage networking, check host storage (connection string, account name, or
  service URI settings) and the separate deployment storage on Flex. If either uses an account
  key, propose identity-based access as an R1 follow-up (`docs get authoring/managed-identity-r1`)
  in the final reply and do not apply it unasked.

## Done when

The change is verified (subnet delegated, integration present, rule or endpoint present) and,
when relevant, a function call through `functions invoke` still succeeds.

## Fallback recipes

`networking/plan-rules`, `networking/subnet-delegation-r1-network-resource`,
`networking/outbound-routing-r1-premium-and-dedicated-only`,
`networking/inbound-access-restrictions-and-public-access-r1-r2-when-it-can-block-callers`,
`networking/inbound-private-endpoint-r1-create-with-cost-r2-delete`, `networking/not-covered`.
