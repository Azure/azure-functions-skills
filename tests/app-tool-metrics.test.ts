import { describe, expect, it } from 'vitest';
import { runCli } from '../src/tools/app/cli.js';
import { EXIT } from '../src/tools/app/output.js';
import { APP_ID, deps, envelope, fakeFetch, on, type Call } from './helpers/fake-azure.js';

const AI_ID = '/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-demo/providers/Microsoft.Insights/components/appi-demo';

const FLEX_SITE = { id: APP_ID, name: 'func-demo', kind: 'functionapp,linux', properties: { state: 'Running', sku: 'FlexConsumption', functionAppConfig: { runtime: { name: 'python', version: '3.13' } } } };
const PLAN_ID = '/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-demo/providers/Microsoft.Web/serverfarms/plan-demo';
const EP_SITE = { id: APP_ID, name: 'func-demo', kind: 'functionapp', properties: { state: 'Running', serverFarmId: PLAN_ID } };
const EP_PLAN = { id: PLAN_ID, sku: { name: 'EP1', tier: 'ElasticPremium' } };

function definition(value: string, localized: string, primary: string, unit = 'Count'): unknown {
  return { name: { value, localizedValue: localized }, primaryAggregationType: primary, unit };
}

const FLEX_DEFINITIONS = {
  value: [
    definition('OnDemandFunctionExecutionCount', 'On Demand Function Execution Count', 'Total'),
    definition('OnDemandFunctionExecutionUnits', 'On Demand Function Execution Units', 'Total', 'MilliSeconds'),
    definition('Http5xx', 'Http Server Errors', 'Total'),
    definition('AutomaticScalingInstanceCount', 'Automatic Scaling Instance Count', 'Average'),
    definition('MemoryWorkingSet', 'Memory working set', 'Average', 'Bytes'),
  ],
};

function series(name: string, unit: string, points: Record<string, string | number | undefined>[]): unknown {
  return { name: { value: name, localizedValue: name }, unit, timeseries: [{ data: points }] };
}

const FLEX_METRICS = {
  interval: 'PT1H',
  value: [
    series('OnDemandFunctionExecutionCount', 'Count', [
      { timeStamp: '2026-01-01T00:00:00Z', total: 10, average: 1, maximum: 3 },
      { timeStamp: '2026-01-01T01:00:00Z', total: 5, average: 1, maximum: 2 },
    ]),
    series('Http5xx', 'Count', [
      { timeStamp: '2026-01-01T00:00:00Z', total: 0 },
      { timeStamp: '2026-01-01T01:00:00Z', total: 2 },
    ]),
    series('AutomaticScalingInstanceCount', 'Count', [{ timeStamp: '2026-01-01T00:00:00Z', average: 1.5, maximum: 2 }, { timeStamp: '2026-01-01T01:00:00Z' }]),
    series('OnDemandFunctionExecutionUnits', 'MilliSeconds', []),
  ],
};

describe('metrics', () => {
  it('picks the Flex Consumption metrics that exist, queries them once, and summarizes each one by its primary aggregation', async () => {
    const recorded: Call[] = [];
    const routes = [
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, FLEX_DEFINITIONS),
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metrics`, FLEX_METRICS),
      on('GET', `${APP_ID}?`, FLEX_SITE),
    ];
    const result = await runCli(['metrics', '--app', APP_ID], deps(fakeFetch(routes, recorded)));
    const out = envelope(result.output);
    expect(result.exitCode).toBe(EXIT.ok);
    const query = recorded.filter(call => call.url.includes('/providers/Microsoft.Insights/metrics?'));
    expect(query).toHaveLength(1);
    const url = new URL(query[0].url);
    expect(url.searchParams.get('metricnames')?.split(',').sort()).toEqual(['AutomaticScalingInstanceCount', 'Http5xx', 'OnDemandFunctionExecutionCount', 'OnDemandFunctionExecutionUnits']);
    expect(url.searchParams.get('timespan')).toBe('2026-01-01T00:00:00.000Z/2026-01-02T00:00:00.000Z');
    expect(url.searchParams.get('interval')).toBe('PT1H');
    const data = out.data as { plan: string; interval: string; metrics: { name: string; aggregation: string; value: number | null; maximum: number | null; points: { time: string; value: number }[] }[] };
    expect(data.plan).toBe('flex-consumption');
    const byName = Object.fromEntries(data.metrics.map(metric => [metric.name, metric]));
    expect(byName.OnDemandFunctionExecutionCount).toMatchObject({ aggregation: 'Total', value: 15, maximum: 3 });
    expect(byName.OnDemandFunctionExecutionCount.points).toEqual([{ time: '2026-01-01T00:00:00Z', value: 10 }, { time: '2026-01-01T01:00:00Z', value: 5 }]);
    expect(byName.AutomaticScalingInstanceCount).toMatchObject({ aggregation: 'Average', value: 1.5, maximum: 2 });
    expect(byName.AutomaticScalingInstanceCount.points).toHaveLength(1);
    expect(byName.OnDemandFunctionExecutionUnits).toMatchObject({ value: null, points: [] });
    expect(byName.Http5xx.points).toEqual([{ time: '2026-01-01T01:00:00Z', value: 2 }]);
    expect(out.findings.map(finding => finding.code)).toContain('Http5xx');
  });

  it.each([null, 0, 3])('explains lag on zero-only metrics with request count %s', async requests => {
    const routes = [
      on('GET', `${APP_ID}?`, FLEX_SITE),
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, { value: [definition('OnDemandFunctionExecutionCount', 'Executions', 'Total')] }),
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metrics`, { value: [series('OnDemandFunctionExecutionCount', 'Count', [{ timeStamp: '2026-01-01T00:00:00Z', total: 0, maximum: 0 }])] }),
      on('POST', `${APP_ID}/config/appsettings/list`, { properties: { APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=11111111-1111-1111-1111-111111111111' } }),
      on('POST', 'ResourceGraph', { data: [{ id: AI_ID }] }),
      on('POST', '/query', { tables: [{ columns: [{ name: 'requests' }, { name: 'failed' }, { name: 'http5xx' }], rows: [[requests, 0, 0]] }] }),
    ];
    const out = envelope((await runCli(['metrics', '--app', APP_ID], deps(fakeFetch(routes)))).output);
    const lag = out.findings.find(finding => finding.code === 'RecentDataMayLag');
    if (requests === 3) {
      expect(out.data).toHaveProperty('requests.requests', 3);
      expect(lag).toBeUndefined();
    } else {
      expect(lag).toMatchObject({ severity: 'info', message: expect.stringContaining('wait 2 minutes and query once more') });
    }
    expect(out.data).toHaveProperty('metrics.0', expect.objectContaining({ value: 0, maximum: 0, points: [] }));
  });

  it('says which default metrics the plan does not define and where to look instead', async () => {
    const definitions = { value: FLEX_DEFINITIONS.value.filter(item => (item as { name: { value: string } }).name.value !== 'Http5xx') };
    const routes = [
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, definitions),
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metrics`, FLEX_METRICS),
      on('GET', `${APP_ID}?`, FLEX_SITE),
    ];
    const result = await runCli(['metrics', '--app', APP_ID], deps(fakeFetch(routes)));
    const out = envelope(result.output);
    expect(result.exitCode).toBe(EXIT.ok);
    expect((out.data as { unavailable: string[] }).unavailable).toEqual(['AlwaysReadyFunctionExecutionCount', 'Http5xx']);
    const note = out.findings.find(finding => finding.code === 'Http5xxUnavailable') as { severity: string; fix: string } | undefined;
    expect(note?.severity).toBe('info');
    expect(note?.fix).toContain('logs query --preset failures');
  });

  it('counts requests and 5xx from Application Insights for the same window when the plan has no Http5xx metric', async () => {
    const definitions = { value: FLEX_DEFINITIONS.value.filter(item => (item as { name: { value: string } }).name.value !== 'Http5xx') };
    const calls: Call[] = [];
    const routes = [
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, definitions),
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metrics`, FLEX_METRICS),
      on('GET', `${APP_ID}?`, FLEX_SITE),
      on('POST', `${APP_ID}/config/appsettings/list`, { properties: { APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=11111111-1111-1111-1111-111111111111;IngestionEndpoint=https://x' } }),
      on('POST', 'ResourceGraph', { data: [{ id: AI_ID, name: 'appi-demo', resourceGroup: 'rg-demo', subscriptionId: '00000000-0000-0000-0000-000000000001' }] }),
      on('POST', '/query', { tables: [{ columns: [{ name: 'requests', type: 'long' }, { name: 'failed', type: 'long' }, { name: 'http5xx', type: 'long' }], rows: [[12, 2, 1]] }] }),
    ];
    const result = await runCli(['metrics', '--app', APP_ID], deps(fakeFetch(routes, calls)));
    const out = envelope(result.output);
    const data = out.data as { timespan: string; requests: Record<string, unknown> };
    expect(data.requests).toMatchObject({ source: 'application-insights', appInsights: AI_ID, requests: 12, failed: 2, http5xx: 1 });
    expect(calls.find(call => call.url.includes('/query'))?.body).toMatchObject({ timespan: data.timespan });
    expect(out.findings.map(finding => finding.code)).toEqual(expect.arrayContaining(['Http5xx', 'Http5xxUnavailable']));
  });

  it('filters Application Insights on the slot role name and drops partial request counts', async () => {
    const definitions = { value: FLEX_DEFINITIONS.value.filter(item => (item as { name: { value: string } }).name.value !== 'Http5xx') };
    const calls: Call[] = [];
    const routes = [
      on('GET', `${APP_ID}/slots/staging/providers/Microsoft.Insights/metricDefinitions`, definitions),
      on('GET', `${APP_ID}/slots/staging/providers/Microsoft.Insights/metrics`, FLEX_METRICS),
      on('GET', `${APP_ID}/slots/staging?`, FLEX_SITE),
      on('POST', `${APP_ID}/slots/staging/config/appsettings/list`, { properties: { APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=11111111-1111-1111-1111-111111111111' } }),
      on('POST', 'ResourceGraph', { data: [{ id: AI_ID, name: 'appi-demo', resourceGroup: 'rg-demo', subscriptionId: '00000000-0000-0000-0000-000000000001' }] }),
      on('POST', '/query', { tables: [{ columns: [{ name: 'requests' }, { name: 'failed' }, { name: 'http5xx' }], rows: [[3, 0, 0]] }], error: { code: 'PartialError', message: 'partial' } }),
    ];
    const result = await runCli(['metrics', '--app', APP_ID, '--slot', 'staging'], deps(fakeFetch(routes, calls)));
    const out = envelope(result.output);
    expect((calls.find(call => call.url.includes('/query'))?.body as { query: string }).query).toContain("cloud_RoleName =~ 'func-demo-staging'");
    expect((out.data as { requests?: unknown }).requests).toBeUndefined();
  });

  it('uses the plan defaults for Premium and a shorter interval for a short window', async () => {
    const recorded: Call[] = [];
    const routes = [
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, { value: [definition('FunctionExecutionCount', 'Function Execution Count', 'Total'), definition('Http5xx', 'Http Server Errors', 'Total'), definition('OnDemandFunctionExecutionCount', 'x', 'Total')] }),
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metrics`, { value: [] }),
      on('GET', `${PLAN_ID}?`, EP_PLAN),
      on('GET', `${APP_ID}?`, EP_SITE),
    ];
    const result = await runCli(['metrics', '--app', APP_ID, '--since', '3h'], deps(fakeFetch(routes, recorded)));
    expect(result.exitCode).toBe(EXIT.ok);
    const url = new URL(recorded.find(call => call.url.includes('/Microsoft.Insights/metrics?'))?.url ?? '');
    expect(url.searchParams.get('metricnames')?.split(',').sort()).toEqual(['FunctionExecutionCount', 'Http5xx']);
    expect(url.searchParams.get('interval')).toBe('PT5M');
    expect(envelope(result.output).findings.map(finding => finding.code)).toContain('NoMetricData');
  });

  it('rejects a --metric that the app does not have and lists the names it does have', async () => {
    const recorded: Call[] = [];
    const routes = [
      on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, FLEX_DEFINITIONS),
      on('GET', `${APP_ID}?`, FLEX_SITE),
    ];
    const result = await runCli(['metrics', '--app', APP_ID, '--metric', 'Http5xx,CpuTime'], deps(fakeFetch(routes, recorded)));
    const out = envelope(result.output);
    expect(result.exitCode).toBe(EXIT.usage);
    expect(out.summary).toContain('CpuTime');
    expect(JSON.stringify(out)).toContain('MemoryWorkingSet');
    expect(recorded.some(call => call.url.includes('/Microsoft.Insights/metrics?'))).toBe(false);
  });

  it('weights averages by sample count and uses max/min for Maximum/Minimum metrics', async () => {
    const definitions = { value: [definition('AverageResponseTime', 'Average Response Time', 'Average', 'Seconds'), definition('MemoryWorkingSet', 'Memory', 'Maximum', 'Bytes'), definition('Threads', 'Threads', 'Minimum')] };
    const metrics = {
      value: [
        series('AverageResponseTime', 'Seconds', [{ timeStamp: 't1', average: 100, count: 1 }, { timeStamp: 't2', average: 10, count: 99 }]),
        series('MemoryWorkingSet', 'Bytes', [{ timeStamp: 't1', maximum: 5 }, { timeStamp: 't2', maximum: 9 }]),
        series('Threads', 'Count', [{ timeStamp: 't1', minimum: 7 }, { timeStamp: 't2', minimum: 3 }]),
      ],
    };
    const routes = [on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, definitions), on('GET', `${APP_ID}/providers/Microsoft.Insights/metrics`, metrics), on('GET', `${APP_ID}?`, FLEX_SITE)];
    const result = await runCli(['metrics', '--app', APP_ID, '--metric', 'AverageResponseTime,MemoryWorkingSet,Threads'], deps(fakeFetch(routes)));
    const byName = Object.fromEntries((envelope(result.output).data as { metrics: { name: string; value: number }[] }).metrics.map(metric => [metric.name, metric.value]));
    expect(byName).toEqual({ AverageResponseTime: 10.9, MemoryWorkingSet: 9, Threads: 3 });
  });

  it('surfaces metric-level query errors instead of reporting them as missing data', async () => {
    const metrics = { value: [{ ...(series('Http5xx', 'Count', []) as object), errorCode: 'InvalidSamplingType', errorMessage: 'Bad aggregation.' }] };
    const routes = [on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, FLEX_DEFINITIONS), on('GET', `${APP_ID}/providers/Microsoft.Insights/metrics`, metrics), on('GET', `${APP_ID}?`, FLEX_SITE)];
    const result = await runCli(['metrics', '--app', APP_ID, '--metric', 'Http5xx'], deps(fakeFetch(routes)));
    const out = envelope(result.output);
    expect((out.data as { metrics: { error?: string }[] }).metrics[0].error).toContain('InvalidSamplingType');
    expect(out.findings.map(finding => finding.code)).toEqual(['MetricQueryFailed']);
  });

  it('chooses an interval each metric supports and rejects an explicit one it does not', async () => {
    const definitions = { value: [{ ...(definition('FileSystemUsage', 'File System Usage', 'Average', 'Bytes') as object), metricAvailabilities: [{ timeGrain: 'PT6H' }, { timeGrain: 'P1D' }] }] };
    const recorded: Call[] = [];
    const routes = [on('GET', `${APP_ID}/providers/Microsoft.Insights/metricDefinitions`, definitions), on('GET', `${APP_ID}/providers/Microsoft.Insights/metrics`, { value: [] }), on('GET', `${APP_ID}?`, FLEX_SITE)];
    const ok = await runCli(['metrics', '--app', APP_ID, '--metric', 'FileSystemUsage'], deps(fakeFetch(routes, recorded)));
    expect(ok.exitCode).toBe(EXIT.ok);
    expect(new URL(recorded.find(call => call.url.includes('/Microsoft.Insights/metrics?'))?.url ?? '').searchParams.get('interval')).toBe('PT6H');
    const bad = await runCli(['metrics', '--app', APP_ID, '--metric', 'FileSystemUsage', '--interval', 'PT1M'], deps(fakeFetch(routes)));
    expect(bad.exitCode).toBe(EXIT.usage);
    expect(envelope(bad.output).summary).toContain('PT6H');
  });

  it('rejects an unknown --interval', async () => {
    const result = await runCli(['metrics', '--app', APP_ID, '--interval', 'PT7M'], deps(fakeFetch([on('GET', `${APP_ID}?`, FLEX_SITE)])));
    expect(result.exitCode).toBe(EXIT.usage);
  });
});

describe('health', () => {
  const CURRENT = `${APP_ID}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`;
  const HISTORY = `${APP_ID}/providers/Microsoft.ResourceHealth/availabilityStatuses?`;

  it('reports Resource Health with the app state and recent non-available events', async () => {
    const routes = [
      on('GET', CURRENT, { properties: { availabilityState: 'Degraded', summary: 'Your app is degraded.', reasonType: 'Unplanned', occuredTime: '2026-01-01T23:00:00Z', reportedTime: '2026-01-01T23:05:00Z' } }),
      on('GET', HISTORY, {
        value: [
          { properties: { availabilityState: 'Degraded', summary: 'Your app is degraded.', occuredTime: '2026-01-01T23:00:00Z' } },
          { properties: { availabilityState: 'Available', summary: 'ok', occuredTime: '2026-01-01T10:00:00Z' } },
          { properties: { availabilityState: 'Unavailable', summary: 'Platform restart.', reasonType: 'Planned', occuredTime: '2025-12-30T10:00:00Z' } },
        ],
      }),
      on('GET', `${APP_ID}?`, FLEX_SITE),
    ];
    const result = await runCli(['health', '--app', APP_ID], deps(fakeFetch(routes)));
    const out = envelope(result.output);
    expect(result.exitCode).toBe(EXIT.ok);
    const data = out.data as { state: string; availability: { state: string; summary: string; reason: string; since: string }; history: { state: string; time: string }[] };
    expect(data.state).toBe('Running');
    expect(data.availability).toMatchObject({ state: 'Degraded', reason: 'Unplanned', since: '2026-01-01T23:00:00Z' });
    expect(data.history.map(event => event.state)).toEqual(['Degraded', 'Unavailable']);
    expect(out.findings).toEqual([expect.objectContaining({ severity: 'warning', code: 'ResourceHealthDegraded' })]);
    expect(out.summary).toContain('Degraded');
  });

  it('still reports the app state when Resource Health cannot be read', async () => {
    const routes = [on('GET', CURRENT, { error: { code: 'AuthorizationFailed', message: 'no' } }, 403), on('GET', `${APP_ID}?`, { ...FLEX_SITE, properties: { ...FLEX_SITE.properties, state: 'Stopped' } })];
    const result = await runCli(['health', '--app', APP_ID], deps(fakeFetch(routes)));
    const out = envelope(result.output);
    expect(result.exitCode).toBe(EXIT.ok);
    expect((out.data as { availability: unknown; state: string })).toMatchObject({ availability: null, state: 'Stopped' });
    expect(out.findings.map(finding => finding.code).sort()).toEqual(['AppStopped', 'ResourceHealthUnreadable']);
  });

  it('labels Resource Health as the parent site when a slot is targeted', async () => {
    const routes = [on('GET', CURRENT, { properties: { availabilityState: 'Available' } }), on('GET', HISTORY, { value: [] }), on('GET', `${APP_ID}/slots/staging?`, FLEX_SITE)];
    const result = await runCli(['health', '--app', APP_ID, '--slot', 'staging'], deps(fakeFetch(routes)));
    const out = envelope(result.output);
    expect((out.data as { availability: { resourceId: string; scope: string } }).availability).toMatchObject({ resourceId: APP_ID, scope: 'parent-site' });
    expect(out.summary).toContain('production site');
  });

  it('explains when the plan does not report Resource Health and drops Unknown events', async () => {
    const unknown = { properties: { availabilityState: 'Unknown', summary: 'Resource health status is not available for this plan.', occuredTime: '2026-01-01T00:00:00Z' } };
    const routes = [on('GET', CURRENT, unknown), on('GET', HISTORY, { value: [unknown] }), on('GET', `${APP_ID}?`, FLEX_SITE)];
    const result = await runCli(['health', '--app', APP_ID], deps(fakeFetch(routes)));
    const out = envelope(result.output);
    expect((out.data as { history: unknown[] }).history).toEqual([]);
    expect(out.findings).toEqual([expect.objectContaining({ severity: 'info', code: 'ResourceHealthNotReported' })]);
  });

  it('adds the Functions host state when Resource Health reports Unknown', async () => {
    const unknown = { properties: { availabilityState: 'Unknown', summary: 'Not available for this plan.' } };
    const routes = [
      on('GET', CURRENT, unknown),
      on('GET', HISTORY, { value: [] }),
      on('GET', `${APP_ID}/hostruntime/admin/host/status`, { state: 'Error', version: '4.1040.0', errors: ['Storage unreachable'] }),
      on('GET', `${APP_ID}?`, FLEX_SITE),
    ];
    const result = await runCli(['health', '--app', APP_ID], deps(fakeFetch(routes)));
    const out = envelope(result.output);
    expect((out.data as { host: unknown }).host).toEqual({ state: 'Error', version: '4.1040.0', errors: ['Storage unreachable'] });
    expect(out.findings.map(finding => finding.code)).toContain('HostNotRunning');
    expect(out.summary).toContain('host Error');
  });
});
