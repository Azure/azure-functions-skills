import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'diagnostic-cli', 'arguments.ps1');
const POWERSHELL = process.env.PWSH ?? 'pwsh';
const POWER_SHELL_AVAILABLE = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()']).status === 0;
const SCRIPTS = [
  ['azure-functions-inventory', 'get-functionapp-inventory.ps1'],
  ['azure-functions-health-status', 'get-functionapp-health-status.ps1'],
] as const;

interface Result {
  output: string;
  exitCode: number;
  calls: string[][];
  bodies: Array<{ url: string; query: string }>;
}

function scriptPath(skill: string, file: string): string {
  return join(ROOT, 'templates', 'skills', skill, 'scripts', file);
}

function run(skill: string, file: string, options: Record<string, string> = {}): Result {
  const args = ['-NoProfile', '-NonInteractive', '-File', FIXTURE, '-ScriptPath', scriptPath(skill, file)];
  for (const [name, value] of Object.entries(options)) args.push(`-${name}`, value);
  const result = spawnSync(POWERSHELL, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, TEMP: ROOT, TMPDIR: ROOT },
  });
  const marker = 'DIAGNOSTIC_RESULT=';
  const line = result.stdout.split('\n').find((value) => value.startsWith(marker));
  if (!line) throw new Error(`PowerShell output missing result (${result.status}): ${result.stdout}\n${result.stderr}`);
  const payload = JSON.parse(line.slice(marker.length)) as Result;
  expect(result.status).toBe(payload.exitCode);
  return payload;
}

function findCall(result: Result, prefix: string[]): string[] {
  const call = result.calls.find((args) => prefix.every((value, index) => args[index] === value));
  if (!call) throw new Error(`Missing call ${prefix.join(' ')}: ${JSON.stringify(result.calls)}`);
  return call;
}

describe('diagnostic CLI arguments', () => {
  it('keeps the generated copies aligned with the canonical scripts', () => {
    for (const [skill, file] of SCRIPTS) {
      const canonical = readFileSync(scriptPath(skill, file), 'utf8');
      for (const base of [join('.github', 'plugins', 'azure-functions-skills', 'skills'), join('starter', 'functions', 'skills')]) {
        expect(readFileSync(join(ROOT, base, skill, 'scripts', file), 'utf8')).toBe(canonical);
      }
    }
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('passes names, flags and output unchanged in %s', (skill, file) => {
    const result = run(skill, file, {
      AppName: 'sample-app',
      ResourceGroup: 'rg_(qa).eu-01',
      SubscriptionId: "Team's Subscription (QA)",
    });

    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.output);
    expect(output.resource).toMatchObject({ name: 'sample-app', resourceGroup: 'rg_(qa).eu-01' });
    expect(output.triggers.functions).toEqual([{ function: 'hello', trigger: 'httpTrigger', disabled: false }]);
    expect(findCall(result, ['account', 'set'])).toEqual(['account', 'set', '--subscription', "Team's Subscription (QA)"]);
    expect(findCall(result, ['graph', 'query'])).toEqual([
      'graph', 'query', '-q',
      "Resources | where type =~ 'microsoft.web/sites' and name =~ 'sample-app' and resourceGroup =~ 'rg_(qa).eu-01' | project name, id, resourceGroup, subscriptionId, location, kind, properties",
      '-o', 'json',
    ]);
    expect(findCall(result, ['functionapp', 'function', 'list'])).toEqual([
      'functionapp', 'function', 'list', '-g', 'rg_(qa).eu-01', '-n', 'sample-app', '-o', 'json',
    ]);
    expect(findCall(result, ['rest', '--method', 'get', '--url']).at(4)).toContain('/resourceGroups/rg_(qa).eu-01/');
    if (skill === 'azure-functions-inventory') {
      expect(output.selectedSettings).toEqual([
        { name: 'FUNCTIONS_WORKER_RUNTIME', hasValue: true, value: 'node' },
        { name: 'AzureWebJobsStorage', hasValue: true, value: '***redacted***' },
      ]);
      expect(findCall(result, ['resource', 'list', '-g'])).toEqual([
        'resource', 'list', '-g', 'rg_(qa).eu-01', '--query', '[].{name:name,type:type,location:location,sku:sku.name}', '-o', 'json',
      ]);
    } else {
      expect(output.resourceHealth).toMatchObject({ availabilityState: 'Available' });
      expect(output.metrics).toEqual([{ name: 'InstanceCount', unit: 'Count', totalSum: 2, averageMax: 1, nonZeroTotalBucketCount: 1, nonZeroAverageBucketCount: 1 }]);
      expect(findCall(result, ['monitor', 'metrics', 'list'])).toEqual([
        'monitor', 'metrics', 'list', '--resource', '/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg_(qa).eu-01/providers/Microsoft.Web/sites/sample-app',
        '--metric', 'InstanceCount,CpuPercentage,AverageMemoryWorkingSet,OnDemandFunctionExecutionCount,OnDemandFunctionExecutionUnits,AlwaysReadyFunctionExecutionCount,AlwaysReadyFunctionExecutionUnits,AlwaysReadyUnits',
        '--interval', 'PT1H', '--aggregation', 'Average', 'Total', '-o', 'json',
      ]);
      expect(findCall(result, ['monitor', 'activity-log', 'list'])).toEqual([
        'monitor', 'activity-log', 'list', '--resource-id', '/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg_(qa).eu-01/providers/Microsoft.Web/sites/sample-app',
        '--offset', '24h', '--max-events', '20', '-o', 'json',
      ]);
      expect(result.bodies).toHaveLength(5);
      expect(result.bodies[0].query).toContain('ago(7d)');
      expect(result.bodies.slice(1).every(({ query }) => query.includes('ago(24h)'))).toBe(true);
      expect(result.bodies.every(({ url }) => url === 'https://api.loganalytics.io/v1/workspaces/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/query')).toBe(true);
    }
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('rejects invalid names before calling Azure in %s', (skill, file) => {
    const invalidApp = run(skill, file, { AppName: "O'Brien" });
    expect(invalidApp.exitCode).toBe(1);
    expect(JSON.parse(invalidApp.output)).toMatchObject({ error: 'Invalid Function App name', appName: "O'Brien" });
    expect(invalidApp.calls).toEqual([]);

    const invalidGroup = run(skill, file, { ResourceGroup: "Team's Group" });
    expect(invalidGroup.exitCode).toBe(1);
    expect(JSON.parse(invalidGroup.output)).toMatchObject({ error: 'Invalid resource group name', resourceGroup: "Team's Group" });
    expect(invalidGroup.calls).toEqual([]);
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('reports when Azure CLI is unavailable in %s', (skill, file) => {
    const result = run(skill, file, { Mode: 'missing-cli' });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.output)).toEqual({ error: 'Azure CLI (az) is required', appName: 'sample-app' });
    expect(result.calls).toEqual([]);
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('supports Unicode names and leading hyphens in valid resource groups in %s', (skill, file) => {
    const result = run(skill, file, { AppName: 'café-app', ResourceGroup: '-Group(QA)', SubscriptionId: '-preview' });
    expect(result.exitCode).toBe(0);
    expect(findCall(result, ['graph', 'query'])[2]).toBe('-q');
    expect(findCall(result, ['graph', 'query'])[3]).toContain("name =~ 'café-app'");
    expect(findCall(result, ['functionapp', 'function', 'list'])).toContain('--resource-group=-Group(QA)');
    expect(findCall(result, ['account', 'set'])).toContain('--subscription=-preview');
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('escapes KQL string values in %s', (skill, file) => {
    const result = run(skill, file, { Mode: 'literal' });
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe("'O\\'Brien\\\\logs\\r\\n\\tend'");
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('falls back from a failed graph lookup and exits if no resource is found in %s', (skill, file) => {
    const fallback = run(skill, file, { SubscriptionId: 'sub', Failure: 'graph' });
    expect(fallback.exitCode).toBe(0);
    expect(findCall(fallback, ['resource', 'list', '--name'])).toEqual([
      'resource', 'list', '--name', 'sample-app', '--resource-type', 'Microsoft.Web/sites', '-o', 'json',
    ]);

    const missing = run(skill, file, { SubscriptionId: 'sub', Failure: 'missing' });
    expect(missing.exitCode).toBe(1);
    expect(JSON.parse(missing.output)).toEqual({ error: 'Function App not found', appName: 'sample-app' });
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('retains caller context and reads missing resource fields from the ID in %s', (skill, file) => {
    const result = run(skill, file, { SubscriptionId: 'sub', Failure: 'missing-fields' });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.output).resource).toMatchObject({ subscriptionId: 'sub', resourceGroup: 'rg_(qa).eu-01' });
    expect(result.calls.filter(([command]) => command === 'account')).toHaveLength(2);
    expect(findCall(result, ['functionapp', 'function', 'list'])).toContain('rg_(qa).eu-01');
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('does not treat nonzero output as data and retains optional gaps in %s', (skill, file) => {
    const site = run(skill, file, { Failure: 'site' });
    expect(site.exitCode).toBe(0);
    expect(findCall(site, ['functionapp', 'show'])).toContain('sample-app');
    expect(JSON.parse(site.output).resource.location).toBe('eastus');

    const malformed = run(skill, file, { Failure: 'invalid-site' });
    expect(malformed.exitCode).toBe(0);
    expect(findCall(malformed, ['functionapp', 'show'])).toContain('sample-app');

    const functions = run(skill, file, { Failure: 'functions' });
    expect(functions.exitCode).toBe(0);
    expect(JSON.parse(functions.output).triggers).toEqual({ counts: [], functions: [] });

    if (skill === 'azure-functions-health-status') {
      const optional = run(skill, file, { Failure: 'activity' });
      expect(optional.exitCode).toBe(0);
      expect(JSON.parse(optional.output).activityLog).toEqual([]);
    } else {
      const optional = run(skill, file, { Failure: 'private' });
      expect(optional.exitCode).toBe(0);
      expect(JSON.parse(optional.output).network.privateEndpointConnectionCount).toBe(0);
    }

    const account = run(skill, file, { SubscriptionId: 'sub', Failure: 'account' });
    expect(account.exitCode).toBe(1);
    expect(JSON.parse(account.output)).toMatchObject({ error: 'Unable to select Azure subscription', subscriptionId: 'sub' });
    expect(account.calls.some(([command]) => command === 'graph')).toBe(false);
  });

  it.skipIf(!POWER_SHELL_AVAILABLE)('passes a custom health window to each query', () => {
    const result = run(SCRIPTS[1][0], SCRIPTS[1][1], { Hours: '48' });
    expect(result.exitCode).toBe(0);
    expect(findCall(result, ['monitor', 'activity-log', 'list'])).toContain('48h');
    expect(result.bodies.slice(1).every(({ query }) => query.includes('ago(48h)'))).toBe(true);
  });
});
