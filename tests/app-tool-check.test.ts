import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runCli } from '../src/tools/app/cli.js';
import { normalizeVersion, parseFunctionAppStacks, recommendTarget } from '../src/tools/app/lifecycle.js';
import { createTempDir, removeDir } from './helpers/fs.js';
import { APP_ID, SUB, deps, envelope, fakeFetch, on, sequence, type Call, type Route } from './helpers/fake-azure.js';

const REFERENCES = join(process.cwd(), 'templates', 'skills', 'azure-functions', 'references');
const TEMP_DIRS: string[] = [];
afterEach(() => {
  while (TEMP_DIRS.length) removeDir(TEMP_DIRS.pop() as string);
});

interface CheckFinding {
  code: string;
  severity: string;
  status?: string;
  deadline?: string | null;
  source?: string | null;
  evidence?: { file?: string; line?: number; value?: string; property?: string }[];
}

function project(files: Record<string, string>, options: { git?: boolean } = {}): string {
  const root = createTempDir('af-check-');
  TEMP_DIRS.push(root);
  if (options.git) mkdirSync(join(root, '.git'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

function codes(output: unknown): string[] {
  return (envelope(output).findings as CheckFinding[]).map(finding => finding.code).sort();
}

function find(output: unknown, code: string): CheckFinding | undefined {
  return (envelope(output).findings as CheckFinding[]).find(finding => finding.code === code);
}

const HOST = JSON.stringify({ version: '2.0', extensionBundle: { id: 'Microsoft.Azure.Functions.ExtensionBundle', version: '[4.*, 5.0.0)' } });
const SETTINGS = (values: Record<string, string>): string => JSON.stringify({ IsEncrypted: false, Values: values });

const STACKS = {
  value: [
    {
      name: 'python',
      properties: {
        majorVersions: [{
          minorVersions: [
            { value: '3.15', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.15', endOfLifeDate: '2031-10-31T00:00:00Z', isPreview: true } } },
            { value: '3.14', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.14', isDefault: true, endOfLifeDate: null, Sku: [{ skuCode: 'FC1' }] } } },
            { value: '3.16', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.16', Sku: [{ skuCode: 'Dedicated' }] } } },
            { value: '3.17', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.17', isHidden: true, Sku: [{ skuCode: 'FC1' }] } } },
            { value: '3.18', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.18', isDeprecated: true, Sku: [{ skuCode: 'FC1' }] } } },
            { value: '3.19', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.19', isPreview: true, Sku: [{ skuCode: 'FC1' }] } } },
            { value: '3.21', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.21', isDefault: true, endOfLifeDate: '2026-06-30', Sku: [{ skuCode: 'FC1' }] } } },
            { value: '3.20', stackSettings: { windowsRuntimeSettings: { runtimeVersion: '3.20', Sku: [{ skuCode: 'Dedicated' }] } } },
            { value: '3.13', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.13', Sku: [{ skuCode: 'Y1' }] } } },
            { value: '3.12', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.12', isDefault: true, Sku: [{ skuCode: 'Y1' }] } } },
            { value: '3.11', stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Python|3.11', endOfLifeDate: '2027-10-31T00:00:00Z' } } },
          ],
        }],
      },
    },
    {
      name: 'node',
      properties: {
        majorVersions: [{
          minorVersions: [{
            value: '20',
            stackSettings: {
              linuxRuntimeSettings: { runtimeVersion: 'Node|20', endOfLifeDate: '2026-04-30T00:00:00Z' },
              windowsRuntimeSettings: { runtimeVersion: '~20', endOfLifeDate: '2026-03-01T00:00:00Z' },
            },
          }],
        }],
      },
    },
    { name: 'custom', properties: { majorVersions: [] } },
  ],
};

describe('lifecycle data', () => {
  it('normalizes runtime versions to lifecycle keys', () => {
    expect(normalizeVersion('dotnet', 'DOTNET-ISOLATED|8.0')).toBe('net8.0');
    expect(normalizeVersion('dotnet', 'v4.0')).toBeNull();
    expect(normalizeVersion('dotnet', '3.1')).toBe('netcoreapp3.1');
    expect(normalizeVersion('node', '~20')).toBe('20');
    expect(normalizeVersion('java', '1.8')).toBe('8');
    expect(normalizeVersion('python', 'Python|3.11')).toBe('3.11');
    expect(normalizeVersion('powershell', '~7')).toBe('7');
  });

  it('keeps OS-specific dates and metadata and retains entries without dates', () => {
    const versions = parseFunctionAppStacks(STACKS);
    expect(versions.node).toMatchObject([
      { version: '20', end: '2026-04-30', os: ['linux'] },
      { version: '20', end: '2026-03-01', os: ['windows'] },
    ]);
    expect(versions.python).toEqual(expect.arrayContaining([
      expect.objectContaining({ version: '3.15', preview: true }),
      expect.objectContaining({ version: '3.14', end: null, default: true, plans: { linux: ['FC1'] } }),
    ]));
  });

  it('recommends only supported upgrades for the exact OS and plan', () => {
    const entries = parseFunctionAppStacks(STACKS, '2026-01-02').python ?? [];
    expect(recommendTarget('python', '3.10', { os: 'linux', plan: 'flex-consumption' }, entries)).toMatchObject({
      candidates: [{ version: '3.14', reason: 'azure-default' }],
    });
    expect(recommendTarget('python', '3.10', { os: 'linux', plan: 'linux-consumption' }, entries)).toMatchObject({
      candidates: [{ version: '3.12', reason: 'azure-default' }, { version: '3.13', reason: 'newest-supported' }],
    });
    expect(recommendTarget('python', '3.10', { os: 'linux' }, entries)).toMatchObject({ compatibility: 'unknown', candidates: [] });
  });

  it('recognizes upgrades from .NET Core versions to modern .NET', () => {
    expect(recommendTarget('dotnet', 'netcoreapp3.1', { os: 'windows', plan: 'premium' }, [
      { version: 'net10.0', end: null, status: 'supported', os: ['windows'], plans: { windows: ['ElasticPremium'] } },
    ])).toMatchObject({ candidates: [{ version: 'net10.0', reason: 'newest-supported' }] });
  });
});

describe('lifecycle command', () => {
  it('reads config only for unknown non-Flex runtimes in resource-group inventory', async () => {
    const calls: Call[] = [];
    const sitesPath = `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Web/sites`;
    const configPath = `${sitesPath}/config-only/config/web`;
    const routes = [
      on('GET', '/providers/Microsoft.Web/functionAppStacks', STACKS),
      on('GET', `${sitesPath}?`, { value: [
        { id: `${sitesPath}/flex`, name: 'flex', kind: 'functionapp,linux', properties: { sku: 'FlexConsumption', functionAppConfig: { runtime: { name: 'python', version: '3.9' } } } },
        { id: `${sitesPath}/legacy`, name: 'legacy', kind: 'functionapp', properties: { sku: 'Dynamic', siteConfig: { windowsFxVersion: 'Node|20' } } },
        { id: `${sitesPath}/config-only`, name: 'config-only', kind: 'functionapp', properties: { sku: 'Dynamic', siteConfig: {} } },
        { name: 'unidentified', kind: 'functionapp', properties: {} },
        { id: `${sitesPath}/not-a-function`, name: 'not-a-function', kind: 'app', properties: {} },
      ] }),
      on('GET', configPath, { properties: { windowsFxVersion: 'Node|18' } }),
    ];
    const result = await runCli(['lifecycle', '--resource-group', 'rg-demo'], deps(fakeFetch(routes, calls), {
      referencesDir: REFERENCES,
      run: async (command, args) => {
        expect([command, ...args]).toEqual(['az', 'account', 'show', '--query', 'id', '--output', 'tsv']);
        return { ok: true, stdout: SUB, stderr: '' };
      },
    }));
    expect(result.exitCode).toBe(0);
    expect(envelope(result.output).data).toMatchObject({ apps: [
      { name: 'flex', language: 'python', version: '3.9', plan: 'flex-consumption', os: 'linux', status: 'unsupported', candidates: [{ version: '3.14', reason: 'azure-default' }] },
      { name: 'legacy', language: 'node', version: '20', plan: 'windows-consumption', os: 'windows', status: 'eol-scheduled', end: '2026-03-01', candidates: [] },
      { name: 'config-only', language: 'node', version: '18', status: 'unsupported', end: '2025-04-30' },
      { name: 'unidentified', language: null, version: null, plan: null, os: 'windows', status: 'unknown', end: null, candidates: [] },
    ] });
    expect(calls.filter(call => call.url.includes('management.azure.com')).map(call => new URL(call.url).pathname).sort()).toEqual([
      '/providers/Microsoft.Web/functionAppStacks', sitesPath, configPath,
    ]);
  });

  it('caps resource-group config reads and leaves unavailable runtimes unknown', async () => {
    const calls: Call[] = [];
    const path = `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Web/sites`;
    const sites = Array.from({ length: 22 }, (_, i) => ({
      id: `${path}/app-${i}`, name: `app-${i}`, kind: 'functionapp', properties: { sku: 'Standard' },
    }));
    const result = await runCli(['lifecycle', '--resource-group', 'rg-demo', '--subscription', SUB, '--offline'],
      deps(fakeFetch([on('GET', `${path}?`, { value: sites }), on('GET', '/config/web', {}, 403)], calls), { referencesDir: REFERENCES }));
    const data = envelope(result.output).data as { apps: { status: string }[] };
    expect(data.apps).toHaveLength(22);
    expect(data.apps.every(app => app.status === 'unknown')).toBe(true);
    expect(calls.filter(call => new URL(call.url).pathname.endsWith('/config/web'))).toHaveLength(20);
  });
  it('reports support status from the bundled snapshot when offline', async () => {
    const result = await runCli(['lifecycle', '--lang', 'node', '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(result.exitCode).toBe(0);
    const data = envelope(result.output).data as { provenance: Record<string, string>; languages: Record<string, { version: string; status: string }[]> };
    expect(data.provenance).toMatchObject({ snapshot: expect.any(String), published: 'skipped', live: 'skipped' });
    expect(Object.keys(data.languages)).toEqual(['node']);
    const status = Object.fromEntries(data.languages.node.map(entry => [entry.version, entry.status]));
    expect(status).toMatchObject({ '18': 'unsupported', '20': 'eol-scheduled', '24': 'supported' });
  });

  it('prefers live dates from functionAppStacks and ignores a missing published copy', async () => {
    const routes: Route[] = [on('GET', '/providers/Microsoft.Web/functionAppStacks', STACKS)];
    const result = await runCli(['lifecycle', '--lang', 'python'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    const data = envelope(result.output).data as { provenance: Record<string, string>; languages: Record<string, { version: string; end: string | null; preview?: boolean }[]> };
    expect(data.provenance).toMatchObject({ published: 'unavailable', live: 'used' });
    expect(data.languages.python.find(entry => entry.version === '3.15')).toMatchObject({ end: '2031-10-31', preview: true });
    expect(data.languages.python.find(entry => entry.version === '3.6')).toMatchObject({ end: '2021-12-23' });
  });

  it('keeps snapshot deadlines when live metadata omits the date or only covers another OS', async () => {
    const stacks = { value: [{ name: 'node', properties: { majorVersions: [{ minorVersions: [{
      stackSettings: { linuxRuntimeSettings: { runtimeVersion: 'Node|18' } },
    }] }] } }] };
    const result = await runCli(['lifecycle', '--lang', 'node'], deps(fakeFetch([
      on('GET', '/providers/Microsoft.Web/functionAppStacks', stacks),
    ]), { referencesDir: REFERENCES }));
    const data = envelope(result.output).data as { languages: { node: { version: string }[] } };
    expect(data.languages.node.filter(entry => entry.version === '18')).toEqual(expect.arrayContaining([
      expect.objectContaining({ os: ['linux'], end: '2025-04-30', status: 'unsupported' }),
      expect.objectContaining({ os: ['windows'], end: '2025-04-30', status: 'unsupported' }),
    ]));
  });

  it('uses a published copy only when it is newer than the snapshot', async () => {
    const published = {
      schemaVersion: 1,
      checkedOn: '2099-01-01',
      languageVersions: { source: 'https://learn.microsoft.com/azure/azure-functions/supported-languages', versions: { node: [{ version: '22', end: '2026-02-01' }] } },
      programmingModels: { 'dotnet-in-process': { title: 'x', end: '2026-11-10', source: 'https://learn.microsoft.com/a' }, 'node-v3': { title: 'x', end: null, source: 'https://learn.microsoft.com/a' }, 'python-v1': { title: 'x', end: null, source: 'https://learn.microsoft.com/a' } },
      hostVersions: { '~3': { end: '2022-12-13', source: 'https://learn.microsoft.com/a' } },
      extensionBundles: {},
      hostingPlans: { 'linux-consumption': { title: 'x', end: '2028-09-30', source: 'https://learn.microsoft.com/a', target: 'Flex' } },
    };
    const routes: Route[] = [on('GET', 'raw.githubusercontent.com/microsoft/azure-dev-tools/main/data/azure-functions/lifecycle.json', published)];
    const result = await runCli(['lifecycle', '--lang', 'node'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    const data = envelope(result.output).data as { provenance: Record<string, string>; languages: Record<string, { version: string; status: string }[]> };
    expect(data.provenance.published).toBe('used');
    expect(data.languages.node).toEqual([{ version: '22', end: '2026-02-01', status: 'eol-scheduled' }]);
  });
});

describe('check project', () => {
  it.each([false, true])('writes one matching checklist (with dependencies and IaC: %s)', async includeExtras => {
    const dir = project({
      'host.json': HOST,
      'function_app.py': 'import azure.functions as func\napp = func.FunctionApp()',
      ...(includeExtras ? { 'requirements.txt': 'azure-functions', 'infra/main.tf': 'terraform {}' } : {}),
    });
    const run = () => runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    const result = await run();
    const data = envelope(result.output).data as { reviewChecklist: { file: string; recipes: string[]; chars: number } };
    expect(data.reviewChecklist).toBeDefined();
    const { file, recipes, chars } = data.reviewChecklist;
    expect(recipes).toEqual([
      'review/source-only-checks', 'review/ai-semantic-checks', 'review/language-checks/python',
      ...(includeExtras ? ['review/supply-chain-checks', 'review/iac-azure-resource-checks'] : []),
    ]);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('## Python');
    expect(text).not.toMatch(/^## (?:Node\.js|C#|Java|PowerShell|Go)\s*$/m);
    expect(text.length).toBe(chars);
    expect(envelope((await run()).output).data).toHaveProperty('reviewChecklist.file', file);
  });

  it('finds Python packaging, configuration, bundle, and secret file problems without leaking values', async () => {
    const dir = project({
      'host.json': JSON.stringify({ version: '2.0', extensionBundle: { id: 'Microsoft.Azure.Functions.ExtensionBundle', version: '[3.*, 4.0.0)' } }),
      'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: 'python', WEBSITE_VNET_ROUTE_ALL: '1', MY_SECRET: 'DefaultEndpointsProtocol=https;AccountKey=abc123==' }),
      'requirements.txt': 'azure-functions-worker\nrequests\n',
      'function_app.py': 'import azure.functions as func\napp = func.FunctionApp()\n',
      'blueprints/orders.py': 'import azure.functions as func\nbp = func.Blueprint()\n',
      '.venv/pyvenv.cfg': 'home = x\n',
    }, { git: true });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(result.exitCode).toBe(0);
    expect(codes(result.output)).toEqual([
      'bundle.v3',
      'config.deprecated-setting.website_vnet_route_all',
      'config.storage-missing',
      'python.blueprint-unregistered.blueprints-orders.py',
      'python.deploy-exclusions',
      'python.functions-package-missing',
      'python.worker-package',
      'security.secret-file.local.settings.json',
    ]);
    expect(find(result.output, 'python.worker-package')).toMatchObject({ severity: 'info', status: 'recommended', evidence: [{ file: 'requirements.txt', line: 1 }] });
    expect(find(result.output, 'bundle.v3')).toMatchObject({ severity: 'warning', status: 'deprecated' });
    const data = envelope(result.output).data as { facts: Record<string, unknown> };
    expect(data.facts).toMatchObject({ language: 'python', programmingModel: 'python-v2', extensionBundle: '[3.*, 4.0.0)', workerRuntime: 'python' });
    expect(JSON.stringify(result.output)).not.toContain('abc123');
  });

  it('skips the secret file check when gitignore covers it or no Git repository exists', async () => {
    const files = { 'host.json': HOST, 'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: 'node', AzureWebJobsStorage: 'UseDevelopmentStorage=true' }), 'package.json': JSON.stringify({ dependencies: { '@azure/functions': '^4.5.0' } }) };
    const ignored = project({ ...files, '.gitignore': '# local\nlocal.settings.json\n' }, { git: true });
    const outside = project(files);
    for (const dir of [ignored, outside]) {
      const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
      expect(codes(result.output)).toEqual([]);
      expect(envelope(result.output).summary).toContain('0 finding');
    }
  });

  it('flags the Node.js v3 model and an unsupported Node.js engine', async () => {
    const dir = project({
      'host.json': HOST,
      'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: 'node', AzureWebJobsStorage: 'UseDevelopmentStorage=true' }),
      'package.json': JSON.stringify({ dependencies: { '@azure/functions': '^3.5.0' }, engines: { node: '>=18' } }, null, 2),
    });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual(['language.node.18', 'model.node-v3']);
    expect(find(result.output, 'language.node.18')).toMatchObject({ severity: 'error', status: 'unsupported', deadline: '2025-04-30' });
    expect(find(result.output, 'model.node-v3')).toMatchObject({ status: 'deprecated', source: expect.stringContaining('functions-node-upgrade-v4') });
  });

  it('flags the .NET in-process model, an old target framework, and an old Functions version', async () => {
    const dir = project({
      'host.json': HOST,
      'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: 'dotnet', AzureWebJobsStorage: 'UseDevelopmentStorage=true' }),
      'App.csproj': '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net6.0</TargetFramework>\n    <AzureFunctionsVersion>v3</AzureFunctionsVersion>\n  </PropertyGroup>\n  <ItemGroup>\n    <PackageReference Include="Microsoft.NET.Sdk.Functions" Version="4.1.1" />\n  </ItemGroup>\n</Project>\n',
    });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual(['language.dotnet.net6.0', 'model.dotnet-in-process', 'runtime.functions-version']);
    expect(find(result.output, 'model.dotnet-in-process')).toMatchObject({ status: 'eol-scheduled', deadline: '2026-11-10', evidence: [{ file: 'App.csproj', line: 7 }] });
  });

  it('reports the .NET isolated migration decisions in the fixture', async () => {
    const dir = join(process.cwd(), 'tests', 'fixtures', 'dotnet-isolated-checks');
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(result.exitCode).toBe(0);
    expect(codes(result.output)).toEqual(['dotnet.isolated-application-insights', 'dotnet.isolated-execution-context']);
    expect(find(result.output, 'dotnet.isolated-execution-context')).toMatchObject({
      severity: 'info', source: expect.stringContaining('migrate-dotnet-to-isolated-model#project-file'),
      evidence: [{ file: 'Function.cs', line: 3 }],
    });
    expect(find(result.output, 'dotnet.isolated-application-insights')).toMatchObject({
      severity: 'info', evidence: [{ file: 'App.csproj', line: 9 }],
      fix: expect.stringMatching(/ConfigureFunctionsApplicationInsights.*host-only/i),
    });
  });

  const WORKER_REFERENCE = '<PackageReference Include="Microsoft.Azure.Functions.Worker" />';
  const executionContext = 'class F { void Run(ExecutionContext context) {} }';
  const sourceAlias = 'using ExecutionContext = System.Threading.ExecutionContext;';
  it.each([
    ['no alias', '', { 'F.cs': executionContext }, true],
    ['a file alias', '', { 'F.cs': `${sourceAlias}\n${executionContext}` }, false],
    ['a global source alias', '', { 'F.cs': executionContext, 'Global.cs': `global ${sourceAlias}` }, false],
    ['an unrelated file alias', '', { 'F.cs': executionContext, 'Other.cs': sourceAlias }, true],
    ['an MSBuild alias', '<Using Alias="ExecutionContext" Include="System.Threading.ExecutionContext" />', { 'F.cs': executionContext }, false],
    ['comments and strings', '', { 'F.cs': '// ExecutionContext\nclass F { string name = "ExecutionContext"; }' }, false],
    ['a fully qualified threading type', '', { 'F.cs': 'class F { System.Threading.ExecutionContext? context; }' }, false],
    ['source from a nested project', '', { 'Tests/Tests.csproj': '<Project />', 'Tests/F.cs': executionContext }, false],
  ] as const)('checks ExecutionContext with %s', async (_label, items, files, expected) => {
    const dir = project({ 'host.json': HOST, 'App.csproj': `<Project><ItemGroup>${WORKER_REFERENCE}${items}</ItemGroup></Project>`, ...files });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(result.output).includes('dotnet.isolated-execution-context')).toBe(expected);
  });

  it.each([
    ['local setting', WORKER_REFERENCE, '', { APPLICATIONINSIGHTS_CONNECTION_STRING: 'not-for-output' }, true],
    ['source telemetry', WORKER_REFERENCE, 'using Microsoft.ApplicationInsights;\nclass F { TelemetryClient client; }', {}, true],
    ['worker package', `${WORKER_REFERENCE}<PackageReference Include="Microsoft.Azure.Functions.Worker.ApplicationInsights" />`, '', { APPLICATIONINSIGHTS_CONNECTION_STRING: 'not-for-output' }, false],
    ...['Azure.Monitor.OpenTelemetry.AspNetCore', 'Azure.Monitor.OpenTelemetry.Exporter', 'Microsoft.Azure.Functions.Worker.OpenTelemetry']
      .map(name => [name, `${WORKER_REFERENCE}<PackageReference Include="${name}" />`, '', { APPLICATIONINSIGHTS_CONNECTION_STRING: 'not-for-output' }, false] as const),
    ['Azure Monitor calls', WORKER_REFERENCE, 'services.AddOpenTelemetry().UseAzureMonitor();', { APPLICATIONINSIGHTS_CONNECTION_STRING: 'not-for-output' }, false],
    ['Functions OTel calls', WORKER_REFERENCE, 'services.AddOpenTelemetry().UseFunctionsWorkerDefaults();', { APPLICATIONINSIGHTS_CONNECTION_STRING: 'not-for-output' }, false],
    ['no Insights', WORKER_REFERENCE, executionContext.replace('ExecutionContext', 'FunctionContext'), {}, false],
    ['in-process project', '<PackageReference Include="Microsoft.NET.Sdk.Functions" />', executionContext, { APPLICATIONINSIGHTS_CONNECTION_STRING: 'not-for-output' }, false],
  ] as const)('checks direct worker telemetry with %s', async (_label, items, source, values, expected) => {
    const dir = project({
      'host.json': HOST, 'App.csproj': `<Project><ItemGroup>${items}</ItemGroup></Project>`, 'F.cs': source,
      'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: 'dotnet-isolated', ...values, AzureWebJobsStorage: 'UseDevelopmentStorage=true' }),
    });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(result.output).includes('dotnet.isolated-application-insights')).toBe(expected);
    expect(codes(result.output)).not.toContain('dotnet.isolated-execution-context');
    expect(JSON.stringify(result.output)).not.toContain('not-for-output');
  });

  it.each([
    ['dotnet', 'dotnet', 'dotnet.isolated-worker-runtime'],
    ['node', 'node', 'dotnet.isolated-worker-runtime'],
    ['not-for-output', 'other', 'dotnet.isolated-worker-runtime'],
    ['', null, 'config.worker-runtime-missing'],
    ['dotnet-isolated', 'dotnet-isolated', undefined],
  ] as const)('checks an isolated project with runtime %s', async (worker, reported, expected) => {
    const dir = project({
      'host.json': HOST, 'App.csproj': `<Project><ItemGroup>${WORKER_REFERENCE}</ItemGroup></Project>`,
      'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: worker, AzureWebJobsStorage: 'UseDevelopmentStorage=true' }),
    });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual(expected ? [expected] : []);
    expect(envelope(result.output).data).toHaveProperty('facts', expect.objectContaining({ programmingModel: 'dotnet-isolated', workerRuntime: reported }));
    if (expected) expect(find(result.output, expected)).toHaveProperty('severity', 'error');
    expect(JSON.stringify(result.output)).not.toContain('not-for-output');
  });

  it.each([
    ['a Go module', 'app', { 'go.mod': 'module example.com/app\n\ngo 1.22\n' }, true],
    ['a Go source path', 'app.go', {}, true],
    ['an unidentified executable', 'app', {}, false],
    ['Go source without a module', 'handler', { 'main.go': 'package main\n' }, true],
    ['an unrelated nested Go module', 'handler', { 'tools/cli/go.mod': 'module example.com/cli\n\ngo 1.22\n' }, false],
  ] as const)('checks a custom handler with %s', async (_label, executable, files, isGo) => {
    const dir = project({
      'host.json': JSON.stringify({ version: '2.0', customHandler: { description: { defaultExecutablePath: executable } } }),
      'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: 'custom', AzureWebJobsStorage: 'UseDevelopmentStorage=true' }),
      ...files,
    });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(result.exitCode).toBe(0);
    expect(codes(result.output)).toEqual(isGo ? ['go.custom-handler'] : []);
    if (isGo) {
      expect(find(result.output, 'go.custom-handler')).toMatchObject({
        status: 'recommended',
        severity: 'info',
        evidence: [{ file: 'host.json', property: 'customHandler' }],
        fix: 'Keep the custom-handler model when adding functions. To migrate, use the migrate playbook: docs get migrate/custom-handlers-to-go.',
      });
    }
  });

  it('checks the Go worker version and runtime', async () => {
    const dir = project({
      'host.json': HOST,
      'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: 'custom', AzureWebJobsStorage: 'UseDevelopmentStorage=true' }),
      'go.mod': 'module example.com/app\n\ngo 1.22\n\nrequire github.com/Azure/azure-functions-golang-worker v0.1.0\n',
    });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual(['go.version', 'go.worker-runtime']);
    expect(find(result.output, 'go.version')).toMatchObject({ evidence: [{ file: 'go.mod', line: 3, value: '1.22' }] });
  });

  it('flags Linux Consumption and deprecated settings in Bicep, and a missing Durable task hub', async () => {
    const dir = project({
      'host.json': HOST,
      'local.settings.json': SETTINGS({ FUNCTIONS_WORKER_RUNTIME: 'python', AzureWebJobsStorage: 'UseDevelopmentStorage=true' }),
      'requirements.txt': 'azure-functions\nazure-functions-durable\n',
      'function_app.py': 'import azure.durable_functions as df\napp = df.DFApp()\n@app.orchestration_trigger(context_name="c")\ndef run(c):\n    pass\n',
      '.funcignore': '.venv\ntests\nlocal.settings.json\n',
      'infra/main.bicep': "resource plan 'Microsoft.Web/serverfarms@2023-12-01' = {\n  sku: { name: 'Y1', tier: 'Dynamic' }\n  properties: { reserved: true }\n}\nvar settings = [ { name: 'WEBSITE_VNET_ROUTE_ALL', value: '1' } ]\n",
    });
    const result = await runCli(['check', 'project', '--dir', dir, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual(['config.deprecated-setting.website_vnet_route_all', 'config.durable-task-missing', 'hosting.linux-consumption']);
    expect(find(result.output, 'hosting.linux-consumption')).toMatchObject({ status: 'eol-scheduled', deadline: '2028-09-30', evidence: [{ file: 'infra/main.bicep', line: 2 }] });
  });

  it('reports a folder without host.json and a host.json for an old runtime', async () => {
    const empty = project({ 'README.md': '# app\n' });
    const none = await runCli(['check', 'project', '--dir', empty, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(none.output)).toEqual(['config.no-host-json']);
    const old = project({ 'host.json': '{}', 'local.settings.json': SETTINGS({ AzureWebJobsStorage: 'UseDevelopmentStorage=true' }) });
    const result = await runCli(['check', 'project', '--dir', old, '--offline'], deps(fakeFetch([]), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual(['config.worker-runtime-missing', 'runtime.host-json-version']);
  });
});

describe('check app', () => {
  function appRoutes(site: unknown, config: unknown, plan: unknown, settings: Record<string, string>, functions: unknown[] = [{ name: 'func-demo/hello', properties: {} }]): Route[] {
    return [
      on('GET', `${APP_ID}?api-version`, site),
      on('GET', `${APP_ID}/config/web`, config),
      on('POST', `${APP_ID}/config/appsettings/list`, { properties: settings }),
      on('GET', `${APP_ID}/functions`, { value: functions }),
      on('GET', '/serverfarms/plan-demo', plan),
    ];
  }
  const PLAN_ID = '/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-demo/providers/Microsoft.Web/serverfarms/plan-demo';

  it.each([
    ['dotnet', { linuxFxVersion: 'DOTNET-ISOLATED|8.0' }, 'linuxFxVersion'],
    ['node', { windowsFxVersion: 'DOTNET-ISOLATED|8.0' }, 'windowsFxVersion'],
    ['dotnet-isolated', { linuxFxVersion: 'DOTNET-ISOLATED|8.0' }, null],
    ['unexpected-value', { windowsFxVersion: 'DOTNET-ISOLATED|8.0' }, null],
    ['dotnet', { netFrameworkVersion: 'v8.0' }, null],
  ] as const)('compares Azure worker %s with stack %j', async (workerRuntime, stack, mismatch) => {
    const site = { id: APP_ID, name: 'func-demo', location: 'japaneast', kind: 'functionapp', properties: { state: 'Running' } };
    const routes = appRoutes(site, { properties: stack }, undefined, {
      FUNCTIONS_WORKER_RUNTIME: workerRuntime,
      APPLICATIONINSIGHTS_CONNECTION_STRING: 'not-for-output',
    });
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(result.exitCode).toBe(0);
    if ('linuxFxVersion' in stack || 'netFrameworkVersion' in stack) {
      expect(envelope(result.output).data).toHaveProperty('facts', expect.objectContaining({ workerRuntime, ...stack }));
    }
    const finding = find(result.output, 'dotnet.isolated-worker-runtime');
    if (mismatch) expect(finding).toMatchObject({
      severity: 'error',
      evidence: [{ property: 'FUNCTIONS_WORKER_RUNTIME', value: workerRuntime }, { property: `siteConfig.${mismatch}`, value: 'DOTNET-ISOLATED|8.0' }],
    });
    else expect(finding).toBeUndefined();
    expect(JSON.stringify(result.output)).not.toContain('not-for-output');
  });

  it('reports the obsolete worker setting without treating it as the effective runtime on Flex', async () => {
    const site = {
      id: APP_ID, name: 'func-demo', location: 'japaneast', kind: 'functionapp,linux',
      properties: { state: 'Running', functionAppConfig: { runtime: { name: 'dotnet-isolated', version: '8.0' } } },
    };
    const routes = appRoutes(site, { properties: {} }, undefined, { FUNCTIONS_WORKER_RUNTIME: 'dotnet' });
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(find(result.output, 'dotnet.isolated-worker-runtime')).toMatchObject({
      severity: 'info',
      evidence: [{ property: 'FUNCTIONS_WORKER_RUNTIME', value: 'dotnet' }, { property: 'functionAppConfig.runtime.name', value: 'dotnet-isolated' }],
    });
    expect(codes(result.output)).not.toContain('model.dotnet-in-process');
  });

  it('names a supported target in the language finding for a Flex app', async () => {
    const site = { id: APP_ID, name: 'func-demo', kind: 'functionapp,linux', properties: { functionAppConfig: { runtime: { name: 'python', version: '3.9' } } } };
    const routes = [
      ...appRoutes(site, { properties: {} }, undefined, {}),
      on('GET', '/providers/Microsoft.Web/functionAppStacks', STACKS),
    ];
    const result = await runCli(['check', 'app', '--app', APP_ID], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(result.exitCode).toBe(0);
    expect(find(result.output, 'language.python.3.9')).toMatchObject({
      candidates: [{ version: '3.14', reason: 'azure-default' }],
      fix: expect.stringContaining("Python 3.14 (Azure's default)"),
    });
  });

  it('finds lifecycle, monitoring, and deployment problems on a Linux Consumption app without leaking values', async () => {
    const site = { id: APP_ID, name: 'func-demo', location: 'japaneast', kind: 'functionapp,linux', properties: { state: 'Running', httpsOnly: false, serverFarmId: PLAN_ID } };
    const routes = appRoutes(site, { properties: { linuxFxVersion: 'Python|3.9' } }, { name: 'plan-demo', sku: { name: 'Y1', tier: 'Dynamic' } }, {
      FUNCTIONS_EXTENSION_VERSION: '~3',
      FUNCTIONS_WORKER_RUNTIME: 'python',
      APPINSIGHTS_INSTRUMENTATIONKEY: '11111111-2222-3333-4444-555555555555',
      WEBSITE_RUN_FROM_PACKAGE: '1',
      AzureWebJobsStorage: 'DefaultEndpointsProtocol=https;AccountKey=topsecret==',
    });
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(result.exitCode).toBe(0);
    expect(codes(result.output)).toEqual([
      'config.https-only',
      'config.run-from-package.wrong-on-linux-consumption',
      'hosting.linux-consumption',
      'hosting.linux-consumption.runtime-stop',
      'language.python.3.9',
      'monitoring.instrumentation-key',
      'runtime.extension-version',
    ]);
    const data = envelope(result.output).data as { facts: Record<string, unknown> };
    expect(data.facts).toMatchObject({ hostingPlan: 'linux-consumption', runtime: { language: 'python', version: '3.9' }, extensionVersion: '~3' });
    const text = JSON.stringify(result.output);
    expect(text).not.toContain('topsecret');
    expect(text).not.toContain('11111111-2222');
  });

  it('checks the Flex Consumption list and skips platform-managed settings', async () => {
    const site = { id: APP_ID, name: 'func-demo', location: 'japaneast', kind: 'functionapp,linux', properties: { state: 'Running', httpsOnly: true, serverFarmId: PLAN_ID, functionAppConfig: { runtime: { name: 'node', version: '24' } } } };
    const routes = appRoutes(site, { properties: {} }, { name: 'plan-demo', sku: { name: 'FC1', tier: 'FlexConsumption' } }, {
      FUNCTIONS_EXTENSION_VERSION: '~4',
      WEBSITE_CONTENTSHARE: 'share',
      APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=abc;IngestionEndpoint=https://x',
    }, []);
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual(['config.deprecated-setting.website_contentshare', 'health.no-functions']);
    expect(find(result.output, 'config.deprecated-setting.website_contentshare')).toMatchObject({ status: 'deprecated' });
  });

  it('flags the .NET in-process worker and a pinned host version on Windows', async () => {
    const site = { id: APP_ID, name: 'func-demo', location: 'japaneast', kind: 'functionapp', properties: { state: 'Running', httpsOnly: true, serverFarmId: PLAN_ID } };
    const routes = appRoutes(site, { properties: { netFrameworkVersion: 'v8.0' } }, { name: 'plan-demo', sku: { name: 'EP1', tier: 'ElasticPremium' } }, {
      FUNCTIONS_EXTENSION_VERSION: '4.1036.1',
      FUNCTIONS_WORKER_RUNTIME: 'dotnet',
      APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=abc',
      WEBSITE_RUN_FROM_PACKAGE: '1',
    });
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual(['language.dotnet.net8.0', 'model.dotnet-in-process', 'runtime.extension-pinned']);
  });

  const FLEX_SITE = { id: APP_ID, name: 'func-demo', location: 'japaneast', kind: 'functionapp,linux', properties: { state: 'Running', httpsOnly: true, serverFarmId: PLAN_ID, publicNetworkAccess: 'Enabled', functionAppConfig: { runtime: { name: 'python', version: '3.13' } } } };
  const FLEX_PLAN = { name: 'plan-demo', sku: { name: 'FC1', tier: 'FlexConsumption' } };
  const ALLOW_ALL = [{ ipAddress: 'Any', action: 'Allow', priority: 2147483647, name: 'Allow all' }];

  it('reports access exposure facts and flags basic auth, FTP, old TLS, remote debugging, and missing monitoring', async () => {
    const config = { properties: { ftpsState: 'AllAllowed', minTlsVersion: '1.1', remoteDebuggingEnabled: true, ipSecurityRestrictions: ALLOW_ALL, scmIpSecurityRestrictions: ALLOW_ALL, ipSecurityRestrictionsDefaultAction: 'Allow' } };
    const routes = [
      ...appRoutes(FLEX_SITE, config, FLEX_PLAN, {}),
      on('GET', `${APP_ID}/basicPublishingCredentialsPolicies/scm`, { properties: { allow: true } }),
      on('GET', `${APP_ID}/basicPublishingCredentialsPolicies/ftp`, { properties: { allow: false } }),
      on('GET', `${APP_ID}/config/authsettingsV2`, { properties: { platform: { enabled: false } } }),
      on('GET', '/providers/Microsoft.Insights/metricAlerts', { value: [{ id: 'other', properties: { scopes: ['/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-other'] } }] }),
      on('GET', '/providers/Microsoft.Insights/scheduledQueryRules', { value: [] }),
    ];
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(result.exitCode).toBe(0);
    expect(codes(result.output)).toEqual([
      'monitoring.no-alerts',
      'monitoring.no-application-insights',
      'security.basic-auth.scm',
      'security.ftp',
      'security.min-tls',
      'security.remote-debugging',
    ]);
    const facts = (envelope(result.output).data as { facts: Record<string, unknown> }).facts;
    expect(facts.access).toEqual({ publicNetworkAccess: 'Enabled', ipRestrictions: 0, scmIpRestrictions: 0, defaultAction: 'Allow', easyAuth: false, basicAuth: { scm: true, ftp: false } });
    expect(facts.alertRules).toBe(0);
  });

  it('counts alert rules scoped to the app or its resource group and skips checks it could not read', async () => {
    const insights = '/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-demo/providers/microsoft.insights/components/appi-demo';
    const config = { properties: { ftpsState: 'Disabled', minTlsVersion: '1.2', ipSecurityRestrictions: [{ ipAddress: '10.0.0.0/8', action: 'Allow', priority: 100, name: 'corp' }, ...ALLOW_ALL] } };
    const routes = [
      ...appRoutes(FLEX_SITE, config, FLEX_PLAN, { APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=abc' }),
      on('GET', '/providers/Microsoft.Insights/metricAlerts', { value: [{ id: 'a1', properties: { scopes: [APP_ID.toUpperCase()] } }] }),
      on('GET', '/providers/Microsoft.Insights/scheduledQueryRules', { value: [{ id: 'q1', properties: { scopes: [insights] } }] }),
    ];
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(codes(result.output)).toEqual([]);
    const facts = (envelope(result.output).data as { facts: Record<string, unknown> }).facts;
    expect(facts.alertRules).toBe(2);
    expect(facts.access).toMatchObject({ ipRestrictions: 1, easyAuth: null, basicAuth: { scm: null, ftp: null } });
  });

  it('reads every alert page and ignores alerts on other resources in the group', async () => {
    const storage = `${APP_ID.replace(/\/providers\/.*$/, '')}/providers/Microsoft.Storage/storageAccounts/stdemo`;
    const config = { properties: { ftpsState: 'Disabled', minTlsVersion: '1.2' } };
    const routes = [
      ...appRoutes(FLEX_SITE, config, FLEX_PLAN, { APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=abc' }),
      sequence('GET', '/providers/Microsoft.Insights/metricAlerts', [
        { status: 200, body: { value: [{ id: 's1', properties: { scopes: [storage] } }], nextLink: 'https://management.azure.com/subscriptions/x/providers/Microsoft.Insights/metricAlerts?page=2' } },
        { status: 200, body: { value: [{ id: 'a1', properties: { scopes: [APP_ID] } }] } },
      ]),
      on('GET', '/providers/Microsoft.Insights/scheduledQueryRules', { value: [] }),
    ];
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect((envelope(result.output).data as { facts: Record<string, unknown> }).facts.alertRules).toBe(1);
  });

  it('does not claim missing alerts when one alert list cannot be read', async () => {
    const config = { properties: { ftpsState: 'Disabled', minTlsVersion: '1.2' } };
    const routes = [
      ...appRoutes(FLEX_SITE, config, FLEX_PLAN, { APPLICATIONINSIGHTS_CONNECTION_STRING: 'InstrumentationKey=abc' }),
      on('GET', '/providers/Microsoft.Insights/metricAlerts', { error: { code: 'AuthorizationFailed', message: 'no' } }, 403),
      on('GET', '/providers/Microsoft.Insights/scheduledQueryRules', { value: [] }),
    ];
    const result = await runCli(['check', 'app', '--app', APP_ID, '--offline'], deps(fakeFetch(routes), { referencesDir: REFERENCES }));
    expect(codes(result.output)).not.toContain('monitoring.no-alerts');
  });
});
