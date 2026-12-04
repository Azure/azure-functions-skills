# Networking (Inspection R0, Authoring R1 / R2)

Read [core/ARM-CORE.md](core/ARM-CORE.md) and [core/COMMON-CLI.md](core/COMMON-CLI.md) first.
For writes, follow the write protocol in [authoring.md](authoring.md). Sections 1 and 2 are
read only; sections 3 to 7 are writes.

Networking changes can cut off the app, its storage, or **this agent's own access** to SCM and
host admin endpoints. Before any write, state which callers can still reach the app afterward,
including the agent, and what the rollback request is.

Extra providers and api-versions used only here:

| Provider | api-version |
| --- | --- |
| `Microsoft.Network` (virtual networks, subnets, private endpoints, DNS zone groups) | `2026-03-01` |
| `Microsoft.Network/privateDnsZones` and `.../virtualNetworkLinks` | `2024-06-01` |
| `Microsoft.Storage/storageAccounts` (Get Properties) | `2026-09-01` |

`{netv}` = `api-version=2026-03-01`, `{dnsv}` = `api-version=2024-06-01`.

## Plan rules

| Plan | VNet integration | Subnet delegation | Subnet sizing | Outbound routing |
| --- | --- | --- | --- | --- |
| Flex Consumption | Yes | `Microsoft.App/environments` | Target `/27` or larger (`/26` for several apps) | All traffic always uses the VNet; do not set `outboundVnetRouting` |
| Elastic Premium | Yes | `Microsoft.Web/serverFarms` | Baseline `/28`. Use `/24` for Windows or `/26` for Linux (required for portal subnet creation). | `outboundVnetRouting` (below) |
| Dedicated | Yes | `Microsoft.Web/serverFarms` | Baseline `/28`; use `/26` or larger. | `outboundVnetRouting` (below) |
| Consumption (legacy) | No | - | - | - |

- The VNet must be in the same region as the app. App Service multi-plan subnet join allows
  eligible plans from the same subscription to share a `/26` or larger subnet. Verify eligibility
  for Elastic Premium. The bundled tool can enforce stricter sharing checks.
- Flex Consumption needs the `Microsoft.App` resource provider registered in the subscription.
- Inbound private endpoints are supported on Flex Consumption, Premium, and Dedicated. Legacy
  Consumption supports neither inbound private endpoints nor VNet integration; recommend Flex.

## 1. Read the network configuration (R0)

Run `network inspect --app <app>` first. It correlates the app, its integration subnet, inbound
private endpoints, host/content/deployment storage, referenced Key Vaults, and relevant private DNS.
Use individual REST reads below only for fields not shown or to investigate a failed read.

| Item | Request | Fields to show |
| --- | --- | --- |
| App | `GET {site}?{av}` | `publicNetworkAccess`, `virtualNetworkSubnetId`, `outboundVnetRouting` (`allTraffic`, `applicationTraffic`, `contentShareTraffic`, `imagePullTraffic`, `backupRestoreTraffic`), `vnetRouteAllEnabled`, `vnetContentShareEnabled`, `httpsOnly`, `hostNameSslStates` |
| Site config | `GET {site}/config/web?{av}` | `ipSecurityRestrictions`, `ipSecurityRestrictionsDefaultAction`, `scmIpSecurityRestrictions`, `scmIpSecurityRestrictionsDefaultAction`, `scmIpSecurityRestrictionsUseMain`, `vnetRouteAllEnabled` |
| VNet integration | `GET {site}/networkConfig/virtualNetwork?{av}` | `properties.subnetResourceId`, `properties.swiftSupported`. For `404`, confirm the app and check `virtualNetworkSubnetId` and the error before inferring no integration. |
| Integration subnet | `GET <subnetResourceId>?{netv}` | `addressPrefix` / `addressPrefixes`, `delegations[].properties.serviceName`, `networkSecurityGroup.id`, `routeTable.id`, `serviceEndpoints`, `natGateway.id` |
| Inbound private endpoints | `GET {site}/privateEndpointConnections?{av}` | per item: `properties.privateEndpoint.id`, `properties.privateLinkServiceConnectionState.status`, `properties.ipAddresses` |
| Private endpoint | `GET <privateEndpointId>?{netv}` | `subnet.id`, `customDnsConfigs`, `privateLinkServiceConnections[].properties.groupIds` |
| Private DNS for an endpoint | `GET <privateEndpointId>/privateDnsZoneGroups?{netv}` | `privateDnsZoneConfigs[].properties.privateDnsZoneId`, `recordSets` |
| DNS zone links | `GET <privateDnsZoneId>/virtualNetworkLinks?{dnsv}` | `virtualNetwork.id`, `registrationEnabled`, `virtualNetworkLinkState` |
| Storage network | `GET <storage account id>?api-version=2026-09-01` | `publicNetworkAccess`, `networkAcls` (`defaultAction`, `bypass`, `virtualNetworkRules`, `ipRules`), `privateEndpointConnections` |

- Identify host storage from `AzureWebJobsStorage`, `AzureWebJobsStorage__accountName`, or
  `AzureWebJobsStorage__blobServiceUri`, `__queueServiceUri`, and `__tableServiceUri`. Never print
  the connection string. Flex `functionAppConfig.deployment.storage` is separate and can use
  another account.
- Show access restriction rules as a table: `priority`, `name`, `action`, and one of `ipAddress`,
  `tag` + `ipAddress` (service tag), or `vnetSubnetResourceId`. Include the default action.
- If a `Microsoft.Network` read returns `403`, the network may be in another subscription or the
  user lacks Reader there. Report it; do not guess.

## 2. Diagnose connectivity (R0)

Start with `network inspect --app <app>`. Use its findings and the detectors and logs in
[inspection.md](inspection.md) §5 and §7. The command checks ARM configuration, not actual network
reachability or DNS resolution through custom resolvers. Linux App Service's Kudu console can run DNS and connectivity tests.
This skill uses REST configuration and telemetry only. Do not call the Kudu command API.

| Symptom | Check in order |
| --- | --- |
| Host does not start, or functions disappear after locking down storage | Check storage `networkAcls`, `publicNetworkAccess`, and app VNet integration. Selected networks can use a storage service endpoint and subnet rule. For private-endpoint-only storage, check endpoints and private DNS for the services the app uses, including `file` for Azure Files. Check `outboundVnetRouting.contentShareTraffic` where applicable. |
| Calls to a private resource (database, storage, Key Vault) time out or resolve to a public IP | VNet integration present; Premium / Dedicated `outboundVnetRouting.applicationTraffic` or `allTraffic`; subnet NSG and route table; private DNS zone for that service linked to the integration VNet |
| Public calls fail after integration | subnet NSG outbound rules, route table, and NAT gateway (Flex routes all traffic through the VNet) |
| `403 Ip Forbidden` from the site or host admin endpoints | Check `publicNetworkAccess`, private DNS and reachability, then default-endpoint access rules. For `/admin`, also check `functionsRuntimeAdminIsolationEnabled`; the master key does not bypass isolation. |
| SCM deploy or deployment history fails with `403` or a timeout | Check `publicNetworkAccess`, SCM access rules, and private DNS and routing to the app's endpoint IP. |
| Private endpoint does not work | Confirm `Approved` status, routing, and private DNS resolution from the client. App and SCM records point to the same endpoint IP. |

Also run detectors whose `metadata.name` or `description` mentions network, VNet, DNS, or
connectivity. Report each finding with the evidence field and value that supports it.

## 3. Subnet delegation (R1, network resource)

`vnet integrate` does this for you. Use the steps below only when the user wants to prepare a
subnet without integrating an app. Needed before VNet integration when the subnet has no delegation. This changes a
`Microsoft.Network` resource that other workloads may share; name it in the approval.

1. `GET <subnetId>?{netv}`.
2. Refuse when it has a different delegation or other resources in `ipConfigurations`
   unless they are eligible to share the subnet. Follow the plan sizing guidance above.
3. Add `{"name":"delegation","properties":{"serviceName":"<plan delegation>"}}` to
   `properties.delegations`, keeping every other subnet property.
4. `PUT <subnetId>?{netv}` with the full modified subnet object (`name`, `properties`).
   The PUT replaces the subnet; never send only the delegation.

To create a subnet or VNet for an app, use `vnet integrate --create-subnet` or `--create-vnet`.
For anything larger (hub-spoke, peering, firewalls), use the ARM deployment flow in authoring.md
"Create a new Function App" steps 2 to 5 with the user's or an official template.

## 4. VNet integration (R1 add, R2 remove or change)

**Use the tool.** It checks the plan, region, subnet size, delegation, and other users of the
subnet; picks a free address prefix; registers `Microsoft.App` for Flex; and verifies the result.

```bash
node <skill-dir>/scripts/functions.mjs vnet integrate --app <app> --vnet <vnet> --create-subnet   # plan
node <skill-dir>/scripts/functions.mjs vnet integrate --app <app> --vnet <vnet> --create-subnet --approve
node <skill-dir>/scripts/functions.mjs vnet integrate --app <app> --subnet <subnetId> --approve
node <skill-dir>/scripts/functions.mjs vnet integrate --app <app> --create-vnet --approve
node <skill-dir>/scripts/functions.mjs vnet remove --app <app> --approve
```

- `--create-vnet` without `--address-space` picks the first private /16 that no VNet in the
  subscription uses (finding `AddressSpaceChosen`). Peered VNets in other subscriptions and
  on-premises ranges are not checked; ask the user before peering or VPN plans.
- After integrating, the tool waits for the host to be `Running`. `HostNotVerified` means a
  dependency is probably unreachable from the subnet: check section 2 before rolling back.
- If public outbound calls fail only after integration, the subnet has no working outbound path
  (NSG, route table, or no NAT gateway on a subnet without default outbound access). Check with
  the section 2 row "Public calls fail after integration"; do not remove the integration first.

Without the tool, the REST steps are:

- Add: `PATCH {site}?{av}` with `{"properties":{"virtualNetworkSubnetId":"<subnetId>"}}`.
  The app restarts. Verify with `GET {site}/networkConfig/virtualNetwork?{av}`.
- Change subnet (R2): show the outbound path that changes, then PATCH the new subnet ID.
- Remove (R2): `DELETE {site}/networkConfig/virtualNetwork?{av}`. State which private resources
  become unreachable. Rollback is the Add request with the previous subnet ID.
- Before adding, check that host storage, Flex deployment storage, and other dependencies stay
  reachable. Use the storage networking model in section 2.

## 5. Outbound routing (R1, Premium and Dedicated only)

`PATCH {site}?{av}` with only the changed flags, for example
`{"properties":{"outboundVnetRouting":{"applicationTraffic":true}}}`.

- `allTraffic: true` routes application and configuration traffic (content share, image pull,
  backup, managed identity tokens) through the VNet. Confirm NSG, route table, and DNS allow
  them first; otherwise the host can stop.
- Never set these on Flex Consumption.

## 6. Inbound access restrictions and public access (R1; R2 when it can block callers)

Rules are replaced as whole lists. Read site config, merge, then send the full list:

`PATCH {site}/config/web?{av}` with, for example:

```json
{
  "properties": {
    "ipSecurityRestrictions": [
      { "name": "office", "priority": 100, "action": "Allow", "ipAddress": "203.0.113.0/24" },
      { "name": "frontdoor", "priority": 200, "action": "Allow", "tag": "ServiceTag", "ipAddress": "AzureFrontDoor.Backend", "headers": { "X-Azure-FDID": ["<front-door-profile-id>"] } },
      { "name": "app-subnet", "priority": 300, "action": "Allow", "vnetSubnetResourceId": "<subnetId>" }
    ],
    "ipSecurityRestrictionsDefaultAction": "Deny",
    "scmIpSecurityRestrictionsUseMain": false
  }
}
```

- Subnet rules require a `Microsoft.Web` service endpoint. Do not use them when the app has a
  private endpoint or IP-based SSL. Site and SCM access rules filter the default endpoint only.
  Private endpoint ingress bypasses these rules.
- With `scmIpSecurityRestrictionsUseMain: false`, check the separate SCM rules and unmatched action.
- `ipSecurityRestrictionsDefaultAction: "Deny"` and SCM rules can block this agent's deploy and
  host admin calls. Show the caller's public IP impact before approval (R2).
- Disable public access (R2): `PATCH {site}?{av}` with `{"properties":{"publicNetworkAccess":"Disabled"}}`.
  Require a working private endpoint first. After this, SCM and host admin calls work only from a
  network that can reach the private endpoint.
- Record the prior `publicNetworkAccess` value. With a private endpoint, a null value can
  effectively disable public access. Changing the value restarts Linux apps.
- Rollback: restore the previous lists, default actions, and `publicNetworkAccess` value as applicable.

## 7. Inbound private endpoint (R1 create with cost, R2 delete)

Creating a private endpoint adds billable `Microsoft.Network` resources. Prefer an ARM deployment
when the project has IaC. Otherwise, with approval of the whole plan, put the writes below (plus
any new subnet and a public-access change) in one `rest batch --file <steps.json>`. One approval
covers them, each long-running write finishes before the next starts, and api-versions for these
paths come from the index, so omit `apiVersion`:

1. Endpoint: `PUT /subscriptions/{sub}/resourceGroups/{rg}/providers/Microsoft.Network/privateEndpoints/{peName}?{netv}`

   ```json
   {
     "location": "<VNet region>",
     "properties": {
       "subnet": { "id": "<private endpoint subnet id>" },
       "privateLinkServiceConnections": [
         { "name": "<peName>", "properties": { "privateLinkServiceId": "<site id>", "groupIds": ["sites"] } }
       ]
     }
   }
   ```

   For a slot use `groupIds: ["sites-<slot>"]`. Use a subnet without the VNet integration
   delegation. A `201` or `202` can start a long-running operation. Follow ARM-CORE:
   poll `Azure-AsyncOperation`, then `Location` if absent, or read the resource if a non-terminal
   `provisioningState` is the only signal. Do not proceed while Azure reports pending.
2. DNS zone (skip if it exists): `PUT /subscriptions/{sub}/resourceGroups/{rg}/providers/Microsoft.Network/privateDnsZones/privatelink.azurewebsites.net?{dnsv}`
   with `{"location":"global"}`.
3. If clients resolve the zone directly, link their VNets (skip existing links). With a shared
   resolver or custom DNS, ensure clients can resolve the zone through that path:
   `PUT <zoneId>/virtualNetworkLinks/<linkName>?{dnsv}` with
   `{"location":"global","properties":{"virtualNetwork":{"id":"<vnet id>"},"registrationEnabled":false}}`.
4. Zone group: `PUT <privateEndpointId>/privateDnsZoneGroups/default?{netv}` with
   `{"properties":{"privateDnsZoneConfigs":[{"name":"privatelink-azurewebsites-net","properties":{"privateDnsZoneId":"<zoneId>"}}]}}`.
5. Verify: `GET {site}/privateEndpointConnections?{av}` shows `Approved`, and the zone group has
   A records for the app and SCM host names pointing to the same IP. Verify resolution and
   reachability from the client network.

- Pending connection (created by someone else): approve or reject with
  `PUT {site}/privateEndpointConnections/{connectionName}?{av}` and
  `{"properties":{"privateLinkServiceConnectionState":{"status":"Approved","description":"<reason>"}}}`
  (`Rejected` is R2).
- Delete (R2): `DELETE <privateEndpointId>?{netv}`. If public access is disabled, state that the
  app becomes unreachable until public access is enabled or another endpoint exists.
- Do not delete a shared private DNS zone or VNet link; other endpoints may use it.

## Not covered

Hybrid connections, gateway-required (classic) VNet integration, NAT gateway / route table / NSG
edits, Azure Front Door or Application Gateway setup, and storage account firewall or private
endpoint changes. Report the needed change and stop.
