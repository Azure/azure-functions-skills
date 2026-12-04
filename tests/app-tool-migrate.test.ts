import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/tools/app/cli.js';
import { deps, envelope } from './helpers/fake-azure.js';
import { createTempDir, removeDir } from './helpers/fs.js';

const roots: string[] = [];
const references = join(process.cwd(), 'templates', 'skills', 'azure-functions', 'references');

afterEach(() => {
  for (const root of roots.splice(0)) removeDir(root);
});

function fixture(files: Record<string, string>): string {
  const root = createTempDir('af-migrate-');
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

function cli(...args: string[]) {
  return runCli(['migrate', 'scan', ...args], deps(() => {
    throw new Error('Migration scan must not use the network.');
  }, { referencesDir: references }));
}

describe('migrate scan', () => {
  it('inventories project and code changes without modifying settings or emitting their secrets', async () => {
    const settings = '{"Values":{"FUNCTIONS_WORKER_RUNTIME":"dotnet","AzureWebJobsStorage":"do-not-emit-this"}}';
    const root = fixture({
      'Directory.Packages.props': '<Project><ItemGroup><PackageVersion Include="Microsoft.NET.Sdk.Functions" Version="4.6.0" /></ItemGroup></Project>',
      'App/App.csproj': `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
        <ItemGroup>
          <PackageReference Include="Microsoft.NET.Sdk.Functions" />
          <PackageReference Include='Microsoft.Azure.WebJobs.Extensions.Storage'><Version>4.0.5</Version></PackageReference>
          <PackageReference Include="Microsoft.Azure.Functions.Extensions" Version="1.1.0" />
          <PackageReference Include="Microsoft.Azure.Functions.Worker" Version="2.51.0" />
          <PackageReference Include="Microsoft.Azure.WebJobs.Logging.ApplicationInsights" />
          <!-- <PackageReference Include="Ignored" /> -->
        </ItemGroup></Project>`,
      'App/local.settings.json': settings,
      'App/src/Functions.cs': [
        'using Microsoft.Azure.WebJobs;',
        'using Newtonsoft.Json;',
        'public sealed class MyStartup : FunctionsStartup { }',
        'public class MyFunctions {',
        '  [SomeOther, FunctionNameAttribute(nameof(Run))]',
        '  public void Run([HttpTrigger] object request, Microsoft.Extensions.Logging.ILogger<MyFunctions> log,',
        '    IAsyncCollector<string> collector, IBinder binder, Microsoft.Azure.WebJobs.ExecutionContext context,',
        '    [Queue("out")] out string result) { Call(out var local); }',
        '  [FunctionName("Timer")] public void Timer([TimerTrigger("* * * * * *")] object timer) {}',
        '  [Newtonsoft.Json.JsonProperty("Name")] public string Name { get; set; }',
        '  // [FunctionName("fake")]',
        '  private string text = """[FunctionName("fake")] ILogger fake""";',
        '  private string text2 = "[FunctionName(\\"fake\\")] ILogger fake";',
        '  [System.Text.Json.Serialization.JsonIgnore] public string Other { get; set; }',
        '}',
      ].join('\n'),
      'App/Properties/AssemblyInfo.cs': '[assembly: global::Microsoft.Azure.Functions.Extensions.DependencyInjection.FunctionsStartupAttribute(typeof(App.MyStartup))]',
    });
    const result = await cli('--dir', root);
    expect(result.exitCode).toBe(0);
    expect(JSON.stringify(result.output)).not.toContain('do-not-emit-this');
    expect(readFileSync(join(root, 'App/local.settings.json'), 'utf8')).toBe(settings);
    expect(envelope(result.output).data).toMatchObject({
      projects: [{
        path: 'App/App.csproj', role: 'app', sdk: 'Microsoft.NET.Sdk', targetFramework: 'net8.0', model: 'in-process',
        packages: [
          { name: 'Microsoft.NET.Sdk.Functions', version: '4.6.0', action: 'remove' },
          {
            name: 'Microsoft.Azure.WebJobs.Extensions.Storage', version: '4.0.5', action: 'replace',
            replacement: ['Microsoft.Azure.Functions.Worker.Extensions.Storage.Blobs', 'Microsoft.Azure.Functions.Worker.Extensions.Storage.Queues', 'Microsoft.Azure.Functions.Worker.Extensions.Tables'],
          },
          { name: 'Microsoft.Azure.Functions.Extensions', action: 'remove' },
          { name: 'Microsoft.Azure.Functions.Worker', action: 'keep' },
          { name: 'Microsoft.Azure.WebJobs.Logging.ApplicationInsights', action: 'replace', replacement: [
            'Microsoft.ApplicationInsights.WorkerService', 'Microsoft.Azure.Functions.Worker.ApplicationInsights',
          ] },
        ],
      }],
      code: {
        functionNameAttributes: { count: 2, samples: [{ file: 'App/src/Functions.cs', line: 5 }, { file: 'App/src/Functions.cs', line: 9 }] },
        startup: { count: 1, samples: [{ file: 'App/src/Functions.cs', line: 3, class: 'MyStartup' }] },
        loggerParameters: { count: 1 },
        asyncCollectors: { count: 1 },
        binders: { count: 1 },
        executionContext: { count: 1 },
        newtonsoftAttributes: { count: 1 },
        outputParameters: { count: 1 },
        httpTriggers: { count: 1 },
        timerTriggers: { count: 1 },
      },
      settings: [{ localSettings: 'App/local.settings.json', workerRuntime: 'dotnet' }],
      checklist: expect.arrayContaining([
        expect.stringContaining('Azure.Functions.Sdk'),
        expect.stringContaining('ConfigureFunctionsWebApplication'),
        expect.stringContaining('Microsoft.AspNetCore.App'),
        expect.stringContaining('Microsoft.Azure.Functions.Worker.Extensions.Timer'),
        expect.stringContaining('<Using Include="System.Threading.ExecutionContext" Alias="ExecutionContext"'),
        expect.stringContaining('System.Text.Json'),
        expect.stringContaining('dotnet-isolated'),
      ]),
    });
  });

  it('separates apps, generated extension manifests, and non-app projects', async () => {
    const root = fixture({
      'app/App.csproj': '<Project><Sdk Name="Azure.Functions.Sdk" Version="1.0.1" /><PropertyGroup><TargetFrameworks>net8.0;net10.0</TargetFrameworks></PropertyGroup></Project>',
      'app/local.settings.json': '{"Values":{"FUNCTIONS_WORKER_RUNTIME":"dotnet-isolated"}}',
      'app/extensions.csproj': '<Project><ItemGroup><PackageReference Include="Microsoft.NET.Sdk.Functions"/></ItemGroup></Project>',
      'app/obj/generated.csproj': '<Project />',
      'app/src/Library/Library.csproj': '<Project Sdk="Microsoft.NET.Sdk" />',
      'app/src/Library/Extra.cs': 'public void NotAFunction(ILogger log) {}',
    });
    expect(envelope((await cli('--dir', root)).output).data).toMatchObject({
      projects: [
        { path: 'app/App.csproj', role: 'app', model: 'isolated', targetFramework: 'net8.0;net10.0' },
        { path: 'app/extensions.csproj', role: 'extensions', model: 'unknown' },
        { path: 'app/src/Library/Library.csproj', role: 'non-app', model: 'unknown' },
      ],
      code: { loggerParameters: { count: 0 } },
      checklist: [],
    });
  });

  it('uses assembly startup evidence, handles binding parameter lists, and caps samples', async () => {
    const root = fixture({
      'App.csproj': '<Project><PropertyGroup><AzureFunctionsVersion>v4</AzureFunctionsVersion></PropertyGroup></Project>',
      'deep/a/b/c/d/Functions.cs': [
        '[assembly: FunctionsStartup(typeof(global::Space.Startup))]',
        ...Array.from({ length: 14 }, (_, index) =>
          `[FunctionName("F${index}")] public void F${index}([Queue("one")] out string first, [Queue("two")] out string second) { Run(out string local); }`),
      ].join('\n'),
      'local.settings.json': '{"Values":{"FUNCTIONS_WORKER_RUNTIME":"dotnet"}}',
    });
    expect(envelope((await cli('--dir', root)).output).data).toMatchObject({
      code: {
        functionNameAttributes: { count: 14, samples: Array.from({ length: 10 }, (_, index) => ({ line: index + 2 })) },
        startup: { count: 1, samples: [{ class: 'Space.Startup', line: 1 }] },
        outputParameters: { count: 28 },
      },
    });
  });

  it('maps Durable storage providers and does not infer a worker model from extensions.csproj alone', async () => {
    const root = fixture({
      'legacy/App.csproj': `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup>
        <PackageReference Include="Microsoft.NET.Sdk.Functions" />
        <PackageReference Include="Microsoft.DurableTask.SqlServer.AzureFunctions" Version="1.0.0" />
        <PackageReference Include="Microsoft.Azure.DurableTask.Netherite.AzureFunctions" Version="2.0.0" />
        <PackageReference Include="Microsoft.Azure.WebJobs.Extensions.DocumentDB" />
      </ItemGroup></Project>`,
      'unrelated/Library.csproj': '<Project Sdk="Microsoft.NET.Sdk" />',
      'unrelated/extensions.csproj': '<Project><ItemGroup><PackageReference Include="Microsoft.NET.Sdk.Functions" /></ItemGroup></Project>',
    });
    expect((await cli('--dir', root, '--lean')).output).toMatchObject({ projects: [
      {
        model: 'in-process',
        packages: [
          { action: 'remove' },
          { action: 'replace', replacement: ['Microsoft.Azure.Functions.Worker.Extensions.DurableTask.SqlServer'] },
          { action: 'replace', replacement: ['Microsoft.Azure.Functions.Worker.Extensions.DurableTask.Netherite'] },
          { action: 'replace', replacement: ['Microsoft.Azure.Functions.Worker.Extensions.CosmosDB'] },
        ],
      },
      { role: 'non-app', model: 'unknown' },
      { role: 'extensions', model: 'unknown', packages: [{ action: 'keep' }] },
    ] });
  });

  it('returns usage errors for bad arguments and exit 3 for no C# project', async () => {
    const root = fixture({ 'package.json': '{}' });
    expect((await cli()).exitCode).toBe(2);
    expect((await cli('--dir')).exitCode).toBe(2);
    expect((await cli('--dir', root, '--apply')).exitCode).toBe(2);
    expect((await cli('--dir', root, 'extra')).exitCode).toBe(2);
    expect((await cli('--dir', root)).exitCode).toBe(3);
  });
});
