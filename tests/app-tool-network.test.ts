import { describe, expect, it } from 'vitest';
import { runCli } from '../src/tools/app/cli.js';
import { EXIT } from '../src/tools/app/output.js';
import { APP_ID, SUB, deps, envelope, fakeFetch, on, type Call, type Route } from './helpers/fake-azure.js';

const VNET = `/subscriptions/${SUB}/resourceGroups/net/providers/Microsoft.Network/virtualNetworks/vnet`;
const SUBNET = `${VNET}/subnets/integration`;
const STORAGE = `/subscriptions/${SUB}/resourceGroups/data/providers/Microsoft.Storage/storageAccounts/stfunc`;
const PE = `/subscriptions/${SUB}/resourceGroups/net/providers/Microsoft.Network/privateEndpoints/storage-blob`;
const NIC = `/subscriptions/${SUB}/resourceGroups/net/providers/Microsoft.Network/networkInterfaces/storage-nic`;
const ZONE = `/subscriptions/${SUB}/resourceGroups/dns/providers/Microsoft.Network/privateDnsZones/privatelink.blob.core.windows.net`;
const ZONES = `/subscriptions/${SUB}/providers/Microsoft.Network/privateDnsZones`;
const PRIVATE_CONNECTION = { properties: { privateEndpoint: { id: PE }, privateLinkServiceConnectionState: { status: 'Approved' } } };
const VAULT = `/subscriptions/${SUB}/resourceGroups/data/providers/Microsoft.KeyVault/vaults/kvfunc`;

function appRoutes(settings: Record<string, string>, integrated = true, deployment?: string): Route[] {
  return [
    on('GET', `${APP_ID}?`, { id: APP_ID, properties: {
      virtualNetworkSubnetId: integrated ? SUBNET : null,
      functionAppConfig: deployment ? { deployment: { storage: { value: deployment } } } : undefined,
    } }),
    on('GET', `${APP_ID}/config/web?`, { properties: { vnetRouteAllEnabled: true } }),
    on('POST', `${APP_ID}/config/appsettings/list?`, { properties: settings }),
    on('GET', `${APP_ID}/privateEndpointConnections?`, { value: [] }),
    on('GET', `${SUBNET}?`, { properties: { addressPrefix: '10.0.0.0/26', delegations: [{ properties: { serviceName: 'Microsoft.Web/serverFarms' } }] } }),
    on('GET', `${VNET}?`, { properties: {} }),
  ];
}

function storageRoutes(): Route[] {
  return [
    on('POST', '/providers/Microsoft.ResourceGraph/resources?', { data: [{ id: STORAGE, name: 'stfunc' }] }),
    on('GET', `${STORAGE}?`, { properties: { publicNetworkAccess: 'Disabled', networkAcls: { defaultAction: 'Deny' }, privateEndpointConnections: [PRIVATE_CONNECTION] } }),
    on('GET', `${PE}?`, { properties: {
      subnet: { id: `${VNET}/subnets/endpoints` },
      networkInterfaces: [{ id: NIC }],
      manualPrivateLinkServiceConnections: [{ properties: { privateLinkServiceId: STORAGE, groupIds: ['blob'] } }],
    } }),
    on('GET', `${NIC}?`, { properties: { ipConfigurations: [{ properties: { privateIPAddress: '10.0.1.4', privateLinkConnectionProperties: { groupId: 'blob' } } }] } }),
    on('GET', `${PE}/privateDnsZoneGroups?`, { value: [] }),
  ];
}

async function inspect(routes: Route[], calls: Call[] = []) {
  return runCli(['network', 'inspect', '--app', APP_ID], deps(fakeFetch(routes, calls)));
}

describe('network inspect', () => {
  it('correlates NIC addresses with a subscription-wide DNS zone without leaking settings or making writes', async () => {
    const calls: Call[] = [];
    const result = await inspect([
      ...appRoutes({ AzureWebJobsStorage: 'AccountName=stfunc;AccountKey=never-print-this' }),
      ...storageRoutes(),
      on('GET', `${ZONES}?api-version=2024-06-01`, { value: [{ id: ZONE, name: 'privatelink.blob.core.windows.net' }] }),
      on('GET', `${ZONE}/virtualNetworkLinks?`, { value: [{ properties: { virtualNetwork: { id: VNET.toUpperCase() } } }] }),
      on('GET', `${ZONE}/A/stfunc?`, { properties: { aRecords: [{ ipv4Address: '10.0.1.4' }] } }),
    ], calls);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(envelope(result.output)).toMatchObject({
      findings: [{ code: 'HostStorageSubservices', severity: 'info' }],
      data: {
        app: { id: APP_ID, integration: { subnetId: SUBNET, vnetId: VNET, addressPrefixes: ['10.0.0.0/26'], delegations: ['Microsoft.Web/serverFarms'] } },
        targets: [{ id: STORAGE, kind: 'storage', privateEndpoints: [{ id: PE, groupIds: ['blob'], connectionState: 'Approved', ips: ['10.0.1.4'] }] }],
        dns: [{ zoneId: ZONE, linkedToIntegrationVnet: true, records: [{ name: 'stfunc', ips: ['10.0.1.4'] }] }],
      },
    });
    expect(JSON.stringify(result.output)).not.toContain('never-print-this');
    expect(calls.filter(call => call.method !== 'GET').map(call => new URL(call.url).pathname).sort())
      .toEqual([`${APP_ID}/config/appsettings/list`, '/providers/Microsoft.ResourceGraph/resources'].sort());
  });

  it('flags missing integration, DNS zone and service endpoint for separately configured storage services', async () => {
    const result = await inspect([
      ...appRoutes({ AzureWebJobsStorage__blobServiceUri: 'https://stfunc.blob.core.windows.net', AzureWebJobsStorage__queueServiceUri: 'https://stfunc.queue.core.windows.net' }, false, 'https://stfunc.blob.core.windows.net/packages?sig=never-print-this'),
      ...storageRoutes(),
      on('GET', `${ZONES}?`, { value: [] }),
    ]);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(envelope(result.output).findings.map(f => f.code)).toEqual(expect.arrayContaining([
      'PrivateDependencyWithoutIntegration', 'PrivateDnsZoneMissing', 'StoragePrivateEndpointMissing', 'FlexDeploymentStorageReachability',
    ]));
    expect(JSON.stringify(result.output)).not.toContain('never-print-this');
  });

  it('flags an unlinked zone and a mismatched record when the intended VNet is known', async () => {
    const result = await inspect([
      ...appRoutes({ AzureWebJobsStorage__accountName: 'stfunc' }),
      ...storageRoutes(),
      on('GET', `${ZONES}?`, { value: [{ id: ZONE, name: 'privatelink.blob.core.windows.net' }] }),
      on('GET', `${ZONE}/virtualNetworkLinks?`, { value: [] }),
      on('GET', `${ZONE}/A/stfunc?`, { properties: { aRecords: [{ ipv4Address: '10.0.1.5' }] } }),
    ]);
    expect(envelope(result.output).findings.map(f => f.code)).toEqual(expect.arrayContaining(['PrivateDnsZoneNotLinked', 'PrivateDnsAddressMismatch']));
  });

  it('does not turn denied DNS reads into a missing-zone diagnosis', async () => {
    const result = await inspect([
      ...appRoutes({ AzureWebJobsStorage__accountName: 'stfunc' }),
      ...storageRoutes(),
      on('GET', `${ZONES}?`, { error: { code: 'AuthorizationFailed' } }, 403),
    ]);
    expect(result.exitCode).toBe(EXIT.azure);
    expect(envelope(result.output).findings.map(f => f.code)).not.toContain('PrivateDnsZoneMissing');
  });

  it('distinguishes inbound app and SCM DNS from outbound Key Vault and content routing', async () => {
    const appZone = `${ZONE.slice(0, ZONE.lastIndexOf('/') + 1)}privatelink.azurewebsites.net`;
    const result = await inspect([
      on('GET', `${APP_ID}/privateEndpointConnections?`, { value: [PRIVATE_CONNECTION] }),
      ...appRoutes({
        WEBSITE_CONTENTAZUREFILECONNECTIONSTRING: 'AccountName=stfunc;AccountKey=never-print-this',
        SAMPLE: '@Microsoft.KeyVault(SecretUri=https://kvfunc.vault.azure.net/secrets/never-print-this)',
      }),
      call => call.url.includes('/providers/Microsoft.ResourceGraph/resources?')
        ? { status: 200, body: { data: JSON.stringify(call.body).includes('microsoft.keyvault/vaults')
          ? [{ id: VAULT, name: 'kvfunc' }] : [{ id: STORAGE, name: 'stfunc' }] } } : undefined,
      on('GET', `${VAULT}?`, { properties: { publicNetworkAccess: 'Disabled', privateEndpointConnections: [] } }),
      on('GET', `${STORAGE}?`, { properties: { publicNetworkAccess: 'Disabled' } }),
      on('GET', `${PE}?`, { properties: { privateLinkServiceConnections: [{ properties: { privateLinkServiceId: APP_ID, groupIds: ['sites'] } }] } }),
      on('GET', `${PE}/privateDnsZoneGroups?`, { value: [{ properties: { privateDnsZoneConfigs: [{ properties: { privateDnsZoneId: appZone } }] } }] }),
      on('GET', `${ZONES}?`, { value: [] }),
      on('GET', `${appZone}/virtualNetworkLinks?`, { value: [] }),
      on('GET', `${appZone}/A/func-demo?`, { properties: { aRecords: [{ ipv4Address: '10.0.1.4' }] } }),
    ]);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(envelope(result.output).data).toMatchObject({
      app: { privateEndpoints: [{ groupIds: ['sites'] }] },
      targets: [{ id: STORAGE, requirements: [{ role: 'content', group: 'file' }] }, { id: VAULT, kind: 'keyvault' }],
      dns: [{ zoneId: appZone, linkedToIntegrationVnet: false }],
    });
    const codes = envelope(result.output).findings.map(f => f.code);
    expect(codes).toEqual(expect.arrayContaining(['PrivateDnsRecordMissing', 'ContentShareVnetRouting', 'KeyVaultPrivateEndpointMissing']));
    expect(codes).not.toContain('PrivateDnsZoneNotLinked');
    expect(JSON.stringify(result.output)).not.toContain('never-print-this');
  });

  it('uses the read command exit codes for missing flags and an app that does not exist', async () => {
    const noFlags = await runCli(['network', 'inspect'], deps(fakeFetch([])));
    const notFound = await runCli(['network', 'inspect', '--app', 'not-found'], deps(fakeFetch([
      on('POST', '/providers/Microsoft.ResourceGraph/resources?', { data: [] }),
    ])));
    expect(noFlags.exitCode).toBe(EXIT.usage);
    expect(notFound.exitCode).toBe(EXIT.precheck);
  });
});
