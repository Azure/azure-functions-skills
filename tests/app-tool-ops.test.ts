import { afterEach, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listFlag, parseArgs } from '../src/tools/app/args.js';
import { runCli } from '../src/tools/app/cli.js';
import { findFreePrefix } from '../src/tools/app/commands/network.js';
import { EXIT } from '../src/tools/app/output.js';
import { createTempDir, removeDir } from './helpers/fs.js';
import { APP_ID, SUB, deps, envelope, fakeFetch, on, response, sequence, type Call } from './helpers/fake-azure.js';

const TEMP_DIRS: string[] = [];
afterEach(() => {
  while (TEMP_DIRS.length) removeDir(TEMP_DIRS.pop() as string);
});

function referencesWithIndex(): string {
  const dir = createTempDir('app-tool-ops-');
  TEMP_DIRS.push(dir);
  writeFileSync(
    join(dir, 'api-index.json'),
    JSON.stringify({
      schemaVersion: 1,
      sources: [],
      operations: [
        { id: 'WebApps_Get', method: 'GET', path: '/subscriptions/{subscriptionId}/resourceGroups/{resourceGroupName}/providers/Microsoft.Web/sites/{name}', apiVersion: '2024-11-01', summary: 'Get app' },
        { id: 'WebApps_ListApplicationSettings', method: 'POST', path: '/subscriptions/{subscriptionId}/resourceGroups/{resourceGroupName}/providers/Microsoft.Web/sites/{name}/config/appsettings/list', apiVersion: '2024-11-01', summary: 'List settings' },
      ],
    }),
  );
  return dir;
}

const VNET_ID = `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Network/virtualNetworks/vnet-demo`;
const SUBNET_ID = `${VNET_ID}/subnets/snet-func`;
const FLEX_SITE = { id: APP_ID, name: 'func-demo', location: 'japaneast', properties: { functionAppConfig: { runtime: { name: 'python' } }, virtualNetworkSubnetId: null } };

describe('app inspect', () => {
  it('reports the region, SKU, OS, runtime, and slot names in one overview', async () => {
    const plan = `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Web/serverfarms/plan`;
    const routes = [
      on('GET', `${APP_ID}?`, { ...FLEX_SITE, kind: 'functionapp,linux', properties: { state: 'Running', serverFarmId: plan } }),
      on('GET', '/plan?', { name: 'plan', sku: { name: 'EP1', tier: 'ElasticPremium' } }),
      on('GET', `${APP_ID}/config/web`, { properties: { linuxFxVersion: 'Python|3.12' } }),
      on('POST', `${APP_ID}/config/appsettings/list`, { properties: { AzureWebJobsStorage__accountName: 'storage' } }),
      on('GET', `${APP_ID}/slots?`, { value: [{ name: 'func-demo/staging' }, { name: 'preview' }] }),
    ];
    const result = envelope((await runCli(['app', 'inspect', '--app', APP_ID], deps(fakeFetch(routes)))).output);
    expect(result.data).toMatchObject({ location: 'japaneast', os: 'Linux', slots: ['staging', 'preview'] });
    expect(result.summary).toContain('func-demo in japaneast: Premium (EP1), Linux, python 3.12, Running, 2 slot(s)');
  });

  it.each(['flex', 'slot', 'unreadable'] as const)('handles %s slot discovery without failing the overview', async mode => {
    const id = mode === 'slot' ? `${APP_ID}/slots/staging` : APP_ID;
    const calls: Call[] = [];
    const routes = [
      on('GET', `${id}?`, mode === 'flex' ? FLEX_SITE : { ...FLEX_SITE, properties: {} }),
      on('GET', `${id}/config/web`, { properties: {} }),
      on('POST', `${id}/config/appsettings/list`, { properties: {} }),
      on('GET', `${id}/slots?`, {}, 403),
    ];
    const result = await runCli(['app', 'inspect', '--app', id], deps(fakeFetch(routes, calls)));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(envelope(result.output).data).toMatchObject({ slots: [] });
    expect(calls.some(call => call.url.includes(`${id}/slots?`))).toBe(mode === 'unreadable');
    expect(envelope(result.output).data).not.toHaveProperty('storageKeys');
  });

  it('checks both keys once per storage account and never returns keys or ARM errors', async () => {
    const accounts = `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Storage/storageAccounts`;
    const calls: Call[] = [];
    const current1 = 'fixture-current-one==';
    const current2 = 'fixture-current-two==';
    const stale = 'fixture-stale-value==';
    const connect = (account: string, key: string): string => `DefaultEndpointsProtocol=https;AccountName=${account};AccountKey=${key};EndpointSuffix=core.windows.net`;
    const routes = [
      on('GET', `${APP_ID}?`, FLEX_SITE),
      on('GET', `${APP_ID}/config/web`, { properties: {} }),
      on('POST', `${APP_ID}/config/appsettings/list`, { properties: {
        AzureWebJobsStorage: connect('existing', current1),
        CUSTOM_CURRENT: `accountkey=${current2}; accountname=existing`,
        DEPLOYMENT_STORAGE_CONNECTION_STRING: connect('existing', stale),
        WEBSITE_CONTENTAZUREFILECONNECTIONSTRING: connect('existing', stale),
        CUSTOM_MISSING: connect('missing', stale),
        CUSTOM_FORBIDDEN: connect('forbidden', stale),
        NOT_A_CONNECTION: 'UseDevelopmentStorage=true',
      } }),
      on('POST', 'ResourceGraph', { data: ['existing', 'forbidden'].map(name => ({ name, id: `${accounts}/${name}` })) }),
      on('POST', `${accounts}/existing/listKeys`, { keys: [{ keyName: 'key1', value: current1 }, { keyName: 'key2', value: current2 }] }),
      on('POST', `${accounts}/forbidden/listKeys`, { error: { code: 'Forbidden', message: stale } }, 403),
    ];
    const result = await runCli(['app', 'inspect', '--app', APP_ID], deps(fakeFetch(routes, calls)));
    expect(result.exitCode).toBe(EXIT.ok);
    const out = envelope(result.output);
    expect(JSON.stringify(out)).not.toMatch(/fixture-(?:current|stale)/);
    expect(out.data).toHaveProperty('storageKeys', [
      { setting: 'AzureWebJobsStorage', account: 'existing', status: 'current' },
      { setting: 'CUSTOM_CURRENT', account: 'existing', status: 'current' },
      { setting: 'DEPLOYMENT_STORAGE_CONNECTION_STRING', account: 'existing', status: 'stale-key' },
      { setting: 'WEBSITE_CONTENTAZUREFILECONNECTIONSTRING', account: 'existing', status: 'stale-key' },
      { setting: 'CUSTOM_MISSING', account: 'missing', status: 'account-not-found' },
      { setting: 'CUSTOM_FORBIDDEN', account: 'forbidden', status: 'unreadable' },
    ]);
    expect(out.findings.filter(item => item.code === 'StorageKeyStale')).toHaveLength(2);
    expect(out.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'StorageAccountNotFound', severity: 'error' }),
      expect.objectContaining({ code: 'StorageKeyUnreadable', severity: 'info' }),
    ]));
    const graph = calls.filter(call => call.url.includes('ResourceGraph'));
    expect(graph).toHaveLength(1);
    expect(JSON.stringify(graph[0].body)).not.toMatch(/fixture-(?:current|stale)/);
    const keys = calls.filter(call => call.method === 'POST' && call.url.includes('/listKeys'));
    expect(keys).toHaveLength(2);
    expect(keys.every(call => call.url.endsWith('/listKeys?api-version=2023-05-01'))).toBe(true);
  });
});

describe('args', () => {
  it('keeps every value of a repeated flag', () => {
    expect(listFlag(parseArgs(['--query', 'a=1', '--query', 'b=2']), 'query')).toEqual(['a=1', 'b=2']);
  });
});

describe('rest', () => {
  it('fills api-version from the index and redacts secret fields', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch([on('GET', '/sites/func-demo', { name: 'func-demo', properties: { publishingPassword: 'p@ss', state: 'Running' } })], calls);
    const result = await runCli(['rest', 'GET', APP_ID], deps(fetch, { referencesDir: referencesWithIndex() }));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls[0].url).toBe(`https://management.azure.com${APP_ID}?api-version=2024-11-01`);
    expect(JSON.stringify(result.output)).not.toContain('p@ss');
    expect(JSON.stringify(result.output)).toContain('Running');
  });

  it('returns the plan with exit 5 for an unapproved write and warns about collection replacement', async () => {
    const calls: Call[] = [];
    const result = await runCli(['rest', 'PUT', `${APP_ID}/config/appsettings`, '--api-version', '2024-11-01', '--body-file', 'body.json'], deps(fakeFetch([], calls), { readInput: async () => '{"properties":{"A":"1"}}' }));
    expect(result.exitCode).toBe(EXIT.approval);
    expect(calls).toHaveLength(0);
    expect(envelope(result.output).findings.map(finding => finding.code)).toContain('ReplacesCollection');
  });

  it('rejects hosts outside the allowlist', async () => {
    const result = await runCli(['rest', 'GET', 'https://example.com/x'], deps(fakeFetch([])));
    expect(result.exitCode).toBe(EXIT.usage);
  });

  it('never resends a write whose outcome is unknown', async () => {
    const calls: Call[] = [];
    const fetch = async (url: string, init: { method: string; body?: string | Uint8Array }): Promise<never> => {
      calls.push({ method: init.method, url });
      throw new Error('socket hang up');
    };
    const result = await runCli(['rest', 'POST', `${APP_ID}/restart`, '--api-version', '2024-11-01', '--approve'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.azure);
    expect(calls).toHaveLength(1);
    expect(envelope(result.output).findings.map(finding => finding.code)).toContain('OutcomeUnknown');
  });

  it('polls a long-running write until it finishes', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch(
      [
        on('PUT', '/subnets/snet-func', { name: 'snet-func' }, 201, { 'azure-asyncoperation': 'https://management.azure.com/op/1?api-version=2024-05-01' }),
        sequence('GET', '/op/1', [{ status: 200, body: { status: 'InProgress' } }, { status: 200, body: { status: 'Succeeded' } }]),
      ],
      calls,
    );
    const result = await runCli(['rest', 'PUT', SUBNET_ID, '--api-version', '2024-05-01', '--body-file', '-', '--approve'], deps(fetch, { readInput: async () => '{"properties":{"addressPrefix":"10.0.1.0/27"}}' }));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls.filter(call => call.method === 'PUT')).toHaveLength(1);
    expect(calls[0].body).toEqual({ properties: { addressPrefix: '10.0.1.0/27' } });
    expect(envelope(result.output).data).toMatchObject({ operationStatus: 'Succeeded' });
  });

  it.each([201, 202])('polls an ARM %i provisioning state without headers to terminal failure', async status => {
    const calls: Call[] = [];
    const fetch = fakeFetch([
      on('PUT', SUBNET_ID, { properties: { provisioningState: 'Creating' } }, status),
      sequence('GET', SUBNET_ID, [
        { status: 200, body: { properties: { provisioningState: 'Updating' } } },
        { status: 200, body: { properties: { provisioningState: 'Failed' } } },
      ]),
    ], calls);
    const result = await runCli(['rest', 'PUT', SUBNET_ID, '--api-version', '2024-05-01', '--approve'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.azure);
    expect(envelope(result.output).summary).toContain('finished with status Failed');
    expect(calls.map(call => call.method)).toEqual(['PUT', 'GET', 'GET']);
    expect(calls[1].url).toBe(calls[0].url);
  });

  it('keeps polling a 201 Location response while provisioning is pending', async () => {
    const fetch = fakeFetch([
      on('PUT', SUBNET_ID, { properties: { provisioningState: 'Creating' } }, 201, { location: 'https://management.azure.com/op/2' }),
      sequence('GET', '/op/2', [
        { status: 200, body: { properties: { provisioningState: 'Updating' } } },
        { status: 200, body: { properties: { provisioningState: 'Succeeded' } } },
      ]),
    ]);
    const result = await runCli(['rest', 'PUT', SUBNET_ID, '--api-version', '2024-05-01', '--approve'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(envelope(result.output).data).toMatchObject({ operationStatus: 'Succeeded', body: { properties: { provisioningState: 'Succeeded' } } });
  });

  it('reports an ARM Location operation status instead of treating HTTP 200 as success', async () => {
    const fetch = fakeFetch([
      on('PUT', SUBNET_ID, {}, 201, { location: 'https://management.azure.com/op/3' }),
      sequence('GET', '/op/3', [
        { status: 200, body: { status: 'InProgress' } },
        { status: 200, body: { status: 'Canceled' } },
      ]),
    ]);
    const result = await runCli(['rest', 'PUT', SUBNET_ID, '--api-version', '2024-05-01', '--approve'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.azure);
    expect(envelope(result.output).summary).toContain('finished with status Canceled');
  });

  it('treats list POSTs as reads and keeps only key names', async () => {
    const fetch = fakeFetch([on('POST', '/host/default/listkeys', { masterKey: 'mk-secret', functionKeys: { default: 'fk-secret' } })]);
    const result = await runCli(['rest', 'POST', `${APP_ID}/host/default/listkeys`, '--api-version', '2024-11-01'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.ok);
    const text = JSON.stringify(result.output);
    expect(text).not.toContain('mk-secret');
    expect(text).not.toContain('fk-secret');
    expect(text).toContain('default');
  });
});

describe('rest batch', () => {
  const PE_ID = `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Network/privateEndpoints/pe-func`;
  const steps = JSON.stringify([
    { method: 'PUT', path: SUBNET_ID, apiVersion: '2024-05-01', body: { properties: { addressPrefix: '10.0.2.0/27' } } },
    { method: 'PUT', path: PE_ID, apiVersion: '2024-05-01', body: { location: 'japaneast' } },
    { method: 'PATCH', path: APP_ID, apiVersion: '2024-11-01', body: { properties: { publicNetworkAccess: 'Disabled' } } },
  ]);

  it('shows one plan for every write and sends nothing without approval', async () => {
    const calls: Call[] = [];
    const result = await runCli(['rest', 'batch', '--file', 'steps.json'], deps(fakeFetch([], calls), { readInput: async () => steps }));
    expect(result.exitCode).toBe(EXIT.approval);
    expect(calls).toHaveLength(0);
    const plan = envelope(result.output).data as { steps: { method: string; url: string }[] };
    expect(plan.steps.map(step => step.method)).toEqual(['PUT', 'PUT', 'PATCH']);
  });

  it('runs the approved steps in order, waiting for each long-running write', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch([
      on('PUT', '/subnets/snet-func', {}, 201, { 'azure-asyncoperation': 'https://management.azure.com/op/s?api-version=2024-05-01' }),
      on('GET', '/op/s', { status: 'Succeeded' }),
      on('PUT', '/privateEndpoints/pe-func', { properties: { provisioningState: 'Succeeded' } }),
      on('PATCH', '/sites/func-demo', { properties: { publicNetworkAccess: 'Disabled' } }),
    ], calls);
    const result = await runCli(['rest', 'batch', '--file', '-', '--approve'], deps(fetch, { readInput: async () => steps }));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls.map(call => `${call.method} ${call.url.split('?')[0].split('/').pop()}`)).toEqual(['PUT snet-func', 'GET s', 'PUT pe-func', 'PATCH func-demo']);
    expect(calls[0].url).toContain('api-version=2024-05-01');
    expect(envelope(result.output).summary).toContain('3 of 3 steps succeeded');
  });

  it('stops at the first failed step and lists what ran and what did not', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch([
      on('PUT', '/subnets/snet-func', {}),
      on('PUT', '/privateEndpoints/pe-func', { error: { code: 'InvalidSubnet', message: 'subnet has delegation' } }, 400),
    ], calls);
    const result = await runCli(['rest', 'batch', '--file', '-', '--approve'], deps(fetch, { readInput: async () => steps }));
    expect(result.exitCode).toBe(EXIT.azure);
    expect(calls.map(call => call.method)).toEqual(['PUT', 'PUT']);
    const out = envelope(result.output);
    expect(out.summary).toContain('step 2 of 3');
    expect(out.data).toMatchObject({ completed: [{ method: 'PUT' }], failed: { method: 'PUT', error: expect.stringContaining('InvalidSubnet') }, notRun: [{ method: 'PATCH' }] });
  });

  it('reports a still-running write as pending, not completed, and stops there', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch([
      on('PUT', '/subnets/snet-func', {}, 201, { 'azure-asyncoperation': 'https://management.azure.com/op/s?api-version=2024-05-01' }),
      on('GET', '/op/s', { status: 'InProgress' }),
    ], calls);
    const result = await runCli(['rest', 'batch', '--file', '-', '--approve', '--wait', '1'], deps(fetch, { readInput: async () => steps }));
    expect(calls.filter(call => call.method !== 'GET')).toHaveLength(1);
    const out = envelope(result.output);
    expect(out.data).toMatchObject({ completed: [], pending: { method: 'PUT' }, notRun: [{ method: 'PUT' }, { method: 'PATCH' }] });
    expect(out.next.join(' ')).toContain('Succeeded');
  });

  it('does not tell the caller to resend a step whose outcome is unknown', async () => {
    const calls: Call[] = [];
    const fetch = async (url: string, init: { method: string; body?: string | Uint8Array }) => {
      calls.push({ method: init.method, url });
      if (url.includes('/privateEndpoints/')) throw new Error('socket hang up');
      return response(200, {});
    };
    const result = await runCli(['rest', 'batch', '--file', '-', '--approve'], deps(fetch, { readInput: async () => steps }));
    expect(result.exitCode).toBe(EXIT.azure);
    expect(calls.filter(call => call.url.includes('/privateEndpoints/'))).toHaveLength(1);
    const out = envelope(result.output);
    expect(out.findings.map(finding => finding.code)).toContain('OutcomeUnknown');
    expect(out.data).toMatchObject({ completed: [{ method: 'PUT' }], unknown: { method: 'PUT' }, notRun: [{ method: 'PATCH' }] });
    expect(out.next.join(' ')).not.toContain('rerun a batch with only the failed');
  });

  it('rejects a file that is not a list of steps before calling Azure', async () => {
    const calls: Call[] = [];
    const result = await runCli(['rest', 'batch', '--file', '-'], deps(fakeFetch([], calls), { readInput: async () => '[{"method":"PUT"}]' }));
    expect(result.exitCode).toBe(EXIT.usage);
    expect(envelope(result.output).summary).toContain('step 1');
    expect(calls).toHaveLength(0);
  });
});

describe('restart', () => {
  const status = (instanceId: string, processUptime: number) => ({ status: 200, body: { state: 'Running', instanceId, processUptime, version: '4.1' } });

  it('needs approval', async () => {
    const calls: Call[] = [];
    const result = await runCli(['restart', '--app', APP_ID], deps(fakeFetch([on('GET', '/host/status', status('a', 1).body)], calls)));
    expect(result.exitCode).toBe(EXIT.approval);
    expect(calls.some(call => call.method === 'POST')).toBe(false);
  });

  it('restarts once and verifies through the host status', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch([sequence('GET', '/host/status', [status('a', 500_000), status('b', 3_000)]), on('POST', '/restart', '')], calls);
    const result = await runCli(['restart', '--app', APP_ID, '--approve'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls.filter(call => call.url.includes('/restart'))).toHaveLength(1);
    expect(envelope(result.output).data).toMatchObject({ verified: true });
  });

  it('reports an unverified restart without restarting again', async () => {
    const calls: Call[] = [];
    let uptime = 500_000;
    const fetch = fakeFetch([call => (call.url.includes('/host/status') ? { status: 200, body: { state: 'Running', instanceId: 'a', processUptime: (uptime += 10_000) } } : undefined), on('POST', '/restart', '')], calls);
    const result = await runCli(['restart', '--app', APP_ID, '--approve', '--wait', '30'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls.filter(call => call.url.includes('/restart'))).toHaveLength(1);
    expect(envelope(result.output).findings.map(finding => finding.code)).toContain('RestartNotVerified');
  });
});

describe('host status and keys', () => {
  it('flags a host that is not running', async () => {
    const result = await runCli(['host', 'status', '--app', APP_ID], deps(fakeFetch([on('GET', '/host/status', { state: 'Error', version: '4.1', errors: ['Storage unreachable'] })])));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(envelope(result.output).findings.map(finding => finding.code)).toContain('HostNotRunning');
  });

  it('lists key names without values', async () => {
    const fetch = fakeFetch([on('POST', '/host/default/listkeys', { masterKey: 'mk-secret', functionKeys: { default: 'fk-secret' }, systemKeys: { durabletask_extension: 'sk-secret' } })]);
    const result = await runCli(['keys', 'list', '--app', APP_ID], deps(fetch));
    const text = JSON.stringify(result.output);
    expect(text).not.toMatch(/mk-secret|fk-secret|sk-secret/);
    expect(envelope(result.output).data).toMatchObject({ functionKeys: ['default'], systemKeys: ['durabletask_extension'], masterKey: true });
  });

  it('targets a deployment slot with --slot', async () => {
    const calls: Call[] = [];
    const result = await runCli(['host', 'status', '--app', APP_ID, '--slot', 'staging'], deps(fakeFetch([on('GET', '/slots/staging/hostruntime/admin/host/status', { state: 'Running', version: '4.1' })], calls)));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls[0].url).toContain('/sites/func-demo/slots/staging/hostruntime');
    expect(envelope(result.output).summary).toContain('func-demo/staging');
  });

  it('returns the raw host status with --full', async () => {
    const raw = { state: 'Running', version: '4.1', extensionBundle: { id: 'b' }, functionsRuntimeAdminIsolationEnabled: false };
    const result = await runCli(['host', 'status', '--app', APP_ID, '--full'], deps(fakeFetch([on('GET', '/host/status', raw)])));
    expect(envelope(result.output).data).toMatchObject({ functionsRuntimeAdminIsolationEnabled: false });
  });

  it('lists function-level key names without values', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch([on('POST', '/functions/HttpTrigger/listkeys', { default: 'fn-secret', partner: 'p-secret' })], calls);
    const result = await runCli(['keys', 'list', '--app', APP_ID, '--function', 'HttpTrigger'], deps(fetch));
    expect(JSON.stringify(result.output)).not.toMatch(/fn-secret|p-secret/);
    expect(envelope(result.output).data).toMatchObject({ function: 'HttpTrigger', keys: ['default', 'partner'] });
  });
});

describe('vnet', () => {
  it('finds the first free aligned prefix', () => {
    expect(findFreePrefix(['10.0.0.0/16'], ['10.0.0.0/24', '10.0.1.0/27'], 27)).toBe('10.0.1.32/27');
    expect(findFreePrefix(['10.0.0.0/27'], ['10.0.0.0/27'], 27)).toBeUndefined();
  });

  it('ignores IPv6 prefixes when picking an IPv4 block', () => {
    expect(findFreePrefix(['10.0.0.0/16', 'ace:cab:deca::/48'], ['ace:cab:deca::/64', '10.0.0.0/24'], 24)).toBe('10.0.1.0/24');
  });

  const subnet = (prefix: string, delegation?: string) => ({ id: SUBNET_ID, name: 'snet-func', properties: { addressPrefix: prefix, delegations: delegation ? [{ properties: { serviceName: delegation } }] : [] } });
  const baseRoutes = (subnetBody: unknown, registration = 'Registered') => [
    on('GET', '/providers/Microsoft.App?', { registrationState: registration }),
    on('GET', '/subnets/snet-func', subnetBody),
    on('GET', '/virtualNetworks/vnet-demo?', { id: VNET_ID, location: 'japaneast', properties: { addressSpace: { addressPrefixes: ['10.0.0.0/16'] }, subnets: [subnetBody] } }),
    on('POST', '/config/appsettings/list', { properties: {} }),
  ];

  it('plans an integration with an existing subnet and applies it after approval', async () => {
    const planCalls: Call[] = [];
    const plan = await runCli(['vnet', 'integrate', '--app', APP_ID, '--subnet', SUBNET_ID], deps(fakeFetch([on('GET', '/sites/func-demo?', FLEX_SITE), ...baseRoutes(subnet('10.0.1.0/27', 'Microsoft.App/environments'))], planCalls)));
    expect(plan.exitCode).toBe(EXIT.approval);
    expect(planCalls.some(call => call.method !== 'GET' && !call.url.includes('ResourceGraph') && !call.url.includes('/config/appsettings/list'))).toBe(false);

    const calls: Call[] = [];
    const integrated = { ...FLEX_SITE, properties: { ...FLEX_SITE.properties, virtualNetworkSubnetId: SUBNET_ID } };
    const fetch = fakeFetch([sequence('GET', '/sites/func-demo?', [{ status: 200, body: FLEX_SITE }, { status: 200, body: integrated }]), on('PATCH', '/sites/func-demo?', integrated), ...baseRoutes(subnet('10.0.1.0/27', 'Microsoft.App/environments'))], calls);
    const result = await runCli(['vnet', 'integrate', '--app', APP_ID, '--subnet', SUBNET_ID, '--approve'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls.find(call => call.method === 'PATCH')?.body).toEqual({ properties: { virtualNetworkSubnetId: SUBNET_ID } });
    expect(envelope(result.output).data).toMatchObject({ verified: true });
  });

  it('fails the pre-check for a subnet that is too small or wrongly delegated', async () => {
    const result = await runCli(['vnet', 'integrate', '--app', APP_ID, '--subnet', SUBNET_ID], deps(fakeFetch([on('GET', '/sites/func-demo?', FLEX_SITE), ...baseRoutes(subnet('10.0.1.0/28', 'Microsoft.Web/serverFarms'))])));
    expect(result.exitCode).toBe(EXIT.precheck);
    expect(envelope(result.output).findings.map(finding => finding.code)).toEqual(expect.arrayContaining(['SubnetTooSmall', 'SubnetDelegatedElsewhere']));
  });

  it('plans a new delegated subnet and provider registration', async () => {
    const result = await runCli(['vnet', 'integrate', '--app', APP_ID, '--vnet', VNET_ID, '--create-subnet'], deps(fakeFetch([on('GET', '/sites/func-demo?', FLEX_SITE), ...baseRoutes(subnet('10.0.0.0/24'), 'NotRegistered')])));
    expect(result.exitCode).toBe(EXIT.approval);
    const steps = (envelope(result.output).data as { steps: { action: string; body?: unknown }[] }).steps;
    expect(steps.map(step => step.action)).toEqual(['register Microsoft.App', 'create subnet', 'integrate app']);
    expect(steps[1].body).toMatchObject({ properties: { addressPrefix: '10.0.1.0/27', delegations: [{ properties: { serviceName: 'Microsoft.App/environments' } }] } });
  });

  it('picks an address space that no existing VNet uses for --create-vnet', async () => {
    const fetch = fakeFetch([
      on('GET', '/sites/func-demo?', FLEX_SITE),
      on('GET', '/providers/Microsoft.App?', { registrationState: 'Registered' }),
      on('POST', 'ResourceGraph', { data: [{ id: VNET_ID, prefixes: ['10.0.0.0/16'] }, { id: `${VNET_ID}2`, prefixes: ['10.1.0.0/16', '10.2.0.0/15'] }] }),
      on('POST', '/config/appsettings/list', { properties: {} }),
    ]);
    const result = await runCli(['vnet', 'integrate', '--app', APP_ID, '--create-vnet'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.approval);
    const steps = (envelope(result.output).data as { steps: { action: string; body?: { properties: { addressSpace: { addressPrefixes: string[] }; subnets: { properties: { addressPrefix: string } }[] } } }[] }).steps;
    const vnet = steps.find(step => step.action === 'create vnet');
    expect(vnet?.body?.properties.addressSpace.addressPrefixes).toEqual(['10.4.0.0/16']);
    expect(vnet?.body?.properties.subnets[0].properties.addressPrefix).toBe('10.4.0.0/27');
  });

  it('reports when the host does not come back after integration', async () => {
    const integrated = { ...FLEX_SITE, properties: { ...FLEX_SITE.properties, virtualNetworkSubnetId: SUBNET_ID } };
    const fetch = fakeFetch([
      sequence('GET', '/sites/func-demo?', [{ status: 200, body: FLEX_SITE }, { status: 200, body: integrated }]),
      on('PATCH', '/sites/func-demo?', integrated),
      on('GET', '/host/status', { state: 'Error', errors: ['Unable to reach storage'] }),
      ...baseRoutes(subnet('10.0.1.0/27', 'Microsoft.App/environments')),
    ]);
    const result = await runCli(['vnet', 'integrate', '--app', APP_ID, '--subnet', SUBNET_ID, '--approve'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(envelope(result.output).data).toMatchObject({ verified: true, hostState: 'Error' });
    expect(envelope(result.output).findings.map(item => item.code)).toContain('HostNotVerified');
  });

  it.each([
    { path: 'without a storage subnet rule', allowed: false, subnetRule: false, privateEndpoint: false, deployment: false },
    { path: 'with a storage subnet rule', allowed: true, subnetRule: true, privateEndpoint: false, deployment: false },
    { path: 'with an approved private endpoint', allowed: true, subnetRule: false, privateEndpoint: true, deployment: false },
    { path: 'with public access disabled on deployment storage', allowed: false, subnetRule: false, privateEndpoint: false, deployment: true },
  ])('checks the storage firewall before approval and integrates $path', async ({ allowed, subnetRule, privateEndpoint, deployment }) => {
    const account = deployment ? 'deploymentstorage' : 'hoststorage';
    const storageId = `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Storage/storageAccounts/${account}`;
    const site = deployment ? { ...FLEX_SITE, properties: { ...FLEX_SITE.properties, functionAppConfig: {
      ...FLEX_SITE.properties.functionAppConfig, deployment: { storage: { value: `https://${account}.blob.core.windows.net/code` } },
    } } } : FLEX_SITE;
    const routes = [
      on('POST', '/config/appsettings/list', { properties: deployment ? {} : { AzureWebJobsStorage__accountName: account } }),
      on('POST', 'ResourceGraph', { data: [{ id: storageId, name: account }] }),
      on('GET', `${storageId}?`, {
        properties: {
          publicNetworkAccess: deployment ? 'Disabled' : 'Enabled',
          networkAcls: { defaultAction: deployment ? 'Allow' : 'Deny', virtualNetworkRules: subnetRule ? [{ id: SUBNET_ID.toUpperCase(), state: 'Succeeded' }] : [] },
          privateEndpointConnections: privateEndpoint ? [{ properties: { privateLinkServiceConnectionState: { status: 'Approved' } } }] : [],
        },
      }),
      ...baseRoutes(subnet('10.0.1.0/27', 'Microsoft.App/environments')),
    ];
    const argv = ['vnet', 'integrate', '--app', APP_ID, '--subnet', SUBNET_ID];
    const plan = await runCli(argv, deps(fakeFetch([on('GET', '/sites/func-demo?', site), ...routes])));
    expect(plan.exitCode).toBe(EXIT.approval);
    const warning = expect.objectContaining({ code: 'StorageBlocksSubnet', severity: 'warning', message: expect.stringContaining(account), fix: expect.stringContaining('Microsoft.Storage') });
    const planFindings = envelope(plan.output).findings;
    if (allowed) expect(planFindings.map(item => item.code)).not.toContain('StorageBlocksSubnet');
    else expect(planFindings).toContainEqual(warning);

    const calls: Call[] = [];
    const sleeps: number[] = [];
    const integrated = { ...site, properties: { ...site.properties, virtualNetworkSubnetId: SUBNET_ID } };
    const fetch = fakeFetch([
      sequence('GET', '/sites/func-demo?', [{ status: 200, body: site }, { status: 200, body: integrated }]),
      on('PATCH', '/sites/func-demo?', integrated),
      on('GET', '/host/status', { state: 'Running' }),
      ...routes,
    ], calls);
    const result = await runCli([...argv, '--approve'], deps(fetch, { sleep: async ms => { sleeps.push(ms); } }));
    expect(result.exitCode).toBe(EXIT.ok);
    const body = envelope(result.output);
    expect(body.data).toMatchObject({ verified: true, hostState: allowed ? 'Running' : undefined });
    expect(calls.filter(call => call.url.includes(storageId)).map(call => call.method)).toEqual(['GET']);
    expect(calls.filter(call => call.url.includes('/host/status'))).toHaveLength(allowed ? 1 : 0);
    expect(sleeps).toHaveLength(allowed ? 1 : 0);
    if (allowed) {
      expect(body.findings.map(item => item.code)).not.toContain('StorageBlocksSubnet');
      expect(body.data).not.toHaveProperty('hostWaitSkipped');
    } else {
      expect(body.findings).toContainEqual(warning);
      expect(body.data).toHaveProperty('hostWaitSkipped', 'storage-firewall');
      expect(body.next).toContainEqual(expect.stringContaining('network inspect'));
    }
  });

  it('removes the integration and verifies it', async () => {
    const calls: Call[] = [];
    const integrated = { ...FLEX_SITE, properties: { ...FLEX_SITE.properties, virtualNetworkSubnetId: SUBNET_ID } };
    const fetch = fakeFetch([sequence('GET', '/sites/func-demo?', [{ status: 200, body: integrated }, { status: 200, body: FLEX_SITE }]), on('DELETE', '/networkConfig/virtualNetwork', '')], calls);
    const result = await runCli(['vnet', 'remove', '--app', APP_ID, '--approve'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls.filter(call => call.method === 'DELETE')).toHaveLength(1);
    expect(envelope(result.output).data).toMatchObject({ verified: true, subnetKept: SUBNET_ID });
  });
});

describe('read command additions', () => {
  it('reads KQL from a file', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch(
      [
        on('POST', '/config/appsettings/list', { properties: { APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=11111111-2222-3333-4444-555555555555;' } }),
        on('POST', 'ResourceGraph', { data: [{ id: `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Insights/components/appi`, name: 'appi', resourceGroup: 'rg-demo', subscriptionId: SUB }] }),
        on('POST', '/query', { tables: [{ columns: [{ name: 'n', type: 'long' }], rows: [[1]] }] }),
      ],
      calls,
    );
    const result = await runCli(['logs', 'query', '--app', APP_ID, '--kql-file', 'q.kql'], deps(fetch, { readInput: async () => "requests | where name has '&'" }));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(calls.find(call => call.url.includes('/query'))?.body).toMatchObject({ query: "requests | where name has '&'" });
  });

  const aiRoutes = [
    on('POST', '/config/appsettings/list', { properties: { APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=11111111-2222-3333-4444-555555555555;' } }),
    on('POST', 'ResourceGraph', { data: [{ id: `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Insights/components/appi`, name: 'appi', resourceGroup: 'rg-demo', subscriptionId: SUB }] }),
  ];

  it('reports the role names that do have telemetry when a preset returns no rows', async () => {
    const calls: Call[] = [];
    const fetch = fakeFetch(
      [
        ...aiRoutes,
        sequence('POST', '/query', [
          { status: 200, body: { tables: [{ columns: [{ name: 'timestamp', type: 'datetime' }], rows: [] }] } },
          { status: 200, body: { tables: [{ columns: [{ name: 'cloud_RoleName', type: 'string' }, { name: 'count_', type: 'long' }], rows: [['func-demo-staging', 12]] }] } },
        ]),
      ],
      calls,
    );
    const result = await runCli(['logs', 'query', '--app', APP_ID, '--preset', 'traces'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.ok);
    const finding = envelope(result.output).findings.find(item => item.code === 'NoRowsForRoleName');
    expect(JSON.stringify(finding)).toContain('func-demo-staging');
    expect(envelope(result.output).findings).toContainEqual(expect.objectContaining({
      code: 'NoRows', fix: expect.stringMatching(/wait 2 minutes and query once more before reporting zero/i),
    }));
  });

  it('adds a KQL hint when the query is rejected', async () => {
    const fetch = fakeFetch([...aiRoutes, on('POST', '/query', { error: { code: 'BadArgumentError', message: 'Syntax error' } }, 400)]);
    const result = await runCli(['logs', 'query', '--app', APP_ID, '--kql', 'requests | project timestamp, count'], deps(fetch));
    expect(result.exitCode).toBe(EXIT.azure);
    expect(envelope(result.output).findings.map(item => item.code)).toContain('KqlRejected');
  });

  it('adds a portal link to app find results', async () => {
    const fetch = fakeFetch([on('POST', 'ResourceGraph', { data: [{ id: APP_ID, name: 'func-demo', resourceGroup: 'rg-demo', subscriptionId: SUB }] })]);
    const result = await runCli(['app', 'find'], deps(fetch));
    expect(envelope(result.output).data).toEqual([expect.objectContaining({ portal: `https://portal.azure.com/#@/resource${APP_ID}` })]);
  });
});
