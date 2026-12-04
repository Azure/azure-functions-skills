import { existsSync, lstatSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import {
  checkFinding,
  deadlineStatus,
  languageFinding,
  modelFinding,
  type CheckFinding,
  type DeprecatedSetting,
  type Evidence,
  type LoadedLifecycle,
  type RuleData,
} from '../lifecycle.js';
import { readSmallProjectFile as readSmall, walkProjectFiles } from '../local/project-files.js';

const MAX_DEPTH = 4;
const MAX_FILES = 2000;
const MAX_SOURCE_FILES = 300;
const SOURCE_FILES = /\.(?:py|cs|fs|js|mjs|cjs|ts|java|ps1)$|(?:^|\/)function\.json$/;
const DURABLE_SOURCE = 'https://learn.microsoft.com/azure/azure-functions/durable/durable-functions-task-hubs';
const DURABLE_PATTERNS = [
  /"type"\s*:\s*"(?:orchestrationTrigger|activityTrigger|entityTrigger)"/,
  /\.\s*(?:orchestration|activity|entity)_trigger\s*\(/,
  /\[\s*(?:OrchestrationTrigger|ActivityTrigger|EntityTrigger)\b/,
  /\bdf\.app\.(?:orchestration|activity|entity)\s*\(/,
  /@Durable(?:Orchestration|Activity|Entity)Trigger\b/,
];
const BLUEPRINT = /^\s*(\w+)\s*=\s*(?:\w+\.)?(?:Blueprint|DFBlueprint)\s*\(/m;
const REGISTER = /\.\s*register_(?:functions|blueprint)\s*\(/;
export const KNOWN_WORKERS = /^(?:dotnet|dotnet-isolated|java|python|node|powershell|native|custom)$/i;
const DOTNET_MIGRATION = 'https://learn.microsoft.com/azure/azure-functions/migrate-dotnet-to-isolated-model';
const APPLICATION_INSIGHTS_SETTING = 'APPLICATIONINSIGHTS_CONNECTION_STRING';
const EXECUTION_CONTEXT_ALIAS = /\b(global\s+)?using\s+ExecutionContext\s*=\s*(?:global::)?System\.Threading\.ExecutionContext\s*;/g;

interface LocalSettings {
  file: string;
  keys: string[];
  workerRuntime: string | null;
}

interface CSharpSource {
  file: string;
  code: string;
}

function maskText(text: string): string {
  return text.replace(/[^\n]/g, ' ');
}

function csharpCode(text: string): string {
  return text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|("""+)[\s\S]*?\1|@"(?:[^"]|"")*"|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, maskText);
}

export interface ProjectFacts {
  projectPath: string;
  fileCount: number;
  truncated: boolean;
  functionRoots: string[];
  language?: string;
  programmingModel?: string;
  hostVersion?: string | null;
  extensionBundle?: string;
  workerRuntime?: string | null;
  localSettingKeys?: string[];
  targetFrameworks?: string[];
  functionsVersion?: string;
  nodeVersion?: string;
  hostingPlan?: string;
  hasAzureYaml: boolean;
}

function walk(root: string): string[] {
  return walkProjectFiles(root, { maxDepth: MAX_DEPTH, maxFiles: MAX_FILES });
}

function lineOf(text: string, index: number): number | undefined {
  return index < 0 ? undefined : text.slice(0, index).split('\n').length;
}

function lineMatching(text: string, pattern: RegExp): number | undefined {
  const match = pattern.exec(text);
  return match ? lineOf(text, match.index) : undefined;
}

function unaliasedExecutionContext(xml: string, sources: readonly CSharpSource[]): Evidence | undefined {
  const projectAlias = [...xml.matchAll(/<Using\s+([^>]+)>/gi)].some(([, attributes]) =>
    /\bInclude\s*=\s*(['"])System\.Threading\.ExecutionContext\1/i.test(attributes)
    && /\bAlias\s*=\s*(['"])ExecutionContext\1/i.test(attributes));
  if (projectAlias) return;
  let evidence: Evidence | undefined;
  for (const { file, code } of sources) {
    const aliases = [...code.matchAll(EXECUTION_CONTEXT_ALIAS)];
    if (aliases.some(alias => alias[1])) return;
    if (aliases.length || evidence) continue;
    const line = lineMatching(code, /(?<!\.\s*)\bExecutionContext\b/);
    if (line !== undefined) evidence = { file, line };
  }
  return evidence;
}

function applicationInsightsSignal(file: string, xml: string, sources: readonly CSharpSource[], settings?: LocalSettings): Evidence | undefined {
  if (/<PackageReference\s+[^>]*?\bInclude\s*=\s*(['"])(?:Microsoft\.Azure\.Functions\.Worker\.(?:ApplicationInsights|OpenTelemetry)|Azure\.Monitor\.OpenTelemetry\.(?:AspNetCore|Exporter))\1/i.test(xml)) return;
  if (sources.some(({ code }) => /\.\s*(?:UseAzureMonitor|UseFunctionsWorkerDefaults)\s*\(/.test(code))) return;
  const packageRef = /<PackageReference\s+[^>]*?\bInclude\s*=\s*(['"])Microsoft\.ApplicationInsights(?:\.[\w.-]+)?\1/i.exec(xml);
  if (packageRef) return { file, line: lineOf(xml, packageRef.index) };
  if (settings?.keys.includes(APPLICATION_INSIGHTS_SETTING)) return { file: settings.file, property: `Values.${APPLICATION_INSIGHTS_SETTING}` };
  for (const source of sources) {
    const line = lineMatching(source.code, /\b(?:Microsoft\.ApplicationInsights|TelemetryClient|AddApplicationInsightsTelemetryWorkerService|ConfigureFunctionsApplicationInsights)\b/);
    if (line !== undefined) return { file: source.file, line };
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function versionLess(actual: string, minimum: string): boolean {
  const a = actual.split('.').map(Number);
  const b = minimum.split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) < (b[index] ?? 0);
  }
  return false;
}

/** Package names in requirements.txt, normalized to lowercase with dashes, mapped to their line. */
export function requirementNames(text: string): Map<string, number> {
  const names = new Map<string, number>();
  text.split('\n').forEach((raw, index) => {
    const line = raw.replace(/#.*/, '').trim();
    if (!line || line.startsWith('-')) return;
    const name = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line)?.[1];
    if (name) names.set(name.toLowerCase().replace(/[._]/g, '-'), index + 1);
  });
  return names;
}

interface IgnoreRule {
  base: string;
  negate: boolean;
  folderOnly: boolean;
  anchored: boolean;
  pattern: RegExp;
}

function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*' && glob[index + 1] === '*') {
      out += '.*';
      index += 1;
      if (glob[index + 1] === '/') index += 1;
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** Parses the common .gitignore forms: comments, negation, anchored and folder patterns, and * ** ? globs. */
export function parseGitignore(text: string, base: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split('\n')) {
    let line = raw.replace(/\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1);
    const folderOnly = line.endsWith('/');
    if (folderOnly) line = line.slice(0, -1);
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.slice(1);
    if (!line) continue;
    rules.push({ base, negate, folderOnly, anchored, pattern: globToRegExp(line) });
  }
  return rules;
}

/** True when the rules ignore the path (relative to the Git root, with "/" separators) or one of its folders. */
export function isIgnored(rules: readonly IgnoreRule[], file: string): boolean {
  const parts = file.split('/');
  for (let depth = 1; depth <= parts.length; depth += 1) {
    const candidate = parts.slice(0, depth).join('/');
    const folder = depth < parts.length;
    let ignored = false;
    for (const rule of rules) {
      if (rule.folderOnly && !folder) continue;
      if (rule.base && !candidate.startsWith(`${rule.base}/`)) continue;
      const relativePath = rule.base ? candidate.slice(rule.base.length + 1) : candidate;
      const target = rule.anchored ? relativePath : relativePath.split('/').pop() ?? '';
      if (rule.pattern.test(target)) ignored = !rule.negate;
    }
    if (ignored) return true;
  }
  return false;
}

function gitRoot(start: string): string | null {
  let current = start;
  for (;;) {
    if (existsSync(join(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function deprecatedSettingFindings(rules: RuleData, names: readonly string[], evidenceFor: (name: string) => Evidence[], flex = false): CheckFinding[] {
  const data = rules.deprecatedSettings;
  const present = new Set(names);
  const results = new Map<string, CheckFinding>();
  const add = (entry: DeprecatedSetting, onFlex: boolean): void => {
    results.set(entry.name, checkFinding({
      code: `config.deprecated-setting.${entry.name}`,
      status: 'deprecated',
      message: onFlex ? `${entry.name} is not used on the Flex Consumption plan.` : `${entry.name} is deprecated.`,
      fix: entry.replacement ? `Use ${entry.replacement} instead.` : `Remove ${entry.name}.`,
      source: data.source,
      evidence: evidenceFor(entry.name),
    }));
  };
  for (const entry of data.settings) if (present.has(entry.name)) add(entry, false);
  if (flex) {
    for (const entry of data.flexConsumption) {
      if (entry.platformManaged || results.has(entry.name) || !present.has(entry.name)) continue;
      add(entry, true);
    }
  }
  return [...results.values()];
}

class ProjectScan {
  readonly files: string[];
  readonly facts: ProjectFacts;
  readonly findings: CheckFinding[] = [];
  private readonly hosts: { file: string; data: Record<string, unknown> | null }[] = [];
  private readonly settingFiles: LocalSettings[] = [];
  private readonly isolatedProjects = new Map<string, string>();

  constructor(private readonly root: string, private readonly loaded: LoadedLifecycle, private readonly day: string) {
    this.files = walk(root);
    this.facts = { projectPath: root, fileCount: this.files.length, truncated: this.files.length >= MAX_FILES, functionRoots: [], hasAzureYaml: this.files.includes('azure.yaml') };
  }

  private read(file: string): string | null {
    return readSmall(join(this.root, file));
  }

  private named(name: string): string[] {
    return this.files.filter(file => posix.basename(file) === name);
  }

  reviewInputs(): { hasDependencies: boolean; hasIaC: boolean } {
    return {
      hasDependencies: this.files.some(file => /(?:^|\/)(?:package\.json|requirements\.txt|pom\.xml|build\.gradle|go\.mod)$|\.csproj$/i.test(file)),
      hasIaC: this.files.some(file => {
        if (/\.(?:bicep|tf|tf\.json)$|(?:^|\/)azure\.yaml$/i.test(file)) return true;
        if (!/\.json$/i.test(file) || /(?:^|\/)local\.settings\.json$/i.test(file)) return false;
        return /"\$schema"\s*:\s*"https?:\/\/schema\.management\.azure\.com\/schemas\/[^"]*deploymentTemplate\.json(?:#[^"]*)?"/i.test(this.read(file) ?? '');
      }),
    };
  }

  run(): void {
    const hostFiles = this.named('host.json');
    this.facts.functionRoots = hostFiles.map(file => posix.dirname(file));
    if (!hostFiles.length) {
      this.findings.push(checkFinding({ code: 'config.no-host-json', status: 'problem', message: 'No host.json was found; this folder does not look like an Azure Functions project.', fix: 'Pass --dir with the Function App folder (the one with host.json).', evidence: [{ file: '.' }] }));
    }
    for (const file of hostFiles) this.scanHost(file);
    const dotnetProjects = this.files.filter(name => /\.(?:csproj|fsproj)$/i.test(name) && posix.basename(name).toLowerCase() !== 'extensions.csproj');
    for (const file of dotnetProjects) this.scanCsproj(file);
    for (const file of this.named('package.json')) this.scanPackageJson(file);
    this.detectPython();
    for (const file of this.named('local.settings.json')) this.scanLocalSettings(file);
    for (const file of this.files.filter(name => name.endsWith('.bicep'))) this.scanBicep(file);
    for (const { file, keys } of this.settingFiles) {
      this.findings.push(...deprecatedSettingFindings(this.loaded.rules, keys, name => [{ file, property: `Values.${name}` }]));
    }
    this.secretFiles();
    const texts = this.sourceTexts();
    this.dotnetMigration(dotnetProjects, texts);
    this.durable(texts);
    if (this.facts.language === 'python') this.python(texts);
    this.go();
  }

  private scanHost(file: string): void {
    const text = this.read(file);
    if (text === null) return;
    const host = parseJson(text);
    if (!host || typeof host !== 'object') {
      this.hosts.push({ file, data: null });
      this.findings.push(checkFinding({ code: 'config.host-json-invalid', status: 'problem', message: `${file} is not valid JSON; the Functions host cannot start.`, fix: 'Fix the JSON syntax.', evidence: [{ file }] }));
      return;
    }
    const data = host as { version?: unknown; extensionBundle?: { version?: unknown } };
    this.hosts.push({ file, data: host as Record<string, unknown> });
    this.facts.hostVersion = typeof data.version === 'string' ? data.version : null;
    const hostSource = this.loaded.lifecycle.hostVersions['~3']?.source ?? null;
    if (data.version !== '2.0') {
      this.findings.push(checkFinding({
        code: 'runtime.host-json-version',
        status: 'unsupported',
        message: data.version ? `host.json version ${String(data.version)} is for an unsupported runtime.` : 'host.json has no version.',
        fix: 'Set "version": "2.0" in host.json and run on Functions runtime 4.x.',
        source: hostSource,
        evidence: [{ file, line: lineMatching(text, /"version"/), value: String(data.version ?? '') }],
      }));
    }
    const range = data.extensionBundle?.version;
    if (typeof range !== 'string') return;
    this.facts.extensionBundle = range;
    const major = /\[(\d+)\./.exec(range)?.[1];
    const entry = major ? this.loaded.lifecycle.extensionBundles[major] : undefined;
    if (!entry) return;
    const current = this.loaded.rules.extensionBundle.range;
    this.findings.push(checkFinding({
      code: `bundle.v${major}`,
      status: entry.status,
      message: entry.status === 'unsupported' ? `Extension bundle ${major}.x is out of support.` : `Extension bundle ${major}.x has a newer version.`,
      fix: `Set extensionBundle.version to "${current}" in host.json.`,
      source: entry.source,
      evidence: [{ file, line: lineMatching(text, /"extensionBundle"/), value: range }],
    }));
  }

  private scanCsproj(file: string): void {
    const content = this.read(file);
    if (content === null) return;
    const text = content.replace(/<!--[\s\S]*?-->/g, maskText);
    this.facts.language ??= 'dotnet';
    const frameworks = /<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/i.exec(text);
    if (frameworks) {
      const list = frameworks[1].split(';').map(item => item.trim()).filter(Boolean);
      this.facts.targetFrameworks = list;
      for (const version of list) {
        const finding = languageFinding(this.loaded, 'dotnet', version.toLowerCase(), this.day, [{ file, line: lineOf(text, frameworks.index), value: version }]);
        if (finding) this.findings.push(finding);
      }
    }
    const functionsVersion = /<AzureFunctionsVersion>([^<]+)<\/AzureFunctionsVersion>/i.exec(text);
    if (functionsVersion) {
      const value = functionsVersion[1].trim();
      this.facts.functionsVersion = value;
      if (!/^v4$/i.test(value)) {
        this.findings.push(checkFinding({
          code: 'runtime.functions-version',
          status: 'unsupported',
          message: `AzureFunctionsVersion ${value} is out of support.`,
          fix: 'Set <AzureFunctionsVersion>v4</AzureFunctionsVersion>.',
          source: this.loaded.lifecycle.hostVersions['~3']?.source ?? null,
          evidence: [{ file, line: lineOf(text, functionsVersion.index), value }],
        }));
      }
    }
    const inProcess = /<PackageReference\s+[^>]*?\bInclude\s*=\s*(['"])Microsoft\.NET\.Sdk\.Functions\1/i.exec(text);
    if (inProcess) {
      this.facts.programmingModel = 'dotnet-in-process';
      const finding = modelFinding(this.loaded, 'dotnet-in-process', this.day, [{ file, line: lineOf(text, inProcess.index), value: 'Microsoft.NET.Sdk.Functions' }]);
      if (finding) this.findings.push(finding);
    } else if (/<PackageReference\s+[^>]*?\bInclude\s*=\s*(['"])Microsoft\.Azure\.Functions\.Worker\1/i.test(text)) {
      this.facts.programmingModel = 'dotnet-isolated';
      this.isolatedProjects.set(file, text);
    }
  }

  private dotnetMigration(projects: readonly string[], texts: ReadonlyMap<string, string>): void {
    if (!this.isolatedProjects.size) return;
    const directories = new Set(projects.map(file => posix.dirname(file)));
    const sourceByDirectory = new Map<string, CSharpSource[]>();
    for (const [file, text] of texts) {
      if (!file.endsWith('.cs')) continue;
      let directory = posix.dirname(file);
      while (directory !== '.' && !directories.has(directory)) directory = posix.dirname(directory);
      const sources = sourceByDirectory.get(directory) ?? [];
      sources.push({ file, code: csharpCode(text) });
      sourceByDirectory.set(directory, sources);
    }
    for (const [file, xml] of this.isolatedProjects) {
      const directory = posix.dirname(file);
      const sources = sourceByDirectory.get(directory) ?? [];
      const settings = this.settingFiles.find(entry => posix.dirname(entry.file) === directory);
      const worker = settings?.workerRuntime;
      if (settings && worker && worker !== 'dotnet-isolated') {
        this.findings.push(checkFinding({
          code: 'dotnet.isolated-worker-runtime', status: 'problem',
          message: 'The project references Microsoft.Azure.Functions.Worker, but local FUNCTIONS_WORKER_RUNTIME is not dotnet-isolated.',
          fix: 'Set Values.FUNCTIONS_WORKER_RUNTIME to dotnet-isolated in local.settings.json.',
          source: `${DOTNET_MIGRATION}#local-settings-json-file`,
          evidence: [{ file: settings.file, property: 'Values.FUNCTIONS_WORKER_RUNTIME', value: worker }],
        }));
      }

      const context = unaliasedExecutionContext(xml, sources);
      if (context) this.findings.push(checkFinding({
        code: 'dotnet.isolated-execution-context', status: 'recommended',
        message: 'Isolated worker code uses unqualified ExecutionContext without an explicit threading alias.',
        fix: 'Review what the code needs. If it means System.Threading.ExecutionContext, qualify it or use the alias shown in the migration guide. Do not use the threading type as a substitute for invocation context.',
        source: `${DOTNET_MIGRATION}#project-file`, evidence: [context],
      }));

      const telemetry = applicationInsightsSignal(file, xml, sources, settings);
      if (telemetry) this.findings.push(checkFinding({
        code: 'dotnet.isolated-application-insights', status: 'recommended',
        message: 'The isolated app has Application Insights indicators but does not reference Microsoft.Azure.Functions.Worker.ApplicationInsights.',
        fix: 'Decide whether to add Microsoft.Azure.Functions.Worker.ApplicationInsights and register direct telemetry (AddApplicationInsightsTelemetryWorkerService and ConfigureFunctionsApplicationInsights), or record that host-only telemetry (relay through the Functions host) is intended.',
        source: 'https://learn.microsoft.com/azure/azure-functions/dotnet-isolated-process-guide#application-insights',
        evidence: [telemetry],
      }));
    }
  }

  private scanPackageJson(file: string): void {
    const text = this.read(file);
    if (text === null) return;
    const pkg = parseJson(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; engines?: { node?: string } } | undefined;
    const range = pkg?.dependencies?.['@azure/functions'] ?? pkg?.devDependencies?.['@azure/functions'];
    if (!range) return;
    this.facts.language ??= 'node';
    const major = Number(/(\d+)/.exec(range)?.[1]);
    if (major && major < 4) {
      this.facts.programmingModel = 'node-v3';
      const finding = modelFinding(this.loaded, 'node-v3', this.day, [{ file, line: lineMatching(text, /"@azure\/functions"/), value: range }]);
      if (finding) this.findings.push(finding);
    } else if (major >= 4) {
      this.facts.programmingModel = 'node-v4';
    }
    const engine = /(\d+)/.exec(pkg?.engines?.node ?? '')?.[1];
    if (engine) {
      this.facts.nodeVersion = engine;
      const finding = languageFinding(this.loaded, 'node', engine, this.day, [{ file, line: lineMatching(text, /"node"\s*:/), value: pkg?.engines?.node }]);
      if (finding) this.findings.push(finding);
    }
  }

  private detectPython(): void {
    if (this.facts.language) return;
    const v2 = this.named('function_app.py');
    const v1 = this.named('function.json').filter(file => this.functionJsonIsPython(file));
    const requirements = this.named('requirements.txt').some(file => /^azure-functions\b/im.test(this.read(file) ?? ''));
    if (!v2.length && !v1.length && !requirements) return;
    this.facts.language = 'python';
    if (v2.length) {
      this.facts.programmingModel = 'python-v2';
    } else if (v1.length) {
      this.facts.programmingModel = 'python-v1';
      const finding = modelFinding(this.loaded, 'python-v1', this.day, v1.slice(0, 5).map(file => ({ file })));
      if (finding) this.findings.push(finding);
    }
  }

  private functionJsonIsPython(file: string): boolean {
    const data = parseJson(this.read(file) ?? '') as { scriptFile?: string } | undefined;
    if (data?.scriptFile) return data.scriptFile.endsWith('.py');
    return this.files.some(name => posix.dirname(name) === posix.dirname(file) && name.endsWith('.py'));
  }

  private scanLocalSettings(file: string): void {
    const text = this.read(file);
    if (text === null) return;
    // Read key names only; never keep a value except a known worker name.
    const values = (parseJson(text) as { Values?: Record<string, unknown> } | undefined)?.Values;
    if (!values || typeof values !== 'object') return;
    const keys = Object.keys(values).sort();
    this.facts.localSettingKeys = keys;
    const raw = typeof values.FUNCTIONS_WORKER_RUNTIME === 'string' ? values.FUNCTIONS_WORKER_RUNTIME.trim() : '';
    const workerRuntime = raw ? (KNOWN_WORKERS.test(raw) ? raw.toLowerCase() : 'other') : null;
    this.settingFiles.push({ file, keys, workerRuntime });
    this.facts.workerRuntime = workerRuntime;
    if (!keys.includes('AzureWebJobsStorage') && !keys.some(key => key.startsWith('AzureWebJobsStorage__'))) {
      this.findings.push(checkFinding({
        code: 'config.storage-missing',
        status: 'problem',
        message: `${file} has no AzureWebJobsStorage setting; most triggers need host storage.`,
        fix: 'Set AzureWebJobsStorage to UseDevelopmentStorage=true and run Azurite (`local verify --start-azurite`).',
        evidence: [{ file, property: 'Values.AzureWebJobsStorage' }],
      }));
    }
    if (!raw) {
      this.findings.push(checkFinding({
        code: 'config.worker-runtime-missing',
        status: 'problem',
        message: `${file} has no FUNCTIONS_WORKER_RUNTIME setting.`,
        fix: 'Set FUNCTIONS_WORKER_RUNTIME to the language worker of the app.',
        evidence: [{ file, property: 'Values.FUNCTIONS_WORKER_RUNTIME' }],
      }));
    }
    if (workerRuntime === 'dotnet' && !this.isolatedProjects.size && this.facts.programmingModel !== 'dotnet-in-process') {
      this.facts.programmingModel = 'dotnet-in-process';
      const finding = modelFinding(this.loaded, 'dotnet-in-process', this.day, [{ file, property: 'Values.FUNCTIONS_WORKER_RUNTIME', value: 'dotnet' }]);
      if (finding) this.findings.push(finding);
    }
  }

  private scanBicep(file: string): void {
    const text = this.read(file);
    if (text === null) return;
    const y1 = /name:\s*'Y1'/.exec(text) ?? /tier:\s*'Dynamic'/.exec(text);
    const linux = /reserved:\s*true/.test(text) || /kind:\s*'[^']*linux/i.test(text);
    const flex = /name:\s*'FC1'/.test(text);
    if (flex) this.facts.hostingPlan ??= 'flex-consumption';
    if (y1 && linux) {
      this.facts.hostingPlan = 'linux-consumption';
      const plan = this.loaded.lifecycle.hostingPlans['linux-consumption'];
      this.findings.push(checkFinding({
        code: 'hosting.linux-consumption',
        status: deadlineStatus(plan.end, this.day) ?? 'eol-scheduled',
        message: `${plan.title} retires on ${plan.end ?? 'a future date'}.`,
        fix: `Move the infrastructure to the ${plan.target}.`,
        deadline: plan.end,
        source: plan.source,
        evidence: [{ file, line: lineOf(text, y1.index), value: y1[0] }],
      }));
    }
    const { settings, flexConsumption } = this.loaded.rules.deprecatedSettings;
    const quoted = (name: string): RegExp => new RegExp(`['"]${name}['"]`);
    const names = [...settings, ...flexConsumption].map(entry => entry.name).filter(name => quoted(name).test(text));
    this.findings.push(...deprecatedSettingFindings(this.loaded.rules, names, name => [{ file, line: lineOf(text, text.search(quoted(name))), value: name }], flex));
  }

  private secretFiles(): void {
    const { files: names, source } = this.loaded.rules.secretFiles;
    const secrets = this.files.filter(file => names.includes(posix.basename(file)));
    if (!secrets.length) return;
    const repository = gitRoot(this.root);
    // Outside a Git repository, nothing can be committed by mistake.
    if (!repository) return;
    const prefix = relative(repository, this.root).split(sep).join('/');
    const inRepo = (file: string): string => (prefix ? `${prefix}/${file}` : file);
    const rules: IgnoreRule[] = [];
    const exclude = readSmall(join(repository, '.git', 'info', 'exclude'));
    if (exclude) rules.push(...parseGitignore(exclude, ''));
    const folders = new Set(['']);
    for (const file of secrets) {
      const parts = inRepo(file).split('/');
      for (let depth = 1; depth < parts.length; depth += 1) folders.add(parts.slice(0, depth).join('/'));
    }
    for (const folder of [...folders].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))) {
      const text = readSmall(join(repository, folder, '.gitignore'));
      if (text) rules.push(...parseGitignore(text, folder));
    }
    for (const file of secrets.filter(name => !isIgnored(rules, inRepo(name)))) {
      this.findings.push(checkFinding({
        code: `security.secret-file.${file}`,
        status: 'problem',
        message: `${file} is not in .gitignore; it can hold connection strings and keys.`,
        fix: `Add ${posix.basename(file)} to .gitignore.`,
        source,
        evidence: [{ file }],
      }));
    }
  }

  private sourceTexts(): Map<string, string> {
    const texts = new Map<string, string>();
    for (const file of this.files.filter(name => SOURCE_FILES.test(name)).slice(0, MAX_SOURCE_FILES)) {
      const text = this.read(file);
      if (text !== null) texts.set(file, text);
    }
    return texts;
  }

  private durable(texts: Map<string, string>): void {
    let match: Evidence | undefined;
    for (const [file, text] of texts) {
      for (const pattern of DURABLE_PATTERNS) {
        const found = pattern.exec(text);
        if (found) {
          match = { file, line: lineOf(text, found.index), value: found[0].trim().slice(0, 80) };
          break;
        }
      }
      if (match) break;
    }
    if (!match) return;
    for (const host of this.hosts) {
      const extensions = host.data?.extensions as { durableTask?: unknown } | undefined;
      if (!host.data || extensions?.durableTask) continue;
      this.findings.push(checkFinding({
        code: 'config.durable-task-missing',
        status: 'recommended',
        message: 'The app has Durable Functions triggers, but host.json has no extensions.durableTask section, so it uses the default task hub name.',
        fix: 'Add extensions.durableTask with a hubName to host.json when apps share a storage account.',
        source: DURABLE_SOURCE,
        evidence: [{ file: host.file, property: 'extensions.durableTask' }, match],
      }));
    }
  }

  private python(texts: Map<string, string>): void {
    const { python, pythonWorkerPackage } = this.loaded.rules;
    const roots = this.facts.functionRoots.length ? this.facts.functionRoots : ['.'];
    for (const base of roots) {
      const at = (name: string): string => (base === '.' ? name : `${base}/${name}`);
      const requirementsFile = at('requirements.txt');
      const requirements = this.files.includes(requirementsFile) ? this.read(requirementsFile) : null;
      const names = requirements === null ? null : requirementNames(requirements);
      const providesFunctions = names !== null && [python.functionsPackage, ...(python.functionsPackageProviders ?? [])].some(name => names.has(name));
      if (names && this.facts.programmingModel === 'python-v2' && !providesFunctions) {
        this.findings.push(checkFinding({ code: 'python.functions-package-missing', status: 'problem', message: `requirements.txt does not list ${python.functionsPackage}; the Python v2 model needs it.`, fix: `Add ${python.functionsPackage} to requirements.txt.`, source: python.source, evidence: [{ file: requirementsFile }] }));
      }
      if (names?.has(pythonWorkerPackage.package)) {
        this.findings.push(checkFinding({
          code: 'python.worker-package',
          status: 'recommended',
          message: `requirements.txt lists ${pythonWorkerPackage.package}; the platform supplies the Python worker.`,
          fix: `Remove ${pythonWorkerPackage.package}. To control the runtime version on Python 3.13 and later, use ${pythonWorkerPackage.runtimePackage}.`,
          source: pythonWorkerPackage.source,
          evidence: [{ file: requirementsFile, line: names.get(pythonWorkerPackage.package), value: pythonWorkerPackage.package }],
        }));
      }
      const app = texts.get(at('function_app.py'));
      if (app !== undefined && !REGISTER.test(app)) {
        for (const [file, text] of texts) {
          if (!file.endsWith('.py') || file === at('function_app.py') || (base !== '.' && !file.startsWith(`${base}/`))) continue;
          const blueprint = BLUEPRINT.exec(text);
          if (!blueprint) continue;
          this.findings.push(checkFinding({
            code: `python.blueprint-unregistered.${file}`,
            status: 'problem',
            message: `The Blueprint in ${file} is not registered; function_app.py never calls register_functions, so the host does not find its functions.`,
            fix: 'Register the Blueprint in function_app.py with app.register_functions(...).',
            source: python.source,
            evidence: [{ file, line: lineOf(text, blueprint.index), value: blueprint[1] }, { file: at('function_app.py') }],
          }));
        }
      }
      const present = python.deployExclusions.filter(item => existsSync(join(this.root, base, item)));
      if (!present.length) continue;
      const ignoreFile = at('.funcignore');
      const ignore = this.files.includes(ignoreFile) ? this.read(ignoreFile) : null;
      const listed = new Set((ignore ?? '').split('\n').map(line => line.trim().replace(/^\//, '').replace(/\/$/, '')).filter(Boolean));
      const missing = present.filter(item => !listed.has(item));
      if (!missing.length) continue;
      const items = missing.join(', ');
      this.findings.push(checkFinding({
        code: 'python.deploy-exclusions',
        status: 'recommended',
        message: ignore === null ? 'The project has no .funcignore file.' : `.funcignore does not exclude ${items}.`,
        fix: `Add ${items} to .funcignore so they stay out of the deployment package.`,
        source: python.source,
        evidence: [{ file: ignoreFile, value: items }],
      }));
    }
  }

  private go(): void {
    const { go } = this.loaded.rules;
    const modules = this.named('go.mod');
    for (const { file, data } of this.hosts) {
      const handler = data?.customHandler;
      if (!handler || typeof handler !== 'object' || Array.isArray(handler)) continue;
      const description = (handler as { description?: { defaultExecutablePath?: unknown } }).description;
      const executable = description?.defaultExecutablePath;
      const goExecutable = typeof executable === 'string' && /(?:\.go$|(?:^|[/\\])go(?:\.exe)?$)/i.test(executable);
      const base = posix.dirname(file);
      const goModule = modules.some(module => {
        const moduleBase = posix.dirname(module);
        return moduleBase === base || moduleBase === '.' || base.startsWith(`${moduleBase}/`);
      });
      const goSource = this.files.some(name => posix.dirname(name) === base && name.endsWith('.go'));
      if (!goExecutable && !goModule && !goSource) continue;
      this.findings.push(checkFinding({
        code: 'go.custom-handler',
        status: 'recommended',
        message: 'This app is a Go custom handler and can migrate to the Go worker.',
        fix: 'Keep the custom-handler model when adding functions. To migrate, use the migrate playbook: docs get migrate/custom-handlers-to-go.',
        source: go.customHandlerSource ?? go.source,
        evidence: [{ file, property: 'customHandler' }],
      }));
    }

    for (const file of modules) {
      const text = this.read(file);
      if (!text || !text.toLowerCase().includes(go.workerModule.toLowerCase())) continue;
      this.facts.language ??= 'go';
      const directive = /^[ \t]*go[ \t]+(\d+\.\d+(?:\.\d+)?)[ \t]*$/m.exec(text);
      if (directive && versionLess(directive[1], go.minimumVersion)) {
        this.findings.push(checkFinding({ code: 'go.version', status: 'problem', message: `go.mod sets Go ${directive[1]}; the Azure Functions Go worker needs ${go.minimumVersion} or later.`, fix: `Set the go directive in go.mod to ${go.minimumVersion} or later.`, source: go.source, evidence: [{ file, line: lineOf(text, directive.index), value: directive[1] }] }));
      }
      const worker = this.facts.workerRuntime;
      if (worker && worker !== go.workerRuntime) {
        this.findings.push(checkFinding({ code: 'go.worker-runtime', status: 'problem', message: `FUNCTIONS_WORKER_RUNTIME is ${worker}; Go apps run on the ${go.workerRuntime} worker.`, fix: `Set FUNCTIONS_WORKER_RUNTIME to ${go.workerRuntime}.`, source: go.source, evidence: [{ file: 'local.settings.json', property: 'Values.FUNCTIONS_WORKER_RUNTIME', value: worker }] }));
      }
    }
  }
}

/** Scans a local Azure Functions project with deterministic rules. Read-only and bounded; never returns setting values. */
export function scanProject(root: string, loaded: LoadedLifecycle, day: string) {
  if (!existsSync(root) || !lstatSync(root).isDirectory()) throw new Error(`The folder does not exist: ${root}`);
  const scan = new ProjectScan(root, loaded, day);
  scan.run();
  return { facts: scan.facts, findings: scan.findings, reviewInputs: scan.reviewInputs() };
}
