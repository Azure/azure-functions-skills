import { durationFlag, listFlag, stringFlag } from '../args.js';
import { LOGS_ENDPOINT, LOGS_RESOURCE, type AzureClient } from '../azure.js';
import { planKind } from '../checks/app.js';
import type { Plan, Site } from '../inspect.js';
import { EXIT, ToolError, type Finding } from '../output.js';
import { WEB_API_VERSION, type AppTarget } from '../target.js';
import { appTarget as target, RECENT_DATA_ADVICE, tryRead } from './common.js';
import { readHostStatus } from './ops.js';
import { findAppInsights, roleName } from './read.js';
import type { CommandSpec } from './types.js';

const METRICS_API_VERSION = '2023-10-01';
const RESOURCE_HEALTH_API_VERSION = '2022-10-01';
const INTERVALS = ['PT1M', 'PT5M', 'PT15M', 'PT30M', 'PT1H', 'PT6H', 'PT12H', 'P1D'];
const MAX_POINTS = 60;
const HISTORY = 5;

const FLEX_DEFAULTS = ['OnDemandFunctionExecutionCount', 'OnDemandFunctionExecutionUnits', 'AlwaysReadyFunctionExecutionCount', 'Http5xx'];
const CLASSIC_DEFAULTS = ['FunctionExecutionCount', 'FunctionExecutionUnits', 'Http5xx', 'Requests', 'AverageResponseTime', 'MemoryWorkingSet'];
const FLEX_INSTANCE_METRIC = 'automatic scaling instance count';

interface MetricDefinition {
  name: { value: string; localizedValue?: string };
  primaryAggregationType?: string;
  supportedAggregationTypes?: string[];
  metricAvailabilities?: { timeGrain?: string }[];
  unit?: string;
}

interface MetricPoint {
  timeStamp: string;
  total?: number;
  average?: number;
  maximum?: number;
  minimum?: number;
  count?: number;
}

interface MetricSeries {
  name: { value: string };
  unit?: string;
  errorCode?: string;
  errorMessage?: string;
  timeseries?: { data?: MetricPoint[] }[];
}

interface MetricSummary {
  name: string;
  unit?: string;
  aggregation: string;
  interval: string;
  value: number | null;
  maximum: number | null;
  points: { time: string; value: number }[];
  error?: string;
}

interface AvailabilityStatus {
  properties?: { availabilityState?: string; summary?: string; reasonType?: string; occuredTime?: string; occurredTime?: string; reportedTime?: string };
}

/** Picks a metric interval that keeps the series short. */
export function autoInterval(ms: number): string {
  const hours = ms / 3_600_000;
  if (hours <= 1) return 'PT1M';
  if (hours <= 6) return 'PT5M';
  if (hours <= 48) return 'PT1H';
  if (hours <= 24 * 7) return 'PT6H';
  return 'P1D';
}

function aggregationKey(primary: string | undefined): keyof Omit<MetricPoint, 'timeStamp'> {
  switch ((primary ?? 'Average').toLowerCase()) {
    case 'total':
      return 'total';
    case 'maximum':
      return 'maximum';
    case 'minimum':
      return 'minimum';
    case 'count':
      return 'count';
    default:
      return 'average';
  }
}

function windowValue(key: keyof Omit<MetricPoint, 'timeStamp'>, data: MetricPoint[], values: number[]): number | null {
  if (!values.length) return null;
  const sum = (items: number[]): number => items.reduce((total, item) => total + item, 0);
  switch (key) {
    case 'total':
    case 'count':
      return sum(values);
    case 'maximum':
      return Math.max(...values);
    case 'minimum':
      return Math.min(...values);
    default: {
      // A window average is the count-weighted mean of the bucket averages when counts are available.
      const weighted = data.filter(point => typeof point.average === 'number' && typeof point.count === 'number' && point.count > 0);
      if (weighted.length === values.length) {
        const count = sum(weighted.map(point => point.count as number));
        return sum(weighted.map(point => (point.average as number) * (point.count as number))) / count;
      }
      return sum(values) / values.length;
    }
  }
}

function summarize(series: MetricSeries, definition: MetricDefinition | undefined, interval: string): MetricSummary {
  const aggregation = definition?.primaryAggregationType ?? 'Average';
  const key = aggregationKey(aggregation);
  const data = (series.timeseries ?? []).flatMap(item => item.data ?? []);
  const withValue = data.filter(point => typeof point[key] === 'number');
  const points = withValue.map(point => ({ time: point.timeStamp, value: point[key] as number }));
  const maxima = data.map(point => point.maximum).filter((value): value is number => typeof value === 'number');
  let value = windowValue(key, withValue, points.map(point => point.value));
  if (value !== null) value = Math.round(value * 1000) / 1000;
  const failed = series.errorCode && series.errorCode.toLowerCase() !== 'success';
  return {
    name: series.name.value,
    unit: series.unit ?? definition?.unit,
    aggregation,
    interval,
    value,
    maximum: maxima.length ? Math.max(...maxima) : key === 'maximum' ? value : null,
    points: points.filter(point => point.value !== 0).slice(-MAX_POINTS),
    ...(failed ? { error: `${series.errorCode}: ${series.errorMessage ?? ''}`.trim() } : {}),
  };
}

function supportedGrains(definition: MetricDefinition): string[] {
  const grains = (definition.metricAvailabilities ?? []).map(item => item.timeGrain?.toUpperCase()).filter((grain): grain is string => !!grain && INTERVALS.includes(grain));
  return grains.length ? INTERVALS.filter(grain => grains.includes(grain)) : INTERVALS;
}

/** The smallest grain the metric supports that is at least the wanted one; otherwise its largest grain. */
function grainFor(definition: MetricDefinition, wanted: string): string {
  const grains = supportedGrains(definition);
  return grains.find(grain => INTERVALS.indexOf(grain) >= INTERVALS.indexOf(wanted)) ?? grains[grains.length - 1];
}

function aggregationsFor(definition: MetricDefinition): string {
  const supported = definition.supportedAggregationTypes?.map(item => item.toLowerCase());
  const primary = (definition.primaryAggregationType ?? 'Average').toLowerCase();
  return ['Total', 'Average', 'Maximum', 'Minimum', 'Count']
    .filter(item => (item !== 'Minimum' || primary === 'minimum') && (!supported || supported.includes(item.toLowerCase()) || item.toLowerCase() === primary))
    .join(',');
}

function eventTime(status: AvailabilityStatus): string | undefined {
  return status.properties?.occuredTime ?? status.properties?.occurredTime;
}

interface RequestCounts {
  source: 'application-insights';
  appInsights: string;
  requests: number;
  failed: number;
  http5xx: number;
}

/** Counts requests for the app from Application Insights; used where the plan has no Http5xx platform metric. */
async function requestCounts(client: AzureClient, app: AppTarget, timespan: string): Promise<RequestCounts> {
  const componentId = await findAppInsights(client, app, undefined);
  const role = roleName(app).replace(/'/g, '');
  const query = `requests | where cloud_RoleName =~ '${role}' | summarize requests=sum(itemCount), failed=sumif(itemCount, success == false), http5xx=sumif(itemCount, toint(resultCode) >= 500 and toint(resultCode) < 600)`;
  const result = await client.request<{ tables?: { columns: { name: string }[]; rows: unknown[][] }[]; error?: { code?: string } }>('POST', `${LOGS_ENDPOINT}/v1${componentId}/query`, LOGS_RESOURCE, { body: { query, timespan }, idempotent: true });
  if (result.error) throw new Error(`Application Insights returned ${result.error.code ?? 'an error'}; counts would be incomplete.`);
  const table = result.tables?.[0];
  const row = table?.rows[0] ?? [];
  const count = (name: string): number => {
    const value = row[table?.columns.findIndex(column => column.name === name) ?? -1];
    return typeof value === 'number' ? value : 0;
  };
  return { source: 'application-insights', appInsights: componentId, requests: count('requests'), failed: count('failed'), http5xx: count('http5xx') };
}

export const monitorCommands: CommandSpec[] = [
  {
    name: 'metrics',
    usage: 'metrics --app <name|id> [--slot <s>] [--since 24h] [--interval <PT1M|PT5M|PT15M|PT30M|PT1H|PT6H|PT12H|P1D>] [--metric <a,b>]',
    description: 'Azure Monitor platform metrics for the app: plan defaults (executions, units, 5xx, instances) or --metric names, checked against the app metric definitions.',
    handler: async (args, { client, now }) => {
      const since = durationFlag(args, 'since', '24h');
      const explicitInterval = stringFlag(args, 'interval');
      if (explicitInterval !== undefined && !INTERVALS.includes(explicitInterval.toUpperCase())) {
        throw new ToolError(EXIT.usage, `--interval must be one of ${INTERVALS.join(', ')}.`);
      }
      const requested = listFlag(args, 'metric').flatMap(item => item.split(',')).map(item => item.trim()).filter(Boolean);
      const app = await target(client, args);
      const site = await client.arm<Site>('GET', app.id, WEB_API_VERSION);
      const plan = site.properties.serverFarmId ? await tryRead(() => client.arm<Plan>('GET', site.properties.serverFarmId as string, WEB_API_VERSION)) : undefined;
      const kind = planKind(site, plan);
      const definitions = (await client.arm<{ value: MetricDefinition[] }>('GET', `${app.id}/providers/Microsoft.Insights/metricDefinitions`, METRICS_API_VERSION)).value ?? [];
      const byName = new Map(definitions.map(item => [item.name.value.toLowerCase(), item]));
      let names: string[];
      let unavailable: string[] = [];
      if (requested.length) {
        const missing = requested.filter(name => !byName.has(name.toLowerCase()));
        if (missing.length) {
          throw new ToolError(EXIT.usage, `The app has no metric named ${missing.join(', ')}.`, {
            data: { available: definitions.map(item => item.name.value).sort() },
            next: ['Pick names from data.available.'],
          });
        }
        names = requested.map(name => (byName.get(name.toLowerCase()) as MetricDefinition).name.value);
      } else {
        const defaults = kind === 'flex-consumption' ? FLEX_DEFAULTS : CLASSIC_DEFAULTS;
        unavailable = defaults.filter(name => !byName.has(name.toLowerCase())).sort();
        names = defaults.filter(name => byName.has(name.toLowerCase())).map(name => (byName.get(name.toLowerCase()) as MetricDefinition).name.value);
        if (kind === 'flex-consumption') {
          const instances = definitions.find(item => item.name.localizedValue?.toLowerCase() === FLEX_INSTANCE_METRIC);
          if (instances) names.push(instances.name.value);
        }
      }
      if (!names.length) {
        throw new ToolError(EXIT.precheck, 'The app reports none of the default metrics.', {
          data: { available: definitions.map(item => item.name.value).sort() },
          next: ['Pass --metric with names from data.available.'],
        });
      }
      const end = now();
      const timespan = `${new Date(end.getTime() - since.ms).toISOString()}/${end.toISOString()}`;
      const wanted = explicitInterval?.toUpperCase() ?? autoInterval(since.ms);
      const chosen = names.map(name => byName.get(name.toLowerCase()) as MetricDefinition);
      if (explicitInterval !== undefined) {
        const unsupported = chosen.filter(item => !supportedGrains(item).includes(wanted));
        if (unsupported.length) {
          throw new ToolError(EXIT.usage, `--interval ${wanted} is not supported by ${unsupported.map(item => `${item.name.value} (${supportedGrains(item).join(', ')})`).join('; ')}.`, {
            next: ['Omit --interval to let the tool pick a supported grain, or pick one listed above.'],
          });
        }
      }
      const groups = new Map<string, { interval: string; aggregation: string; names: string[] }>();
      for (const item of chosen) {
        const grain = explicitInterval !== undefined ? wanted : grainFor(item, wanted);
        const aggregation = aggregationsFor(item);
        const key = `${grain}|${aggregation}`;
        const group = groups.get(key) ?? { interval: grain, aggregation, names: [] };
        group.names.push(item.name.value);
        groups.set(key, group);
      }
      const metrics: MetricSummary[] = [];
      for (const group of groups.values()) {
        const query = new URLSearchParams({ metricnames: group.names.join(','), timespan, interval: group.interval, aggregation: group.aggregation });
        const result = await client.arm<{ value?: MetricSeries[] }>('GET', `${app.id}/providers/Microsoft.Insights/metrics?${query.toString()}`, METRICS_API_VERSION);
        metrics.push(...(result.value ?? []).map(series => summarize(series, byName.get(series.name.value.toLowerCase()), group.interval)));
      }
      const intervals = [...new Set([...groups.values()].map(group => group.interval))];
      const interval = intervals.length === 1 ? intervals[0] : intervals.join('/');
      const findings: Finding[] = [];
      const failed = metrics.filter(metric => metric.error);
      if (failed.length) {
        findings.push({ severity: 'warning', code: 'MetricQueryFailed', message: `Azure Monitor could not return ${failed.map(metric => `${metric.name} (${metric.error})`).join('; ')}.`, fix: 'Retry with --metric for the failed names and a different --interval, or check the metric definition.' });
      }
      const errors = metrics.find(metric => metric.name.toLowerCase() === 'http5xx' && !metric.error);
      if (errors?.value) {
        findings.push({ severity: 'warning', code: 'Http5xx', message: `${errors.value} HTTP 5xx response(s) in the window.`, fix: 'Run `logs query --preset failures` for the same window.' });
      }
      let requests: RequestCounts | undefined;
      if (unavailable.some(name => name.toLowerCase() === 'http5xx')) {
        requests = await tryRead(() => requestCounts(client, app, timespan));
        findings.push({
          severity: 'info',
          code: 'Http5xxUnavailable',
          message: requests
            ? `The ${kind} plan defines no Http5xx platform metric; data.requests counts requests and 5xx from Application Insights for the same window (ingestion can lag 1-5 minutes).`
            : `The ${kind} plan defines no Http5xx platform metric, so these metrics cannot show HTTP server errors.`,
          fix: 'Run `logs query --preset failures` for the same window to see the failed requests.',
        });
        if (requests?.http5xx) {
          findings.push({ severity: 'warning', code: 'Http5xx', message: `${requests.http5xx} HTTP 5xx response(s) in the window (Application Insights).`, fix: 'Run `logs query --preset failures` for the same window.' });
        }
      }
      const answered = metrics.filter(metric => !metric.error);
      if ((answered.length || !metrics.length) && answered.every(metric => metric.value === null)) {
        findings.push({ severity: 'info', code: 'NoMetricData', message: 'No metric data points in the window.', fix: 'Widen --since; metrics can lag a few minutes, and an idle app reports none.' });
      }
      if (!failed.length && metrics.every(metric => metric.value === 0 || metric.value === null) && (requests?.requests ?? 0) === 0) {
        findings.push({ severity: 'info', code: 'RecentDataMayLag', message: `Platform metrics lag about 3 minutes and Application Insights 1-5 minutes. ${RECENT_DATA_ADVICE}` });
      }
      return {
        summary: `${metrics.length} metric(s) for ${app.label} over ${since.iso} at ${interval}.`,
        data: { plan: kind, timespan, interval, metrics, ...(unavailable.length ? { unavailable } : {}), ...(requests ? { requests } : {}) },
        findings,
        next: ['For per-request detail use `logs query`; for instance counts see `docs get inspection/observed-scale-how-many-instances-actually-ran`.'],
      };
    },
  },
  {
    name: 'health',
    usage: 'health --app <name|id> [--slot <s>]',
    description: 'Azure Resource Health for the app (current state and recent non-available events) plus the app state.',
    handler: async (args, { client }) => {
      const app = await target(client, args);
      const site = await client.arm<Site>('GET', app.id, WEB_API_VERSION);
      const base = `${app.siteId}/providers/Microsoft.ResourceHealth/availabilityStatuses`;
      const current = await tryRead(() => client.arm<AvailabilityStatus>('GET', `${base}/current`, RESOURCE_HEALTH_API_VERSION));
      const history = current ? await tryRead(() => client.arm<{ value?: AvailabilityStatus[] }>('GET', base, RESOURCE_HEALTH_API_VERSION)) : undefined;
      const state = site.properties.state ?? 'Unknown';
      const findings: Finding[] = [];
      if (state.toLowerCase() === 'stopped') findings.push({ severity: 'warning', code: 'AppStopped', message: `${app.label} is stopped; no trigger runs.`, fix: 'Start it (R1, operate playbook) if this is not intended.' });
      const availability = current?.properties
        ? { state: current.properties.availabilityState ?? 'Unknown', summary: current.properties.summary, reason: current.properties.reasonType, since: eventTime(current), reported: current.properties.reportedTime, resourceId: app.siteId, scope: app.slot ? 'parent-site' : 'site' }
        : null;
      if (!availability) {
        findings.push({ severity: 'info', code: 'ResourceHealthUnreadable', message: 'Resource Health could not be read (no access, or not reported for this resource).', fix: 'Use `host status` and `logs query` instead.' });
      } else if (availability.state === 'Unavailable') {
        findings.push({ severity: 'error', code: 'ResourceHealthUnavailable', message: `Resource Health: Unavailable. ${availability.summary ?? ''}`.trim() });
      } else if (availability.state === 'Degraded') {
        findings.push({ severity: 'warning', code: 'ResourceHealthDegraded', message: `Resource Health: Degraded. ${availability.summary ?? ''}`.trim() });
      } else if (availability.state === 'Unknown') {
        findings.push({ severity: 'info', code: 'ResourceHealthNotReported', message: `Resource Health reports Unknown. ${availability.summary ?? ''}`.trim(), fix: 'Judge health from `host status`, `metrics`, and `logs query` instead.' });
      }
      const events = (history?.value ?? [])
        .filter(item => item.properties?.availabilityState && !['Available', 'Unknown'].includes(item.properties.availabilityState))
        .slice(0, HISTORY)
        .map(item => ({ state: item.properties?.availabilityState, time: eventTime(item), reason: item.properties?.reasonType, summary: item.properties?.summary }));
      let host: { state?: string; version?: string; errors?: string[] } | null | undefined;
      if (!availability || availability.state === 'Unknown') {
        const status = await tryRead(() => readHostStatus(client, app));
        host = status ? { state: status.state, version: status.version, ...(status.errors?.length ? { errors: status.errors } : {}) } : null;
        if (status?.state && status.state !== 'Running' && state.toLowerCase() !== 'stopped') {
          findings.push({ severity: 'warning', code: 'HostNotRunning', message: `The Functions host is ${status.state}.${status.errors?.length ? ` ${status.errors.join(' ')}` : ''}`, fix: 'Run `logs query --preset errors` for the cause (diagnose playbook).' });
        }
      }
      const hostText = host === undefined ? '' : `; host ${host?.state ?? 'unreadable'}`;
      return {
        summary: `${app.label}: ${state}; Resource Health ${availability?.state ?? 'unavailable'}${hostText}${app.slot ? ' (reported for the production site; Resource Health has no per-slot status)' : ''}.`,
        data: { state, availability, history: events, ...(host !== undefined ? { host } : {}) },
        findings,
        next: ['`host status` shows the Functions host; `metrics` and `logs query` show what ran.'],
      };
    },
  },
];
