import { spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTempDir, removeDir } from './helpers/fs.js';

const ROOT = join(import.meta.dirname, '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'diagnostic-cli', 'arguments.ps1');
const POWERSHELL = process.env.PWSH ?? 'pwsh';
const POWER_SHELL_AVAILABLE = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()']).status === 0;
const BASH = process.env.BASH ?? 'bash';
const BASH_AVAILABLE = spawnSync(BASH, ['--version']).status === 0;
const BASH_PATH = spawnSync(BASH, ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout?.trim() || BASH;
const PYTHON = process.env.PYTHON_BIN ?? 'python3';
const PYTHON_PATH = spawnSync(PYTHON, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).stdout?.trim() || PYTHON;
const SCRIPTS = [
  ['azure-functions-inventory', 'get-functionapp-inventory.ps1'],
  ['azure-functions-health-status', 'get-functionapp-health-status.ps1'],
] as const;
const RESOURCE_ID = '/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg_(qa).eu-01/providers/Microsoft.Web/sites/sample-app';
const PLAN_ID = '/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg_(qa).eu-01/providers/Microsoft.Web/serverfarms/plan-qa';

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

function runBash(skill: string, file: string, args: string[] = [], overrides: Record<string, string> = {}, mock = true): Result {
  const temp = createTempDir('diagnostic-bash-');
  try {
    const calls = join(temp, 'calls');
    const bodies = join(temp, 'bodies');
    const az = join(temp, 'az');
    if (mock) {
      writeFileSync(az, readFileSync(join(ROOT, 'tests', 'fixtures', 'diagnostic-cli', 'az-mock.py')));
      chmodSync(az, 0o755);
    }
    writeFileSync(calls, '');
    writeFileSync(bodies, '');
    const result = spawnSync(mock ? BASH : BASH_PATH, [scriptPath(skill, file.replace('.ps1', '.sh')), ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: mock ? `${temp}${delimiter}${process.env.PATH ?? ''}` : temp,
        PYTHON_BIN: mock ? PYTHON : PYTHON_PATH,
        DIAGNOSTIC_CALLS: calls,
        DIAGNOSTIC_BODIES: bodies,
        ...overrides,
      },
    });
    if (result.error) throw result.error;
    return {
      output: result.stdout,
      exitCode: result.status ?? 1,
      calls: readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as string[]),
      bodies: readFileSync(bodies, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { url: string; query: string }),
    };
  } finally {
    removeDir(temp);
  }
}

describe('diagnostic CLI arguments', () => {
  it('keeps the generated copies aligned with the canonical scripts', () => {
    for (const [skill, file] of SCRIPTS) {
      for (const shellFile of [file, file.replace('.ps1', '.sh')]) {
        const canonical = readFileSync(scriptPath(skill, shellFile), 'utf8');
        for (const base of [join('.github', 'plugins', 'azure-functions-skills', 'skills'), join('starter', 'functions', 'skills')]) {
          expect(readFileSync(join(ROOT, base, skill, 'scripts', shellFile), 'utf8')).toBe(canonical);
        }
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

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('rejects invalid ARM resource IDs before using them in %s', (skill, file) => {
    for (const value of ['not-an-arm-id', 'https://example.test/resource', `${RESOURCE_ID}?extra=true`, RESOURCE_ID.replace('sample-app', '../sample-app')]) {
      const result = run(skill, file, { ResourceIdOverride: value });
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.output)).toMatchObject({ error: 'Invalid ARM resource ID', resourceId: value });
      expect(result.calls.some(([command]) => command === 'rest')).toBe(false);
    }
    const wrongApp = run(skill, file, { ResourceIdOverride: RESOURCE_ID.replace('sample-app', 'different-app') });
    expect(wrongApp.exitCode).toBe(1);
    expect(JSON.parse(wrongApp.output)).toMatchObject({ error: 'ARM resource ID does not match the requested Function App' });
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('accepts case-insensitive ARM paths and equivalent Unicode app names in %s', (skill, file) => {
    const mixedCase = RESOURCE_ID.replace('/subscriptions/', '/SUBSCRIPTIONS/').replace('/resourceGroups/', '/RESOURCEGROUPS/').replace('/providers/', '/PROVIDERS/').replace('Microsoft.Web', 'microsoft.web').replace('/sites/', '/SITES/');
    const cased = run(skill, file, { ResourceIdOverride: mixedCase });
    expect(cased.exitCode).toBe(0);

    const unicode = run(skill, file, { AppName: 'café-app', ResourceIdOverride: RESOURCE_ID.replace('sample-app', 'xn--caf-app-dya') });
    expect(unicode.exitCode).toBe(0);
    expect(JSON.parse(unicode.output).resource).toMatchObject({ name: 'café-app', id: RESOURCE_ID.replace('sample-app', 'xn--caf-app-dya') });
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('checks ARM subscription and resource group metadata in %s', (skill, file) => {
    const invalidSubscription = run(skill, file, { MetadataSubscriptionId: 'not-a-guid' });
    expect(invalidSubscription.exitCode).toBe(1);
    expect(JSON.parse(invalidSubscription.output)).toMatchObject({ error: 'Invalid ARM subscription ID' });
    expect(invalidSubscription.calls.some(([command]) => command === 'rest')).toBe(false);

    const wrongSubscription = run(skill, file, { MetadataSubscriptionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
    expect(wrongSubscription.exitCode).toBe(1);
    expect(JSON.parse(wrongSubscription.output)).toMatchObject({ error: 'ARM subscription ID does not match resource ID' });

    const wrongGroup = run(skill, file, { MetadataResourceGroup: 'another-group' });
    expect(wrongGroup.exitCode).toBe(1);
    expect(JSON.parse(wrongGroup.output)).toMatchObject({ error: 'ARM resource group does not match resource ID' });

    const supplied = run(skill, file, { SubscriptionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
    expect(supplied.exitCode).toBe(1);
    expect(JSON.parse(supplied.output)).toMatchObject({ error: 'ARM subscription ID does not match resource ID' });
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('rejects invalid plan IDs without requesting them in %s', (skill, file) => {
    for (const value of ['invalid-plan', `${PLAN_ID}?extra=true`, PLAN_ID.replace('serverfarms', 'sites')]) {
      const result = run(skill, file, { PlanIdOverride: value });
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.output)).toMatchObject({ error: 'Invalid ARM plan ID', planId: value });
      expect(result.calls.some((args) => args.some((arg) => arg.includes(value)))).toBe(false);
    }
  });

  it.skipIf(!POWER_SHELL_AVAILABLE)('checks optional ARM IDs and the workspace customer ID in health', () => {
    const [skill, file] = SCRIPTS[1];
    const invalidAi = run(skill, file, { AiIdOverride: 'invalid-ai' });
    expect(invalidAi.exitCode).toBe(1);
    expect(JSON.parse(invalidAi.output)).toMatchObject({ error: 'Invalid ARM Application Insights ID' });
    expect(invalidAi.calls.some(([command, action]) => command === 'resource' && action === 'show')).toBe(false);

    const aiBase = `/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg_(qa).eu-01/providers/Microsoft.Insights/components/`;
    for (const name of ['ai+qa', 'ai[qa]']) {
      const valid = run(skill, file, { AiIdOverride: aiBase + name });
      expect(valid.exitCode).toBe(0);
      expect(valid.calls.some((args) => args[0] === 'resource' && args[1] === 'show' && args.includes(aiBase + name))).toBe(true);
    }
    for (const name of ['ai%qa', 'ai-qa.']) {
      const rejected = run(skill, file, { AiIdOverride: aiBase + name });
      expect(rejected.exitCode).toBe(1);
      expect(JSON.parse(rejected.output)).toMatchObject({ error: 'Invalid ARM Application Insights ID' });
    }

    const invalidWorkspace = run(skill, file, { WorkspaceIdOverride: 'invalid-workspace' });
    expect(invalidWorkspace.exitCode).toBe(1);
    expect(JSON.parse(invalidWorkspace.output)).toMatchObject({ error: 'Invalid ARM workspace ID' });
    expect(invalidWorkspace.calls.some(([command, action]) => command === 'monitor' && action === 'log-analytics')).toBe(false);

    const invalidCustomer = run(skill, file, { CustomerIdOverride: 'invalid-customer' });
    expect(invalidCustomer.exitCode).toBe(1);
    expect(JSON.parse(invalidCustomer.output)).toMatchObject({ error: 'Invalid Log Analytics workspace ID' });
    expect(invalidCustomer.bodies).toEqual([]);
  });

  it.skipIf(!POWER_SHELL_AVAILABLE).each(SCRIPTS)('rejects control characters in subscription input in %s', (skill, file) => {
    const result = run(skill, file, { SubscriptionId: 'subscription\nname' });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({ error: 'Invalid Azure subscription input' });
    expect(result.calls).toEqual([]);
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

  it.skipIf(!POWER_SHELL_AVAILABLE)('rejects a nonpositive health window before calling Azure', () => {
    const result = run(SCRIPTS[1][0], SCRIPTS[1][1], { Hours: '0' });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({ error: 'Hours must be a positive integer' });
    expect(result.calls).toEqual([]);
  });

  it.skipIf(!BASH_AVAILABLE).each(SCRIPTS)('quotes Bash arguments and preserves ARM values in %s', (skill, file) => {
    const result = runBash(skill, file, ['-a', 'sample-app', '-g', 'rg_(qa).eu-01', '-s', "Team's Subscription (QA)"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.output).resource).toMatchObject({ name: 'sample-app', resourceGroup: 'rg_(qa).eu-01' });
    expect(findCall(result, ['account', 'set'])).toEqual(['account', 'set', '--subscription', "Team's Subscription (QA)"]);
    expect(findCall(result, ['graph', 'query'])).toEqual([
      'graph', 'query', '-q',
      "Resources | where type =~ 'microsoft.web/sites' and name =~ 'sample-app' and resourceGroup =~ 'rg_(qa).eu-01' | project name, id, resourceGroup, subscriptionId, location, kind, properties | take 1",
      '-o', 'json',
    ]);
    expect(findCall(result, ['functionapp', 'function', 'list'])).toEqual([
      'functionapp', 'function', 'list', '-g', 'rg_(qa).eu-01', '-n', 'sample-app', '-o', 'json',
    ]);
    expect(findCall(result, ['rest', '--method', 'get', '--url']).at(4)).toContain('/resourceGroups/rg_(qa).eu-01/');
  });

  it.skipIf(!BASH_AVAILABLE).each(SCRIPTS)('reports when Azure CLI is unavailable in Bash %s', (skill, file) => {
    const result = runBash(skill, file, ['-a', 'sample-app'], {}, false);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({ error: 'Azure CLI (az) is required' });
    expect(result.calls).toEqual([]);
  });

  it.skipIf(!BASH_AVAILABLE).each(SCRIPTS)('rejects invalid ARM IDs before Bash uses them in %s', (skill, file) => {
    for (const value of ['not-an-arm-id', 'https://example.test/resource', `${RESOURCE_ID}?extra=true`, RESOURCE_ID.replace('sample-app', '../sample-app')]) {
      const result = runBash(skill, file, ['-a', 'sample-app'], { MOCK_RESOURCE_ID: value });
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.output)).toMatchObject({ error: 'Invalid ARM resource ID', resourceId: value });
      expect(result.calls.some(([command]) => command === 'rest')).toBe(false);
    }
    const wrongApp = runBash(skill, file, ['-a', 'sample-app'], { MOCK_RESOURCE_ID: RESOURCE_ID.replace('sample-app', 'different-app') });
    expect(wrongApp.exitCode).toBe(1);
    expect(JSON.parse(wrongApp.output)).toMatchObject({ error: 'ARM resource ID does not match the requested Function App' });
  });

  it.skipIf(!BASH_AVAILABLE).each(SCRIPTS)('accepts equivalent Unicode app names in Bash ARM paths in %s', (skill, file) => {
    const result = runBash(skill, file, ['-a', 'café-app'], {
      MOCK_APP_NAME: 'café-app',
      MOCK_RESOURCE_ID: RESOURCE_ID.replace('sample-app', 'xn--caf-app-dya'),
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.output).resource).toMatchObject({ name: 'café-app', id: RESOURCE_ID.replace('sample-app', 'xn--caf-app-dya') });
  });

  it.skipIf(!BASH_AVAILABLE).each(SCRIPTS)('rejects invalid Bash ARM metadata and leading-option values are preserved in %s', (skill, file) => {
    const invalidPlan = runBash(skill, file, ['-a', 'sample-app'], { MOCK_PLAN_ID: 'invalid-plan' });
    expect(invalidPlan.exitCode).toBe(1);
    expect(JSON.parse(invalidPlan.output)).toMatchObject({ error: 'Invalid ARM plan ID' });
    expect(invalidPlan.calls.some((args) => args.some((arg) => arg.includes('invalid-plan')))).toBe(false);

    const wrongSubscription = runBash(skill, file, ['-a', 'sample-app'], { MOCK_METADATA_SUBSCRIPTION: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
    expect(wrongSubscription.exitCode).toBe(1);
    expect(JSON.parse(wrongSubscription.output)).toMatchObject({ error: 'ARM subscription ID does not match resource ID' });

    const leading = runBash(skill, file, ['-a', 'sample-app', '-g', '-Group(QA)', '-s', '-preview'], { MOCK_RESOURCE_GROUP: '-Group(QA)' });
    expect(leading.exitCode).toBe(0);
    expect(findCall(leading, ['account', 'set'])).toContain('--subscription=-preview');
    expect(findCall(leading, ['functionapp', 'function', 'list'])).toContain('--resource-group=-Group(QA)');
  });

  it.skipIf(!BASH_AVAILABLE)('checks Bash health metadata and time-window inputs', () => {
    const [skill, file] = SCRIPTS[1];
    const invalidAi = runBash(skill, file, ['-a', 'sample-app'], { MOCK_AI_ID: 'invalid-ai' });
    expect(invalidAi.exitCode).toBe(1);
    expect(JSON.parse(invalidAi.output)).toMatchObject({ error: 'Invalid ARM Application Insights ID' });
    expect(invalidAi.calls.some(([command, action]) => command === 'resource' && action === 'show')).toBe(false);

    const aiBase = `/subscriptions/11111111-2222-3333-4444-555555555555/resourceGroups/rg_(qa).eu-01/providers/Microsoft.Insights/components/`;
    for (const name of ['ai+qa', 'ai[qa]']) {
      const valid = runBash(skill, file, ['-a', 'sample-app'], { MOCK_AI_ID: aiBase + name });
      expect(valid.exitCode).toBe(0);
      expect(valid.calls.some((args) => args[0] === 'resource' && args[1] === 'show' && args.includes(aiBase + name))).toBe(true);
    }
    for (const name of ['ai%qa', 'ai-qa.']) {
      const rejected = runBash(skill, file, ['-a', 'sample-app'], { MOCK_AI_ID: aiBase + name });
      expect(rejected.exitCode).toBe(1);
      expect(JSON.parse(rejected.output)).toMatchObject({ error: 'Invalid ARM Application Insights ID' });
    }

    const invalidWorkspace = runBash(skill, file, ['-a', 'sample-app'], { MOCK_WORKSPACE_ID: 'invalid-workspace' });
    expect(invalidWorkspace.exitCode).toBe(1);
    expect(JSON.parse(invalidWorkspace.output)).toMatchObject({ error: 'Invalid ARM workspace ID' });
    expect(invalidWorkspace.calls.some(([command, action]) => command === 'monitor' && action === 'log-analytics')).toBe(false);

    const invalidCustomer = runBash(skill, file, ['-a', 'sample-app'], { MOCK_CUSTOMER_ID: 'invalid-customer' });
    expect(invalidCustomer.exitCode).toBe(1);
    expect(JSON.parse(invalidCustomer.output)).toMatchObject({ error: 'Invalid Log Analytics workspace ID' });
    expect(invalidCustomer.bodies).toEqual([]);

    const invalidHours = runBash(skill, file, ['-a', 'sample-app', '-H', '0']);
    expect(invalidHours.exitCode).toBe(1);
    expect(JSON.parse(invalidHours.output)).toMatchObject({ error: 'Hours must be a positive integer' });
    expect(invalidHours.calls).toEqual([]);
  });
});
