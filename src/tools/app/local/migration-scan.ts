import { join, posix } from 'node:path';
import { emptyCodeInventory, locateMigrationCode, summarizeStartup, type CodeInventory, type Location, type StartupInventory } from './migration-code.js';
import { readSmallProjectFile, walkProjectFiles } from './project-files.js';

type PackageAction = {
  name: string;
  version: string | null;
} & ({ action: 'remove' | 'keep' } | { action: 'replace'; replacement: readonly string[] });

interface MigrationProject {
  path: string;
  role: 'app' | 'extensions' | 'non-app';
  sdk: string | null;
  targetFramework: string | null;
  model: 'in-process' | 'isolated' | 'unknown';
  packages: PackageAction[];
}

interface MigrationSettings {
  project: string;
  localSettings: string | null;
  workerRuntime: string | null;
}

export interface MigrationScan {
  projects: MigrationProject[];
  code: CodeInventory;
  settings: MigrationSettings[];
  checklist: string[];
  notes: string[];
}

const WORKER = 'Microsoft.Azure.Functions.Worker';
const WEBJOBS_EXTENSIONS = 'Microsoft.Azure.WebJobs.Extensions';
const EXTENSION = (suffix: string): string => `${WORKER}.Extensions.${suffix}`;
const INSIGHTS = ['Microsoft.ApplicationInsights.WorkerService', `${WORKER}.ApplicationInsights`];
const EXECUTION_CONTEXT = '<Using Include="System.Threading.ExecutionContext" Alias="ExecutionContext" />';
const PACKAGE_REPLACEMENTS = new Map<string, readonly string[]>([
  ...['Storage.Blobs', 'Storage.Queues', 'Tables', 'CosmosDB', 'ServiceBus', 'EventHubs', 'EventGrid', 'SignalRService',
    'DurableTask', 'DurableTask.SqlServer', 'DurableTask.Netherite', 'SendGrid', 'Kafka', 'RabbitMQ', 'Timer'].map(
    (suffix): [string, string[]] => [`${WEBJOBS_EXTENSIONS}.${suffix}`.toLowerCase(), [EXTENSION(suffix)]],
  ),
  [`${WEBJOBS_EXTENSIONS}.storage`.toLowerCase(), ['Storage.Blobs', 'Storage.Queues', 'Tables'].map(EXTENSION)],
  [`${WEBJOBS_EXTENSIONS}.documentdb`.toLowerCase(), [EXTENSION('CosmosDB')]],
  [`${WEBJOBS_EXTENSIONS}.http`.toLowerCase(), [EXTENSION('Http.AspNetCore')]],
  ['microsoft.durabletask.sqlserver.azurefunctions', [EXTENSION('DurableTask.SqlServer')]],
  ['microsoft.azure.durabletask.netherite.azurefunctions', [EXTENSION('DurableTask.Netherite')]],
  ['microsoft.azure.webjobs.logging.applicationinsights', INSIGHTS],
  ['microsoft.applicationinsights.aspnetcore', INSIGHTS],
]);
const MANIFEST_MODEL = /^(?:microsoft\.net\.sdk\.functions|microsoft\.azure\.functions\.extensions)$/i;
const WORKER_PACKAGE = /^Microsoft\.Azure\.Functions\.Worker(?:\.Sdk)?$/i;
const ISOLATED_SDK = /(?:^|;)\s*Azure\.Functions\.Sdk(?=[/;\s]|$)/i;
const LEGACY_PACKAGE = /^Microsoft\.Azure\.WebJobs(?:\.|$)/i;

function targetsNetFramework(targetFramework: string | null): boolean {
  return !!targetFramework && targetFramework.split(';').every(tfm => /^(?:net4\d\d?|\.netframework(?:,version=v4(?:\.\d+)*)?)$/i.test(tfm.trim()));
}

function packageAction(name: string, version: string | null, role: MigrationProject['role'], netFramework: boolean): PackageAction {
  const key = name.toLowerCase();
  if (role !== 'app') return { name, version, action: 'keep' };
  const replacement = netFramework && key === `${WEBJOBS_EXTENSIONS}.http`.toLowerCase()
    ? [EXTENSION('Http')] : PACKAGE_REPLACEMENTS.get(key);
  if (replacement) return { name, version, action: 'replace', replacement };
  if (MANIFEST_MODEL.test(name) || LEGACY_PACKAGE.test(name) || key === `${WORKER}.Sdk`.toLowerCase()) {
    return { name, version, action: 'remove' };
  }
  return { name, version, action: 'keep' };
}

function tags(xml: string, element: string) {
  return xml.matchAll(new RegExp(`<${element}(?=\\s|/?>)((?:[^<>"']|"[^"]*"|'[^']*')*)>`, 'gi'));
}

function attribute(attributes: string, name: string): string | undefined {
  return [...attributes.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/gs)]
    .find(match => match[1].toLowerCase() === name.toLowerCase())?.[3]?.trim() || undefined;
}

function property(xml: string, name: string): string | undefined {
  return new RegExp(`<${name}\\b[^>]*>\\s*([^<>]+?)\\s*</${name}>`, 'i').exec(xml)?.[1]?.trim() || undefined;
}

function references(xml: string, element: 'PackageReference' | 'PackageVersion') {
  const packages: { name: string; version: string | null }[] = [];
  for (const tag of tags(xml, element)) {
    const name = attribute(tag[1], 'Include') ?? attribute(tag[1], 'Update');
    if (!name) continue;
    const body = tag[1].endsWith('/') ? '' :
      xml.slice(tag.index + tag[0].length).split(new RegExp(`</${element}>|<${element}\\b`, 'i'), 1)[0];
    const version = attribute(tag[1], 'VersionOverride') ?? property(body, 'VersionOverride')
      ?? attribute(tag[1], 'Version') ?? property(body, 'Version') ?? null;
    packages.push({ name, version });
  }
  return packages;
}

function nearest<T>(map: ReadonlyMap<string, T>, directory: string): T | undefined {
  for (let folder = directory; ; folder = posix.dirname(folder)) {
    const found = map.get(folder);
    if (found !== undefined || folder === '.') return found;
  }
}

function projectSdk(xml: string): string | null {
  return [
    attribute(tags(xml, 'Project').next().value?.[1] ?? '', 'Sdk'),
    ...[...tags(xml, 'Sdk')].map(tag => {
      const name = attribute(tag[1], 'Name');
      const version = attribute(tag[1], 'Version');
      return name && version ? `${name}/${version}` : name;
    }),
  ].filter(Boolean).join(';') || null;
}

export function usesFunctionsSdk(xml: string): boolean {
  return ISOLATED_SDK.test(projectSdk(xml) ?? '');
}

function manifest(path: string, xml: string, central: ReadonlyMap<string, string | null> | undefined) {
  const sdk = projectSdk(xml);
  const targetFramework = property(xml, 'TargetFramework') ?? property(xml, 'TargetFrameworks') ?? null;
  const packages = references(xml, 'PackageReference').map(({ name, version }) => ({ name, version: version ?? central?.get(name.toLowerCase()) ?? null }));
  return { path, xml, sdk, targetFramework, packages, extensions: posix.basename(path).toLowerCase() === 'extensions.csproj' };
}

function readSettings(project: string, file: string | undefined, read: (path: string) => string) {
  let values: Record<string, unknown> = {};
  const text = file ? read(file) : '';
  if (text) {
    try {
      const parsed = JSON.parse(text) as { Values?: unknown } | null;
      if (parsed?.Values && typeof parsed.Values === 'object') values = parsed.Values as Record<string, unknown>;
    } catch {
      return { snapshot: { project, localSettings: file ?? null, workerRuntime: null }, insights: false, invalid: true };
    }
  }
  const keys = new Map(Object.entries(values).map(([key, value]) => [key.toUpperCase(), value]));
  const runtime = keys.get('FUNCTIONS_WORKER_RUNTIME');
  const workerRuntime = typeof runtime === 'string'
    ? (/^(?:dotnet(?:-isolated)?|node|python|powershell|java|custom)$/i.test(runtime) ? runtime.toLowerCase() : 'other') : null;
  return {
    snapshot: { project, localSettings: file ?? null, workerRuntime },
    insights: ['APPLICATIONINSIGHTS_CONNECTION_STRING', 'APPINSIGHTS_INSTRUMENTATIONKEY'].some(key => keys.has(key)),
    invalid: false,
  };
}

function checklist(project: MigrationProject, code: CodeInventory, settings: MigrationSettings, xml: string, insights: boolean): string[] {
  const edits: string[] = [];
  const add = (text: string): void => { edits.push(`${project.path}: ${text}`); };
  const hasPackage = (name: string): boolean => project.packages.some(item => item.name.toLowerCase() === name.toLowerCase());
  const netFramework = targetsNetFramework(project.targetFramework);
  const http = code.httpTriggers.count || hasPackage(`${WEBJOBS_EXTENSIONS}.Http`) || hasPackage(EXTENSION('Http.AspNetCore')) || hasPackage(EXTENSION('Http'));
  if (!ISOLATED_SDK.test(project.sdk ?? '')) add('Set the project SDK to Azure.Functions.Sdk with a supported version. Verify the target framework is supported.');
  add(`${hasPackage(WORKER) ? 'Keep' : 'Add'} the explicit ${WORKER} package reference.`);
  for (const item of project.packages) {
    if (item.action === 'remove') {
      const review = LEGACY_PACKAGE.test(item.name) && /\.extensions\./i.test(item.name)
        ? ' Check binding support and choose an isolated alternative before removing it.' : '';
      add(`Remove ${item.name}.${review}`);
    } else if (item.action === 'replace') {
      const missing = item.replacement.filter(name => !hasPackage(name));
      add(missing.length ? `Replace ${item.name} with ${missing.join(', ')}.` : `Remove ${item.name}; the replacement packages are already referenced.`);
    }
  }
  if (http && !netFramework) {
    if (!hasPackage(EXTENSION('Http.AspNetCore')) && !hasPackage(`${WEBJOBS_EXTENSIONS}.Http`)) add(`Add ${EXTENSION('Http.AspNetCore')} for the HTTP trigger.`);
    if (![...tags(xml, 'FrameworkReference')].some(tag => attribute(tag[1], 'Include')?.toLowerCase() === 'microsoft.aspnetcore.app')) {
      add('Add FrameworkReference Microsoft.AspNetCore.App.');
    }
  } else if (http && !hasPackage(EXTENSION('Http')) && !hasPackage(`${WEBJOBS_EXTENSIONS}.Http`)) {
    add(`Add ${EXTENSION('Http')} for HTTP on .NET Framework.`);
  }
  if (code.timerTriggers.count && !hasPackage(EXTENSION('Timer')) && !hasPackage(`${WEBJOBS_EXTENSIONS}.Timer`)) add(`Add ${EXTENSION('Timer')} for TimerTrigger.`);
  if (insights) {
    const supplied = new Set(project.packages.flatMap(item => item.action === 'replace' ? item.replacement : [item.name]));
    const missing = INSIGHTS.filter(name => !supplied.has(name) && !hasPackage(name));
    if (missing.length) add(`Add ${missing.join(' and ')} for Application Insights.`);
  }
  add(`Create or update Program.cs to start the isolated worker with ${http && !netFramework ? 'ConfigureFunctionsWebApplication' : 'ConfigureFunctionsWorkerDefaults'}.`);
  if (code.startup.count) add('Move FunctionsStartup service and configuration setup to Program.cs. Remove the startup class and assembly attribute after porting.');
  if (insights) add('Configure Application Insights in Program.cs with AddApplicationInsightsTelemetryWorkerService and ConfigureFunctionsApplicationInsights. Review worker log filters.');
  if (code.functionNameAttributes.count) add('Replace [FunctionName] with [Function] and use the isolated worker namespaces.');
  else if (code.webJobsImports.count) add('Replace Microsoft.Azure.WebJobs imports with isolated worker namespaces.');
  if (code.bindingAttributes.count) add('Update the listed trigger and binding attributes, parameter types, and return types to their isolated equivalents.');
  if (code.loggerParameters.count) add('Remove ILogger function parameters. Use constructor-injected ILogger<T> or FunctionContext.GetLogger.');
  if (code.asyncCollectors.count || code.outputParameters.count) add('Replace IAsyncCollector<T> and bound out parameters with return values or output properties. Use an Azure SDK client for dynamic writes.');
  if (code.binders.count) add('Replace Binder and IBinder with Azure SDK clients for dynamic bindings.');
  if (code.durableApis.count) add('Update in-process Durable Functions interfaces to isolated Durable Task types and verify orchestrator compatibility.');
  if (code.executionContext.count) {
    add('Replace WebJobs ExecutionContext with FunctionContext where invocation context is needed.');
    if (![...tags(xml, 'Using')].some(tag => attribute(tag[1], 'Include') === 'System.Threading.ExecutionContext' && attribute(tag[1], 'Alias') === 'ExecutionContext')) {
      add(`If code still refers to System.Threading.ExecutionContext, add ${EXECUTION_CONTEXT} to resolve the name.`);
    }
  }
  if (code.newtonsoftAttributes.count) add('Review Newtonsoft.Json attributes. System.Text.Json is the default; migrate the attributes or configure Newtonsoft.Json explicitly.');
  if (settings.workerRuntime !== 'dotnet-isolated') add(`Set Values.FUNCTIONS_WORKER_RUNTIME=dotnet-isolated in ${settings.localSettings ?? posix.join(posix.dirname(project.path), 'local.settings.json')}.`);
  add('Review host.json for binding-version changes. Build and verify triggers, outputs, and logging locally.');
  return edits;
}

export function scanMigration(root: string): MigrationScan {
  const files = walkProjectFiles(root, { include: file => /\.(?:csproj|cs)$/i.test(file) || /^(?:host\.json|local\.settings\.json|Directory\.Packages\.props)$/i.test(file) });
  const inventory: MigrationScan = { projects: [], code: emptyCodeInventory(), settings: [], checklist: [], notes: [] };
  function read(path: string): string {
    const text = readSmallProjectFile(join(root, path));
    if (text === null) inventory.notes.push(`Skipped ${path}: unreadable or larger than 512 KiB.`);
    return text ?? '';
  }
  const byDirectory = new Map<string, ReturnType<typeof manifest>[]>();
  const central = new Map<string, Map<string, string | null>>();
  const settings = new Map<string, string>();
  const hosts = new Set<string>();
  for (const path of files) {
    const folder = posix.dirname(path);
    switch (posix.basename(path).toLowerCase()) {
      case 'directory.packages.props':
        central.set(folder, new Map(references(read(path).replace(/<!--[\s\S]*?-->/g, ''), 'PackageVersion')
          .map(({ name, version }) => [name.toLowerCase(), version])));
        break;
      case 'local.settings.json': settings.set(folder, path); break;
      case 'host.json': hosts.add(folder); break;
    }
  }
  for (const path of files.filter(file => /\.csproj$/i.test(file))) {
    const folder = posix.dirname(path);
    const project = manifest(path, read(path).replace(/<!--[\s\S]*?-->/g, ''), nearest(central, folder));
    const projects = byDirectory.get(folder) ?? [];
    projects.push(project);
    byDirectory.set(folder, projects);
  }
  const source = new Map<string, string[]>();
  for (const path of files.filter(file => /\.cs$/i.test(file))) {
    const projects = nearest(byDirectory, posix.dirname(path));
    if (!projects) continue;
    const folder = posix.dirname(projects[0].path);
    const paths = source.get(folder) ?? [];
    paths.push(path);
    source.set(folder, paths);
  }
  for (const [folder, projects] of byDirectory) {
    const candidates = projects.filter(project => !project.extensions);
    const clearApps = candidates.filter(project => project.packages.some(item => MANIFEST_MODEL.test(item.name) || WORKER_PACKAGE.test(item.name))
      || ISOLATED_SDK.test(project.sdk ?? '') || property(project.xml, 'AzureFunctionsVersion'));
    const owner = clearApps.length === 1 ? clearApps[0] : candidates.length === 1 ? candidates[0] : undefined;
    const code = emptyCodeInventory();
    const startup: StartupInventory = { declarations: [], registrations: [] };
    let isolated = false;
    if (owner) {
      for (const file of source.get(folder) ?? []) {
        if (locateMigrationCode(file, read(file), code, startup)) isolated = true;
      }
      summarizeStartup(code, startup);
    } else if (candidates.length > 1 && source.has(folder)) {
      inventory.notes.push(`Skipped C# source in ${folder}: multiple projects share the directory. Inspect their Compile items to resolve ownership.`);
    }
    const legacy = code.functionNameAttributes.count > 0 || code.startup.count > 0;
    for (const item of projects) {
      const { snapshot, insights, invalid } = readSettings(item.path, item === owner ? settings.get(folder) : undefined, read);
      if (invalid) inventory.notes.push(`Could not parse ${snapshot.localSettings}. Check its JSON and read the worker runtime manually.`);
      const sourceOwner = item === owner;
      const app = clearApps.includes(item) || (sourceOwner && (legacy || isolated || hosts.has(folder)));
      const role = item.extensions ? 'extensions' : app ? 'app' : 'non-app';
      const inProcessEvidence = item.packages.some(pkg => MANIFEST_MODEL.test(pkg.name)) || (sourceOwner && legacy);
      const isolatedEvidence = ISOLATED_SDK.test(item.sdk ?? '') || item.packages.some(pkg => WORKER_PACKAGE.test(pkg.name)) || (sourceOwner && isolated);
      const model = !app ? 'unknown'
        : inProcessEvidence ? 'in-process'
          : isolatedEvidence ? 'isolated'
            : snapshot.workerRuntime === 'dotnet' || item.packages.some(pkg => LEGACY_PACKAGE.test(pkg.name)) ? 'in-process'
              : snapshot.workerRuntime === 'dotnet-isolated' ? 'isolated' : 'unknown';
      const packages = item.packages.map(({ name, version }) => packageAction(name, version, role, targetsNetFramework(item.targetFramework)));
      const project: MigrationProject = { path: item.path, role, sdk: item.sdk, targetFramework: item.targetFramework, model, packages };
      inventory.projects.push(project);
      if (!app) continue;
      inventory.settings.push(snapshot);
      if (sourceOwner) {
        for (const key of Object.keys(code) as (keyof CodeInventory)[]) {
          inventory.code[key].count += code[key].count;
          const target: Location[] = inventory.code[key].samples;
          target.push(...code[key].samples.slice(0, 10 - target.length));
        }
      }
      if (model === 'in-process') {
        inventory.checklist.push(...checklist(project, sourceOwner ? code : emptyCodeInventory(), snapshot, item.xml,
          insights || packages.some(pkg => /applicationinsights/i.test(pkg.name))));
      } else if (model === 'unknown') {
        inventory.notes.push(`Confirm the worker model for ${item.path} before applying migration edits.`);
      }
    }
  }
  inventory.projects.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  return inventory;
}
