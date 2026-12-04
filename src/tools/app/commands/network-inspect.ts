import { AzureError, type AzureClient } from '../azure.js';
import type { ParsedArgs } from '../args.js';
import { connectionStorageAccount, resolveStorageIds, validStorageAccount } from '../checks/storage.js';
import type { Site, SiteConfig } from '../inspect.js';
import { EXIT, ToolError, type CommandResult, type Finding } from '../output.js';
import { queryGraph, WEB_API_VERSION, type AppTarget } from '../target.js';
import { appTarget, armList, tryRead } from './common.js';
import { listSettings } from './read.js';

const PRIVATE_DNS_API_VERSION = '2024-06-01';
const STORAGE_API_VERSION = '2023-05-01';
const VAULT_API_VERSION = '2023-07-01';

interface ResourceRef { id?: string }
interface Resource extends ResourceRef { id: string; name: string }
interface Connection {
  properties?: {
    privateEndpoint?: ResourceRef;
    privateLinkServiceConnectionState?: { status?: string };
    ipAddresses?: string[];
  };
}
interface EndpointArm {
  properties?: {
    subnet?: ResourceRef;
    networkInterfaces?: ResourceRef[];
    privateLinkServiceConnections?: LinkService[];
    manualPrivateLinkServiceConnections?: LinkService[];
    customDnsConfigs?: { fqdn?: string; ipAddresses?: string[] }[];
  };
}
interface LinkService {
  properties?: { privateLinkServiceId?: string; groupIds?: string[]; privateLinkServiceConnectionState?: { status?: string } };
}
interface NicArm {
  properties?: { ipConfigurations?: { properties?: { privateIPAddress?: string; privateLinkConnectionProperties?: { groupId?: string } } }[] };
}
interface ZoneGroup {
  properties?: { privateDnsZoneConfigs?: { properties?: { privateDnsZoneId?: string } }[] };
}
interface SubnetArm {
  properties?: {
    addressPrefix?: string;
    addressPrefixes?: string[];
    delegations?: { properties?: { serviceName?: string } }[];
    networkSecurityGroup?: ResourceRef;
    routeTable?: ResourceRef;
    natGateway?: ResourceRef;
    serviceEndpoints?: { service?: string }[];
  };
}
interface VnetArm {
  properties?: {
    dhcpOptions?: { dnsServers?: string[] };
    virtualNetworkPeerings?: { properties?: { peeringState?: string; remoteVirtualNetwork?: ResourceRef } }[];
  };
}
interface DependencyArm {
  properties?: {
    publicNetworkAccess?: string;
    privateEndpointConnections?: Connection[];
    networkAcls?: NetworkAcls;
  };
}
interface NetworkAcls {
  defaultAction?: string;
  bypass?: string;
  virtualNetworkRules?: { id?: string; state?: string }[];
  ipRules?: { value?: string }[];
}

interface PrivateEndpoint {
  id: string;
  subnetId?: string;
  groupIds: string[];
  connectionState?: string;
  ips: string[];
  ipsByGroup: Record<string, string[]>;
  dnsZoneIds: string[];
}
interface DnsZone {
  zone: string;
  zoneId: string;
  linkedVnets: string[];
  linkedToIntegrationVnet: boolean;
  linkedPeeredVnets: string[];
  records: { name: string; ips: string[] }[];
}
type DependencyKind = 'storage' | 'keyvault';
type DependencyRole = 'host' | 'content' | 'deployment' | 'keyvault-reference';
interface Dependency {
  kind: DependencyKind;
  name: string;
  requirements: { role: DependencyRole; group: string }[];
}
interface NetworkTarget extends Dependency {
  id: string;
  publicNetworkAccess?: string;
  defaultAction?: string;
  networkAcls?: NetworkAcls;
  privateEndpoints: PrivateEndpoint[];
}
interface DnsExpectation {
  zone: string;
  record: string;
  outbound: boolean;
  endpointIps: string[][];
}
interface NetworkInspection {
  app: {
    id: string;
    publicNetworkAccess: string | null;
    vnetRouteAllEnabled?: boolean;
    outboundVnetRouting?: Site['properties']['outboundVnetRouting'];
    contentShareVnetRouting?: boolean;
    legacyContentOverrideVnet: boolean;
    flexRoutesAllTraffic: boolean;
    accessRestrictions: ReturnType<typeof accessRestrictions>;
    integration: Awaited<ReturnType<typeof readIntegration>>;
    privateEndpoints: PrivateEndpoint[];
  };
  targets: NetworkTarget[];
  dns: DnsZone[];
  findings: Finding[];
}

function unique(values: readonly (string | undefined)[]): string[] {
  return [...new Map(values.flatMap(value => value ? [[value.toLowerCase(), value] as const] : [])).values()];
}

function has(values: readonly string[], value: string | undefined): boolean {
  return value !== undefined && values.some(item => item.toLowerCase() === value.toLowerCase());
}

function hostname(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

function storageUriAccount(value: string | undefined): string | undefined {
  return /^([a-z0-9]{3,24})\.(?:blob|queue|table|file|dfs)\.(?:privatelink\.)?core\.(?:windows\.net|usgovcloudapi\.net|chinacloudapi\.cn)$/.exec(hostname(value) ?? '')?.[1];
}

function storageConnectionAccount(value: string | undefined): string | undefined {
  const account = connectionStorageAccount(value ?? '')?.toLowerCase();
  return validStorageAccount(account) ? account : undefined;
}

function vaultReference(value: string): string | undefined {
  const reference = /^@Microsoft\.KeyVault\(([^)]+)\)$/i.exec(value.trim())?.[1];
  if (!reference) return undefined;
  const fields = new Map(reference.split(';').map(field => {
    const [key, val] = field.split('=', 2);
    return [key.trim().toLowerCase(), val?.trim()];
  }));
  const name = fields.get('vaultname')?.toLowerCase() ??
    /^([a-z][a-z0-9-]{2,23})\.vault\.(?:azure\.net|usgovcloudapi\.net|azure\.cn)$/.exec(hostname(fields.get('secreturi')) ?? '')?.[1];
  return name && /^[a-z][a-z0-9-]{2,23}$/.test(name) ? name : undefined;
}

function dependencies(settings: Record<string, string>, deploymentUri: string | undefined): Dependency[] {
  const dependencies = new Map<string, Dependency>();
  const add = (kind: DependencyKind, name: string | undefined, role: DependencyRole, group: string) => {
    if (!name) return;
    const key = `${kind}:${name}`;
    const dependency = dependencies.get(key) ?? { kind, name, requirements: [] };
    if (!dependency.requirements.some(r => r.role === role && r.group === group)) dependency.requirements.push({ role, group });
    dependencies.set(key, dependency);
  };
  const declared = settings.AzureWebJobsStorage__accountName?.trim().toLowerCase();
  const host = storageConnectionAccount(settings.AzureWebJobsStorage) ??
    (validStorageAccount(declared) ? declared : storageUriAccount(settings.AzureWebJobsStorage__serviceUri));
  add('storage', host, 'host', 'blob');
  for (const service of ['blob', 'queue', 'table']) {
    const fromUri = storageUriAccount(settings[`AzureWebJobsStorage__${service}ServiceUri`]);
    add('storage', fromUri, 'host', service);
  }
  add('storage', storageConnectionAccount(settings.WEBSITE_CONTENTAZUREFILECONNECTIONSTRING), 'content', 'file');
  add('storage', storageUriAccount(deploymentUri), 'deployment', 'blob');
  for (const value of Object.values(settings)) add('keyvault', vaultReference(value), 'keyvault-reference', 'vault');
  return [...dependencies.values()];
}

async function readIntegration(client: AzureClient, appId: string, site: Site, apiVersion: string) {
  let subnetId = site.properties.virtualNetworkSubnetId;
  if (subnetId === undefined) {
    try {
      const swift = await client.arm<{ properties?: { subnetResourceId?: string } }>('GET', `${appId}/networkConfig/virtualNetwork`, WEB_API_VERSION);
      subnetId = swift.properties?.subnetResourceId;
    } catch (error) {
      if (!(error instanceof AzureError) || error.httpStatus !== 404) throw error;
    }
  }
  if (!subnetId) return null;
  const vnetId = subnetId.replace(/\/subnets\/[^/]+$/i, '');
  const [subnet, vnet] = await Promise.all([
    client.arm<SubnetArm>('GET', subnetId, apiVersion),
    client.arm<VnetArm>('GET', vnetId, apiVersion),
  ]);
  const p = subnet.properties;
  return {
    subnetId, vnetId,
    addressPrefixes: unique([p?.addressPrefix, ...(p?.addressPrefixes ?? [])]),
    delegations: unique((p?.delegations ?? []).map(item => item.properties?.serviceName)),
    networkSecurityGroupId: p?.networkSecurityGroup?.id,
    routeTableId: p?.routeTable?.id,
    natGatewayId: p?.natGateway?.id,
    serviceEndpoints: unique((p?.serviceEndpoints ?? []).map(item => item.service)),
    dnsServers: vnet.properties?.dhcpOptions?.dnsServers ?? [],
    peeredVnets: unique((vnet.properties?.virtualNetworkPeerings ?? []).flatMap(peer =>
      peer.properties?.peeringState === 'Connected' ? [peer.properties.remoteVirtualNetwork?.id] : [])),
  };
}

function accessRestrictions({ properties: p }: SiteConfig) {
  const project = (rules: SiteConfig['properties']['ipSecurityRestrictions']) => (rules ?? []).map(rule => ({
    name: rule.name, priority: rule.priority, action: rule.action, ipAddress: rule.ipAddress,
    tag: rule.tag, vnetSubnetResourceId: rule.vnetSubnetResourceId,
  }));
  return {
    site: project(p.ipSecurityRestrictions), siteDefaultAction: p.ipSecurityRestrictionsDefaultAction,
    scm: project(p.scmIpSecurityRestrictions), scmDefaultAction: p.scmIpSecurityRestrictionsDefaultAction,
    scmUsesSiteRules: p.scmIpSecurityRestrictionsUseMain,
  };
}

async function readEndpoints(client: AzureClient, targetId: string, connections: readonly Connection[], apiVersion: string): Promise<PrivateEndpoint[]> {
  const inbound = new Map(connections.flatMap(({ properties: p }) => {
    const id = p?.privateEndpoint?.id;
    return id ? [[id.toLowerCase(), { id, connection: p }] as const] : [];
  }));
  return Promise.all([...inbound.values()].map(async ({ id, connection }) => {
    const [endpoint, zoneGroups] = await Promise.all([
      client.arm<EndpointArm>('GET', id, apiVersion),
      armList<ZoneGroup>(client, `${id}/privateDnsZoneGroups`, apiVersion),
    ]);
    const p = endpoint.properties;
    const links = [...(p?.privateLinkServiceConnections ?? []), ...(p?.manualPrivateLinkServiceConnections ?? [])]
      .filter(link => !link.properties?.privateLinkServiceId || has([targetId], link.properties.privateLinkServiceId));
    const groupIds = unique(links.flatMap(link => link.properties?.groupIds ?? []));
    const nics = await Promise.all(unique((p?.networkInterfaces ?? []).map(nic => nic.id)).map(
      nic => client.arm<NicArm>('GET', nic, apiVersion),
    ));
    const configs = nics.flatMap(nic => nic.properties?.ipConfigurations ?? []);
    const nicIps = unique(configs.map(config => config.properties?.privateIPAddress));
    const ips = nicIps.length ? nicIps : unique([...(connection.ipAddresses ?? []), ...(p?.customDnsConfigs ?? []).flatMap(config => config.ipAddresses ?? [])]);
    const ipsByGroup = Object.fromEntries(groupIds.map(group => [group, groupIds.length === 1 ? ips :
      unique(configs.filter(config => has([group], config.properties?.privateLinkConnectionProperties?.groupId))
        .map(config => config.properties?.privateIPAddress))]));
    return {
      id, subnetId: p?.subnet?.id, groupIds, ips, ipsByGroup,
      connectionState: connection.privateLinkServiceConnectionState?.status ?? links[0]?.properties?.privateLinkServiceConnectionState?.status,
      dnsZoneIds: unique(zoneGroups.flatMap(zoneGroup => (zoneGroup.properties?.privateDnsZoneConfigs ?? []).map(config => config.properties?.privateDnsZoneId))),
    };
  }));
}

async function locateTargets(client: AzureClient, discovered: Dependency[], findings: Finding[]) {
  const vaults = discovered.filter(d => d.kind === 'keyvault');
  const [storageIds, vaultRows] = await Promise.all([
    resolveStorageIds(client, discovered.filter(d => d.kind === 'storage').map(d => d.name)),
    vaults.length
      ? queryGraph(client, `resources | where type =~ 'microsoft.keyvault/vaults' and name in~ (${vaults.map(vault => `'${vault.name}'`).join(', ')}) | project id, name`)
      : [],
  ]);
  const vaultIds = new Map(vaultRows.map(vault => [vault.name.toLowerCase(), vault.id]));
  return discovered.flatMap(dependency => {
    const id = (dependency.kind === 'storage' ? storageIds : vaultIds).get(dependency.name);
    if (id) return [{ dependency, id }];
    findings.push({ code: 'NetworkTargetNotFound', severity: 'warning', message: `${dependency.kind} ${dependency.name} was not found in Resource Graph.`, fix: 'Verify the resource exists and that the signed-in identity can read its subscription.' });
    return [];
  });
}

async function readTargets(client: AzureClient, discovered: Dependency[], apiVersion: string, findings: Finding[]): Promise<NetworkTarget[]> {
  const located = await locateTargets(client, discovered, findings);
  return Promise.all(located.map(async ({ dependency, id }) => {
    const version = dependency.kind === 'storage' ? STORAGE_API_VERSION : VAULT_API_VERSION;
    const { properties: p } = await client.arm<DependencyArm>('GET', id, version);
    return {
      ...dependency, id, publicNetworkAccess: p?.publicNetworkAccess, defaultAction: p?.networkAcls?.defaultAction,
      networkAcls: p?.networkAcls, privateEndpoints: await readEndpoints(client, id, p?.privateEndpointConnections ?? [], apiVersion),
    };
  }));
}

function publicAccessDisabled(access: string | undefined): boolean {
  return access?.toLowerCase() === 'disabled';
}

function subnetAllowed(acls: NetworkAcls | undefined, subnetId: string): boolean {
  return acls?.virtualNetworkRules?.some(rule =>
    has([subnetId], rule.id) && (!rule.state || rule.state.toLowerCase() === 'succeeded')) ?? false;
}

export async function inspectStorageFirewall(client: AzureClient, app: AppTarget, site: Site, subnetId: string): Promise<Finding[]> {
  const findings: Finding[] = [];
  const unreadable = (what: string): Finding => ({
    code: 'StorageFirewallCheckUnavailable', severity: 'warning',
    message: `Could not read ${what} to verify storage access from the target subnet.`,
    fix: 'Verify read permissions and use `network inspect` to check storage connectivity.',
  });
  const settings = await tryRead(() => listSettings(client, app));
  if (!settings) findings.push(unreadable('app settings'));
  const deploymentUri = site.properties.functionAppConfig?.deployment?.storage?.value;
  const storage = dependencies(settings?.properties ?? {}, deploymentUri)
    .filter(target => target.kind === 'storage' && target.requirements.some(r => r.role === 'host' || r.role === 'deployment'));
  const located = await tryRead(() => locateTargets(client, storage, findings));
  if (!located) return [...findings, unreadable('Resource Graph storage results')];

  const checks = await Promise.all(located.map(async ({ dependency, id }): Promise<Finding[]> => {
    const account = await tryRead(() => client.arm<DependencyArm>('GET', id, STORAGE_API_VERSION));
    if (!account?.properties) return [unreadable(`storage account ${dependency.name}`)];
    const { publicNetworkAccess, networkAcls, privateEndpointConnections } = account.properties;
    const disabled = publicAccessDisabled(publicNetworkAccess);
    if (!disabled && (networkAcls?.defaultAction?.toLowerCase() !== 'deny' || subnetAllowed(networkAcls, subnetId))) return [];
    if (privateEndpointConnections?.some(connection => connection.properties?.privateLinkServiceConnectionState?.status?.toLowerCase() === 'approved')) return [];
    return [{
      code: 'StorageBlocksSubnet', severity: 'warning',
      message: `Storage account ${dependency.name} blocks access from the target subnet.`,
      fix: `Add the Microsoft.Storage service endpoint to the subnet and a storage virtual network rule for the subnet${disabled ? ' (enable public access from selected networks first)' : ''}, or configure a private endpoint and private DNS zone. See \`network inspect\` and \`docs search storage private endpoint functions\`.`,
    }];
  }));
  return [...findings, ...checks.flat()];
}

const STORAGE_DNS_GROUPS = new Set(['blob', 'queue', 'table', 'file', 'dfs', 'web', 'blob_secondary', 'queue_secondary', 'table_secondary', 'dfs_secondary', 'web_secondary']);

function expectDns(appName: string, appEndpoints: PrivateEndpoint[], targets: NetworkTarget[]): DnsExpectation[] {
  const expected = new Map<string, DnsExpectation>();
  const add = (zone: string, record: string, outbound: boolean, endpoint: PrivateEndpoint, group: string) => {
    const key = `${zone}/${record}/${outbound}`;
    const item = expected.get(key) ?? { zone, record, outbound, endpointIps: [] };
    item.endpointIps.push(endpoint.ipsByGroup[group] ?? []);
    expected.set(key, item);
  };
  for (const endpoint of appEndpoints.filter(approved)) {
    for (const group of endpoint.groupIds) {
      if (!/^sites(?:-|$)/i.test(group)) continue;
      add('privatelink.azurewebsites.net', appName, false, endpoint, group);
      add('privatelink.azurewebsites.net', `${appName}.scm`, false, endpoint, group);
    }
  }
  for (const target of targets) {
    for (const endpoint of target.privateEndpoints.filter(approved)) {
      for (const group of endpoint.groupIds) {
        const service = group.toLowerCase();
        if (target.kind === 'keyvault' && service === 'vault') add('privatelink.vaultcore.azure.net', target.name, true, endpoint, group);
        if (target.kind === 'storage' && STORAGE_DNS_GROUPS.has(service)) {
          add(`privatelink.${service.replace(/_secondary$/, '')}.core.windows.net`, service.endsWith('_secondary') ? `${target.name}-secondary` : target.name, true, endpoint, group);
        }
      }
    }
  }
  return [...expected.values()];
}

function approved(endpoint: PrivateEndpoint): boolean {
  return endpoint.connectionState?.toLowerCase() === 'approved';
}

async function readDnsRecord(client: AzureClient, zoneId: string, name: string) {
  try {
    const record = await client.arm<{ properties?: { aRecords?: { ipv4Address?: string }[] } }>(
      'GET', `${zoneId}/A/${encodeURIComponent(name)}`, PRIVATE_DNS_API_VERSION,
    );
    return { name, ips: unique((record.properties?.aRecords ?? []).map(address => address.ipv4Address)) };
  } catch (error) {
    if (error instanceof AzureError && error.httpStatus === 404) return undefined;
    throw error;
  }
}

async function readDns(client: AzureClient, resourceIds: string[], expected: DnsExpectation[], groupZoneIds: string[], integration: NetworkInspection['app']['integration']): Promise<DnsZone[]> {
  if (!expected.length) return [];
  const subscriptions = unique(resourceIds.map(id => /^\/subscriptions\/([^/]+)\//i.exec(id)?.[1]));
  const discovered = (await Promise.all(subscriptions.map(subscription =>
    armList<Resource>(client, `/subscriptions/${subscription}/providers/Microsoft.Network/privateDnsZones`, PRIVATE_DNS_API_VERSION),
  ))).flat();
  const names = new Set(expected.map(item => item.zone));
  const relevant = unique([
    ...discovered.filter(zone => names.has(zone.name.toLowerCase())).map(zone => zone.id),
    ...groupZoneIds.filter(id => names.has(id.split('/').at(-1)?.toLowerCase() ?? '')),
  ]);
  return Promise.all(relevant.map(async zoneId => {
    const zone = zoneId.split('/').at(-1)?.toLowerCase() ?? '';
    const recordNames = unique(expected.filter(item => item.zone === zone).map(item => item.record));
    const [links, records] = await Promise.all([
      armList<{ properties?: { virtualNetwork?: ResourceRef; virtualNetworkLinkState?: string; provisioningState?: string } }>(client, `${zoneId}/virtualNetworkLinks`, PRIVATE_DNS_API_VERSION),
      Promise.all(recordNames.map(name => readDnsRecord(client, zoneId, name))),
    ]);
    const linkedVnets = unique(links.flatMap(({ properties: p }) =>
      (!p?.virtualNetworkLinkState || p.virtualNetworkLinkState === 'Completed') && (!p?.provisioningState || p.provisioningState === 'Succeeded') ? [p?.virtualNetwork?.id] : []));
    return {
      zone, zoneId, linkedVnets,
      linkedToIntegrationVnet: has(linkedVnets, integration?.vnetId),
      linkedPeeredVnets: (integration?.peeredVnets ?? []).filter(id => has(linkedVnets, id)),
      records: records.filter(record => record !== undefined),
    };
  }));
}

function dnsFindings(expected: DnsExpectation[], dns: DnsZone[], integrated: boolean): Finding[] {
  return expected.flatMap(({ zone, record, outbound, endpointIps }) => {
    const findings: Finding[] = [];
    const candidates = dns.filter(d => d.zone === zone);
    const fqdn = `${record}.${zone}`;
    if (!candidates.length) return [{ code: 'PrivateDnsZoneMissing', severity: 'warning', message: `No Azure Private DNS zone was found for ${fqdn}.`, fix: 'Verify the private DNS zone or equivalent custom DNS is available to the calling network.' }];
    const direct = candidates.filter(d => d.linkedToIntegrationVnet);
    if (outbound && integrated && !direct.length) {
      const peer = candidates.some(d => d.linkedPeeredVnets.length);
      findings.push({
        code: 'PrivateDnsZoneNotLinked', severity: 'warning',
        message: `${zone} is not linked to the integration VNet.${peer ? ' A peered VNet is linked, but peering alone does not provide private DNS resolution.' : ''}`,
        fix: 'Link the integration VNet, or verify its DNS servers forward to a resolver in a linked VNet.',
      });
    }
    const applicable = outbound && direct.length ? direct : candidates;
    const expectedIps = unique(endpointIps.flat());
    const observed = applicable.flatMap(item => item.records.filter(r => has([record], r.name) && r.ips.length));
    if (!observed.length) {
      findings.push({ code: 'PrivateDnsRecordMissing', severity: 'warning', message: `No A record was found for ${fqdn} in the applicable zones.`, fix: 'Check the private endpoint DNS zone group or add the appropriate private A record through your DNS configuration.' });
    } else if (expectedIps.length && !observed.some(r => r.ips.some(ip => has(expectedIps, ip))
      && (endpointIps.some(ips => !ips.length) || r.ips.every(ip => has(expectedIps, ip))))) {
      findings.push({ code: 'PrivateDnsAddressMismatch', severity: 'warning', message: `A record addresses for ${fqdn} (${unique(observed.flatMap(r => r.ips)).join(', ')}) do not match the endpoint NIC addresses (${expectedIps.join(', ')}).`, fix: 'Verify the intended endpoint and reconcile the A record with its NIC addresses.' });
    }
    return findings;
  });
}

function dependencyFindings(app: NetworkInspection['app'], targets: NetworkTarget[]): Finding[] {
  const findings: Finding[] = [];
  for (const target of targets) {
    const disabled = publicAccessDisabled(target.publicNetworkAccess);
    const restricted = disabled || target.defaultAction?.toLowerCase() === 'deny';
    if (!restricted) continue;
    const integration = app.integration;
    if (!integration) findings.push({ code: 'PrivateDependencyWithoutIntegration', severity: 'warning', message: `${target.kind} ${target.name} restricts public access, but the app has no VNet integration.`, fix: 'Verify the app has a permitted route, such as VNet integration to a network that can reach the private endpoint.' });
    const subnetRule = !disabled && integration && subnetAllowed(target.networkAcls, integration.subnetId);
    const serviceEndpoint = subnetRule && integration.serviceEndpoints.some(service => target.kind === 'storage'
      ? /^Microsoft\.Storage(?:\.Global)?$/i.test(service)
      : /^Microsoft\.KeyVault$/i.test(service));
    const groups = unique(target.privateEndpoints.filter(approved).flatMap(endpoint => endpoint.groupIds));
    if (!serviceEndpoint) {
      for (const group of unique(target.requirements.map(requirement => requirement.group))) {
        if (has(groups, group)) continue;
        findings.push({
          code: target.kind === 'storage' ? 'StoragePrivateEndpointMissing' : 'KeyVaultPrivateEndpointMissing',
          severity: 'warning', message: `${target.name} restricts public access and has no approved ${group} private endpoint.`,
          fix: 'Verify the required service has a reachable private endpoint or an allowed public-endpoint route where public access is enabled.',
        });
      }
    }
    if (target.kind === 'storage' && target.requirements.some(r => r.role === 'host') && !serviceEndpoint) {
      const conditional = ['queue', 'table'].filter(group => !has(groups, group) && !target.requirements.some(r => r.group === group));
      if (conditional.length) findings.push({ code: 'HostStorageSubservices', severity: 'info', message: `${target.name} has no approved private endpoint for ${conditional.join(' or ')}. These services may be required by triggers or extensions.`, fix: 'Check the deployed functions and extensions before adding endpoints.' });
    }
    if (target.requirements.some(r => r.role === 'content') && !app.contentShareVnetRouting && !app.legacyContentOverrideVnet) {
      findings.push({ code: 'ContentShareVnetRouting', severity: 'warning', message: `The Azure Files content share in ${target.name} is restricted, but content share traffic is not configured to use the VNet.`, fix: 'Verify outboundVnetRouting.contentShareTraffic (or allTraffic) and the legacy vnetContentShareEnabled / WEBSITE_CONTENTOVERRIDEVNET settings.' });
    }
    if (target.requirements.some(r => r.role === 'deployment') && (!integration || (!serviceEndpoint && !has(groups, 'blob')))) {
      findings.push({ code: 'FlexDeploymentStorageReachability', severity: 'warning', message: `Flex deployment storage ${target.name} may be unreachable.`, fix: 'Verify integrated VNet access to the deployment blob endpoint, private DNS or service endpoint rules, and deployment identity permissions.' });
    }
  }
  return findings;
}

export async function inspectNetwork(client: AzureClient, args: ParsedArgs, apiVersion: string): Promise<CommandResult> {
  const target = await appTarget(client, args, EXIT.precheck);
  let site: Site;
  try {
    site = await client.arm<Site>('GET', target.id, WEB_API_VERSION);
  } catch (error) {
    if (error instanceof AzureError && [401, 404].includes(error.httpStatus)) {
      throw new ToolError(EXIT.precheck, `Could not read ${target.label}: ${error.httpStatus}.`, { next: ['Verify Azure login and that the Function App or slot exists.'] });
    }
    throw error;
  }
  const findings: Finding[] = [];
  const [config, settings, integration, appEndpoints] = await Promise.all([
    client.arm<SiteConfig>('GET', `${target.id}/config/web`, WEB_API_VERSION),
    listSettings(client, target).then(result => result.properties ?? {}),
    readIntegration(client, target.id, site, apiVersion),
    armList<Connection>(client, `${target.id}/privateEndpointConnections`, WEB_API_VERSION)
      .then(connections => readEndpoints(client, target.id, connections, apiVersion)),
  ]);
  const p = site.properties;
  const deploymentUri = p.functionAppConfig?.deployment?.storage?.value;
  const targets = await readTargets(client, dependencies(settings, deploymentUri), apiVersion, findings);
  if (settings.AzureWebJobsStorage && !storageConnectionAccount(settings.AzureWebJobsStorage)) {
    findings.push({ code: 'HostStorageNotResolved', severity: 'info', message: 'The host storage connection setting does not expose a storage account name.', fix: 'Verify the account behind the connection without reading or printing the secret.' });
  }
  const app: NetworkInspection['app'] = {
    id: target.id, publicNetworkAccess: p.publicNetworkAccess ?? null,
    vnetRouteAllEnabled: p.vnetRouteAllEnabled ?? config.properties.vnetRouteAllEnabled ??
      (settings.WEBSITE_VNET_ROUTE_ALL === undefined ? undefined : /^(1|true)$/i.test(settings.WEBSITE_VNET_ROUTE_ALL)),
    outboundVnetRouting: p.outboundVnetRouting,
    contentShareVnetRouting: p.outboundVnetRouting?.allTraffic || (p.outboundVnetRouting?.contentShareTraffic ?? p.vnetContentShareEnabled),
    legacyContentOverrideVnet: /^(1|true)$/i.test(settings.WEBSITE_CONTENTOVERRIDEVNET ?? ''),
    flexRoutesAllTraffic: Boolean(p.functionAppConfig && integration),
    accessRestrictions: accessRestrictions(config), integration, privateEndpoints: appEndpoints,
  };
  const allEndpoints = [...appEndpoints, ...targets.flatMap(item => item.privateEndpoints)];
  const records = expectDns(target.slot ? `${target.name}-${target.slot}` : target.name, appEndpoints, targets);
  const dns = await readDns(client,
    [target.id, ...(integration ? [integration.subnetId] : []), ...targets.map(item => item.id), ...allEndpoints.map(item => item.id)],
    records, allEndpoints.flatMap(item => item.dnsZoneIds), integration);
  for (const endpoint of allEndpoints) {
    if (!approved(endpoint)) findings.push({ code: 'PrivateEndpointNotApproved', severity: 'warning', message: `Private endpoint ${endpoint.id} is not confirmed approved (${endpoint.connectionState ?? 'unknown'}).`, fix: 'Verify the private endpoint connection state on the target resource.' });
    else if (!endpoint.ips.length) findings.push({ code: 'PrivateEndpointAddressUnknown', severity: 'warning', message: `No private IP was found for ${endpoint.id}.`, fix: 'Verify the endpoint NIC IP configuration before checking private DNS.' });
  }
  findings.push(...dependencyFindings(app, targets), ...dnsFindings(records, dns, Boolean(integration)));
  const data: NetworkInspection = { app, targets, dns, findings };
  return {
    summary: `${target.label}: ${integration ? 'VNet integrated' : 'no VNet integration'}, ${allEndpoints.length} private endpoint(s), ${dns.length} relevant DNS zone(s), ${findings.length} finding(s).`,
    data, findings,
    next: ['Use `docs get networking/diagnose-connectivity-r0` for follow-up. ARM configuration does not prove DNS resolution or connectivity from a caller.'],
  };
}
