import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { boolFlag, intFlag, stringFlag, type ParsedArgs } from '../args.js';
import type { BackgroundProcess, Environment, LocalDeps, LoopbackResponse } from '../local/exec.js';
import { withPath } from '../local/exec.js';
import { usesFunctionsSdk } from '../local/migration-scan.js';
import { EXIT, ToolError, type Finding } from '../output.js';
import { detectProject, type Language } from '../project.js';
import { scrubText } from '../redact.js';
import type { CommandSpec, ToolContext } from './types.js';

type Service = 'blob' | 'queue' | 'table';
type AzuriteState = 'not-needed' | 'running' | 'started' | 'not-running' | 'incomplete' | 'conflict';

const AZURITE_PORTS: Record<Service, number> = { blob: 10000, queue: 10001, table: 10002 };
const AZURITE_IMAGE = 'mcr.microsoft.com/azure-storage/azurite';
export const STATE_DIR = '.azure-functions';
const POLL_MS = 1_000;
const INSTALL_TIMEOUT_MS = 900_000;
const BODY_LIMIT = 2_000;
const TAIL_LINES = 40;
export const WORKER_RUNTIME: Partial<Record<Language, string>> = { python: 'python', node: 'node', dotnet: 'dotnet-isolated', powershell: 'powershell', go: 'native' };

const TRIGGERS: [string, RegExp][] = [
  ['timer', /timer_trigger\(|\bapp\.schedule\(|\bapp\.timer\(|\[TimerTrigger|@TimerTrigger|"timerTrigger"/],
  ['blob', /blob_trigger\(|\bapp\.storageBlob\(|\[BlobTrigger|@BlobTrigger|"blobTrigger"/],
  ['queue', /queue_trigger\(|\bapp\.storageQueue\(|\[QueueTrigger|@QueueTrigger|"queueTrigger"/],
  ['eventhub', /event_hub_message_trigger\(|\bapp\.eventHub\(|\[EventHubTrigger|@EventHubTrigger|"eventHubTrigger"/],
  ['durable', /orchestration_trigger\(|df\.app\.orchestration\(|\[OrchestrationTrigger|"orchestrationTrigger"|DFApp\(/],
];
const STORAGE_TRIGGERS = new Set(['timer', 'blob', 'queue', 'eventhub', 'durable']);
const SOURCE_EXTENSIONS = new Set(['.py', '.js', '.mjs', '.cjs', '.ts', '.mts', '.cs', '.fs', '.java', '.ps1', '.go', '.json']);
const SKIPPED = new Set(['node_modules', '.venv', 'venv', 'bin', 'obj', 'dist', 'target', 'infra', 'tests', 'test', '__pycache__', '.git', STATE_DIR]);

interface AdminFunction {
  name?: string;
  invoke_url_template?: string | null;
  config?: { bindings?: { type?: string; methods?: string[] }[] };
}

interface Run {
  deps: LocalDeps;
  context: ToolContext;
  dir: string;
  workDir: string;
  findings: Finding[];
  azurite?: { stop: () => Promise<void>; release: () => void };
  host?: BackgroundProcess;
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf-8').replace(/^\uFEFF/, ''));
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The folder with host.json: the given folder, an azure.yaml service, or a single child folder. */
export function findFunctionDir(root: string): string | undefined {
  if (existsSync(join(root, 'host.json'))) return root;
  const yaml = existsSync(join(root, 'azure.yaml')) ? readFileSync(join(root, 'azure.yaml'), 'utf-8') : '';
  for (const match of yaml.matchAll(/^\s+project:\s*["']?([^"'\s#]+)/gm)) {
    const candidate = resolve(root, match[1]);
    if (existsSync(join(candidate, 'host.json'))) return candidate;
  }
  const children = safeList(root).filter(name => !SKIPPED.has(name) && existsSync(join(root, name, 'host.json')));
  return children.length === 1 ? join(root, children[0]) : undefined;
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function scanTriggers(dir: string): string[] {
  const found = new Set<string>();
  let files = 0;
  const walk = (folder: string, depth: number) => {
    if (depth > 5 || files > 1000) return;
    for (const name of safeList(folder)) {
      const path = join(folder, name);
      if (SKIPPED.has(name)) continue;
      let stats;
      try { stats = statSync(path); } catch { continue; }
      if (stats.isDirectory()) walk(path, depth + 1);
      else if (SOURCE_EXTENSIONS.has(extname(name).toLowerCase()) && stats.size < 1_000_000 && name !== 'local.settings.json') {
        files++;
        const text = readFileSync(path, 'utf-8');
        for (const [kind, pattern] of TRIGGERS) if (pattern.test(text)) found.add(kind);
      }
    }
  };
  walk(dir, 0);
  return [...found];
}

export function ensureStateDir(dir: string): string {
  const state = join(dir, STATE_DIR);
  mkdirSync(state, { recursive: true });
  if (!existsSync(join(state, '.gitignore'))) writeFileSync(join(state, '.gitignore'), '*\n');
  return state;
}

export function localWorkDir(dir: string): string {
  const project = createHash('sha256').update(resolve(dir).toLowerCase()).digest('hex').slice(0, 16);
  const workDir = join(tmpdir(), 'azure-functions-local', project);
  mkdirSync(workDir, { recursive: true });
  return workDir;
}

function tail(text: string): string {
  return scrubText(text.split(/\r?\n/).slice(-TAIL_LINES).join('\n'));
}

function hashFiles(dir: string, files: string[]): string {
  const hash = createHash('sha256');
  for (const file of files) hash.update(`${file}\0${existsSync(join(dir, file)) ? readFileSync(join(dir, file)) : ''}\0`);
  return hash.digest('hex');
}

function ensureSettings(dir: string, language: Language): { created: boolean; values: Record<string, unknown> } {
  const path = join(dir, 'local.settings.json');
  const existing = readJson(path);
  if (existing) return { created: false, values: (existing.Values as Record<string, unknown> | undefined) ?? {} };
  const values: Record<string, string> = { FUNCTIONS_WORKER_RUNTIME: WORKER_RUNTIME[language] ?? language, AzureWebJobsStorage: 'UseDevelopmentStorage=true' };
  if (language === 'go') values.FUNCTIONS_CLI_NATIVE_LANGUAGE = 'go';
  writeFileSync(path, `${JSON.stringify({ IsEncrypted: false, Values: values }, null, 2)}\n`, { flag: 'wx' });
  return { created: true, values };
}

function requiredServices(triggers: string[]): Service[] {
  const services = new Set<Service>(['blob']);
  if (triggers.some(kind => kind === 'queue' || kind === 'blob' || kind === 'durable')) services.add('queue');
  if (triggers.includes('durable')) services.add('table');
  return [...services];
}

async function probeAzurite(deps: LocalDeps, required: Service[]): Promise<{ state: AzuriteState; missing: Service[]; foreign: Service[] }> {
  const services = Object.keys(AZURITE_PORTS) as Service[];
  const answers = await Promise.all(services.map(service => deps.http(`http://127.0.0.1:${AZURITE_PORTS[service]}/`, { timeoutMs: 2_000 })));
  const byService = new Map(services.map((service, index) => [service, answers[index]]));
  const foreign = services.filter(service => {
    const answer = byService.get(service);
    return answer !== null && answer !== undefined && !/azurite/i.test(answer.headers.server ?? '');
  });
  const missing = required.filter(service => !byService.get(service));
  if (foreign.length) return { state: 'conflict', missing, foreign };
  if (!missing.length) return { state: 'running', missing, foreign };
  return { state: answers.every(answer => !answer) ? 'not-running' : 'incomplete', missing, foreign };
}

async function startAzurite(run: Run, required: Service[]): Promise<void> {
  const { deps, dir, workDir } = run;
  const location = join(workDir, 'azurite');
  const process = deps.start('azurite', ['--silent', '--skipApiVersionCheck', '--location', location], { cwd: dir });
  if (process) {
    run.azurite = { stop: () => process.stop(), release: () => process.release() };
  } else {
    const ports = Object.values(AZURITE_PORTS).flatMap(port => ['-p', `127.0.0.1:${port}:${port}`]);
    const result = await deps.run('docker', ['run', '-d', '--rm', ...ports, AZURITE_IMAGE], { timeoutMs: INSTALL_TIMEOUT_MS });
    const container = result.stdout.trim().split(/\s+/).pop() ?? '';
    if (result.notFound || result.code !== 0 || !container) {
      throw new ToolError(EXIT.precheck, 'Azurite could not be started.', {
        findings: [{ severity: 'error', code: 'AzuriteUnavailable', message: result.notFound ? 'Neither the azurite command nor docker is on PATH.' : tail(result.stderr || result.stdout), fix: 'Install Azurite with `npm install -g azurite`, or start Docker Desktop, then run `local verify --start-azurite` again.' }],
      });
    }
    run.azurite = { stop: async () => { await deps.run('docker', ['stop', container], { timeoutMs: 60_000 }); }, release: () => undefined };
  }
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await probeAzurite(deps, required)).state === 'running') return;
    await run.context.sleep(POLL_MS);
  }
  throw new ToolError(EXIT.precheck, 'Azurite started but did not answer within 60 seconds.', {
    findings: [{ severity: 'error', code: 'AzuriteNotReady', message: `Azurite did not answer on ports ${required.map(service => AZURITE_PORTS[service]).join(', ')}.`, fix: 'Start Azurite yourself in another terminal (`azurite`), then rerun without --start-azurite.' }],
  });
}

async function prepareStorage(run: Run, args: ParsedArgs, values: Record<string, unknown>, triggers: string[]): Promise<{ connection: string; need: string; azurite: AzuriteState }> {
  const raw = typeof values.AzureWebJobsStorage === 'string' ? values.AzureWebJobsStorage : '';
  const connection = !raw ? 'missing' : /UseDevelopmentStorage=true|127\.0\.0\.1|localhost/i.test(raw) ? 'azurite' : raw.startsWith('@Microsoft.KeyVault') ? 'keyvault' : 'azure';
  const storageTriggers = triggers.filter(kind => STORAGE_TRIGGERS.has(kind));
  const need = storageTriggers.length ? 'required' : 'optional';
  if (connection === 'missing' && need === 'required') {
    throw new ToolError(EXIT.precheck, 'AzureWebJobsStorage is empty, but the app has storage-backed triggers.', {
      findings: [{ severity: 'error', code: 'StorageNotConfigured', message: `${storageTriggers.join(', ')} triggers need AzureWebJobsStorage.`, fix: 'Set "AzureWebJobsStorage": "UseDevelopmentStorage=true" in local.settings.json, then rerun with --start-azurite.' }],
    });
  }
  if (connection !== 'azurite') return { connection, need, azurite: 'not-needed' };
  const required = requiredServices(triggers);
  const probe = await probeAzurite(run.deps, required);
  const blocking = need === 'required';
  if (probe.state === 'running') return { connection, need, azurite: 'running' };
  if (probe.state === 'conflict' || probe.state === 'incomplete') {
    const finding: Finding = probe.state === 'conflict'
      ? { severity: blocking ? 'error' : 'warning', code: 'AzuritePortConflict', message: `Another program answers on port ${probe.foreign.map(service => AZURITE_PORTS[service]).join(', ')}.`, fix: 'Stop that program, or point AzureWebJobsStorage at a running Azurite.' }
      : { severity: blocking ? 'error' : 'warning', code: 'AzuriteIncomplete', message: `Azurite is running without the ${probe.missing.join(', ')} service.`, fix: 'Restart Azurite with all services (`azurite`, not `azurite-blob`).' };
    if (blocking) throw new ToolError(EXIT.precheck, finding.message, { findings: [finding] });
    run.findings.push(finding);
    return { connection, need, azurite: probe.state };
  }
  if (boolFlag(args, 'start-azurite')) {
    await startAzurite(run, required);
    return { connection, need, azurite: 'started' };
  }
  if (blocking) {
    throw new ToolError(EXIT.precheck, 'The app uses development storage, and Azurite is not running.', {
      findings: [{ severity: 'error', code: 'AzuriteNotRunning', message: `${storageTriggers.join(', ')} triggers need Azurite on ports ${required.map(service => AZURITE_PORTS[service]).join(', ')}.`, fix: 'Rerun with --start-azurite, or start `azurite` in another terminal.' }],
    });
  }
  run.findings.push({ severity: 'info', code: 'AzuriteNotRunning', message: 'Azurite is not running. HTTP functions run without it.', fix: 'Add --start-azurite to start it.' });
  return { connection, need, azurite: 'not-running' };
}

async function requireCommand(run: Run, command: string, args: string[], code: string, fix: string): Promise<void> {
  const result = await run.deps.run(command, args, { cwd: run.dir });
  if (result.notFound) {
    throw new ToolError(EXIT.precheck, `${command} is not on PATH.`, { findings: [{ severity: 'error', code, message: `${command} was not found.`, fix }], next: ['Run `env check` for install commands.'] });
  }
}

async function step(run: Run, steps: string[], command: string, args: string[], env?: Environment): Promise<string> {
  steps.push([command, ...args].join(' '));
  const result = await run.deps.run(command, args, { cwd: run.dir, timeoutMs: INSTALL_TIMEOUT_MS, env });
  if (result.notFound || result.code !== 0) {
    throw new ToolError(EXIT.failed, `\`${[command, ...args].join(' ')}\` failed.`, {
      findings: [{ severity: 'error', code: 'InstallFailed', message: result.notFound ? `${command} was not found.` : result.timedOut ? 'The command timed out.' : tail(result.stderr || result.stdout), fix: 'Fix the dependency error, then rerun `local verify`.' }],
    });
  }
  return result.stdout;
}

/** Installs dependencies and returns the environment for `func start`. */
async function install(run: Run, language: Language, skip: boolean, steps: string[]): Promise<{ env: Environment; skipped: boolean }> {
  const { deps, dir, workDir } = run;
  let env: Environment = deps.env;
  if (language === 'go') env = { ...env, FUNCTIONS_CLI_NATIVE_LANGUAGE: 'go' };
  if (language === 'python') {
    const bin = join(dir, '.venv', deps.platform === 'win32' ? 'Scripts' : 'bin');
    const python = join(bin, deps.platform === 'win32' ? 'python.exe' : 'python');
    env = { ...withPath(env, deps.platform, [bin]), VIRTUAL_ENV: join(dir, '.venv'), languageWorkers__python__defaultExecutablePath: python };
  }
  const inputs = language === 'python' ? ['requirements.txt'] : language === 'node' ? ['package.json', 'package-lock.json'] : [];
  if (skip || !inputs.length || !existsSync(join(dir, inputs[0]))) return { env, skipped: true };
  const marker = join(workDir, 'local-install.json');
  const hash = hashFiles(dir, inputs);
  const installed = language === 'python' ? existsSync(String(env.languageWorkers__python__defaultExecutablePath)) : existsSync(join(dir, 'node_modules'));
  if (installed && readJson(marker)?.hash === hash) return { env, skipped: true };
  if (language === 'python') {
    const python = String(env.languageWorkers__python__defaultExecutablePath);
    const hasVenv = existsSync(python);
    const uv = await deps.run('uv', ['--version'], { cwd: dir });
    if (!uv.notFound && uv.code === 0) {
      if (!hasVenv) await step(run, steps, 'uv', ['venv', '.venv']);
      await step(run, steps, 'uv', ['pip', 'install', '--python', python, '-r', 'requirements.txt']);
    } else {
      if (!hasVenv) {
        const base = (await deps.run('python', ['--version'], { cwd: dir })).notFound ? 'python3' : 'python';
        await step(run, steps, base, ['-m', 'venv', '.venv']);
      }
      await step(run, steps, python, ['-m', 'pip', 'install', '-r', 'requirements.txt']);
    }
  } else {
    await step(run, steps, 'npm', ['install']);
    const scripts = readJson(join(dir, 'package.json'))?.scripts as Record<string, unknown> | undefined;
    if (scripts?.build) await step(run, steps, 'npm', ['run', 'build']);
  }
  writeFileSync(marker, `${JSON.stringify({ language, hash }, null, 2)}\n`);
  return { env, skipped: false };
}

async function waitForHost(run: Run, port: number, timeoutSeconds: number): Promise<string> {
  let state = 'Starting';
  for (let attempt = 0; attempt < timeoutSeconds; attempt++) {
    const exit = run.host?.exitCode();
    if (exit !== undefined) {
      throw new ToolError(EXIT.failed, `The Functions host exited during startup (code ${exit}).`, {
        data: { hostOutput: tail(run.host?.output() ?? '') },
        findings: [{ severity: 'error', code: 'HostExited', message: 'func start stopped before the host was running.', fix: 'Read data.hostOutput, fix the first error, then rerun `local verify`.' }],
      });
    }
    const response = await run.deps.http(`http://127.0.0.1:${port}/admin/host/status`, { timeoutMs: 2_000 });
    state = parseState(response) ?? state;
    if (state === 'Running') return state;
    await run.context.sleep(POLL_MS);
  }
  throw new ToolError(EXIT.failed, `The Functions host did not reach Running within ${timeoutSeconds} seconds (last state: ${state}).`, {
    data: { hostOutput: tail(run.host?.output() ?? '') },
    findings: [{ severity: 'error', code: 'HostNotReady', message: `Last host state: ${state}.`, fix: 'Read data.hostOutput. If the build is slow, rerun with a larger --timeout.' }],
  });
}

function parseState(response: LoopbackResponse | null): string | undefined {
  if (response?.status !== 200) return undefined;
  try {
    const state = (JSON.parse(response.body) as { state?: unknown }).state;
    return typeof state === 'string' ? state : undefined;
  } catch {
    return undefined;
  }
}

async function readIndex(run: Run, port: number): Promise<AdminFunction[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await run.deps.http(`http://127.0.0.1:${port}/admin/functions`, { timeoutMs: 5_000 });
    if (response?.status === 200) {
      try {
        const list: unknown = JSON.parse(response.body);
        if (Array.isArray(list) && list.length) return list as AdminFunction[];
      } catch {
        // Retry below.
      }
    }
    await run.context.sleep(POLL_MS * 2);
  }
  return [];
}

function triggerOf(fn: AdminFunction): string {
  return fn.config?.bindings?.find(binding => /trigger$/i.test(binding.type ?? ''))?.type ?? 'unknown';
}

async function invoke(run: Run, port: number, index: AdminFunction[], requested?: string): Promise<{ function: string; method: string; status: number; body: string } | null> {
  const http = index.filter(fn => /^httpTrigger$/i.test(triggerOf(fn)) && fn.invoke_url_template);
  const target = requested ? http.find(fn => fn.name === requested) : http.find(fn => !String(fn.invoke_url_template).includes('{'));
  if (!target) {
    if (requested) {
      throw new ToolError(EXIT.usage, `"${requested}" is not an HTTP function in this app.`, { data: { httpFunctions: http.map(fn => fn.name) } });
    }
    run.findings.push({ severity: 'info', code: 'NoHttpCall', message: http.length ? 'Every HTTP route has a parameter, so none was called.' : 'The app has no HTTP functions; the host and index were checked only.', fix: http.length ? 'Pass --invoke <name> to call one.' : undefined });
    return null;
  }
  const url = new URL(String(target.invoke_url_template));
  const local = `http://127.0.0.1:${port}${url.pathname}${url.search}`;
  const methods = (target.config?.bindings?.find(binding => /^httpTrigger$/i.test(binding.type ?? ''))?.methods ?? []).map(method => method.toUpperCase());
  const method = !methods.length || methods.includes('GET') ? 'GET' : 'POST';
  const response = await run.deps.http(local, { method, body: method === 'POST' ? '{}' : undefined, timeoutMs: 30_000 });
  const result = { function: target.name ?? '', method, status: response?.status ?? 0, body: scrubText((response?.body ?? '').slice(0, BODY_LIMIT)) };
  if (!response || response.status >= 500) {
    run.findings.push({ severity: 'error', code: 'InvocationFailed', message: `${method} ${url.pathname} returned ${response?.status ?? 'no response'}.`, fix: 'Read data.hostOutput for the exception, fix it, then rerun.' });
  } else if (response.status >= 400) {
    run.findings.push({ severity: 'warning', code: 'InvocationRejected', message: `${method} ${url.pathname} returned ${response.status}; the function may need input.`, fix: `Call it with the input it expects, for example \`curl -X ${method} ${local}\` while \`func start\` runs.` });
  }
  return result;
}

/**
 * Core Tools cannot load extensions for an Azure.Functions.Sdk project from the project folder, and
 * `dotnet run` hands off to func only on .NET SDK 9+. Build once, then start func in the build output.
 */
async function hostDir(run: Run, language: Language, steps: string[], env: Environment, values: Record<string, unknown>): Promise<{ cwd: string; env: Environment }> {
  const needsBuildOutput = language === 'dotnet' && readdirSync(run.dir)
    .filter(file => /\.(cs|fs|vb)proj$/i.test(file))
    .some(file => usesFunctionsSdk(readFileSync(join(run.dir, file), 'utf-8')));
  if (!needsBuildOutput) return { cwd: run.dir, env };
  // -getProperty alone only evaluates the project; -t:Build makes the output folder exist.
  const output = await step(run, steps, 'dotnet', ['build', '--nologo', '-t:Build', '-getProperty:TargetDir']);
  const target = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).pop();
  if (!target || !existsSync(resolve(run.dir, target))) {
    throw new ToolError(EXIT.failed, 'dotnet build did not produce a build output folder.', {
      findings: [{ severity: 'error', code: 'BuildOutputMissing', message: `Expected the build output at ${target ?? '(no TargetDir reported)'}.`, fix: 'Run `dotnet build` in the project folder, fix any errors, then rerun local verify.' }],
    });
  }
  const cwd = resolve(run.dir, target);
  if (existsSync(join(cwd, 'local.settings.json')) || !existsSync(join(run.dir, 'local.settings.json'))) return { cwd, env };
  run.findings.push({
    severity: 'info', code: 'TargetLocalSettingsMissing',
    message: `local.settings.json is missing from ${cwd}, where func starts. Its Values were passed to func as environment variables.`,
    fix: 'To run func yourself, add <None Update="local.settings.json" CopyToOutputDirectory="PreserveNewest" /> to the project file.',
  });
  const settingsEnv = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)]));
  return { cwd, env: { ...settingsEnv, ...env } };
}

async function verify(args: ParsedArgs, context: ToolContext) {
  const root = resolve(stringFlag(args, 'dir') ?? '.');
  const dir = findFunctionDir(root);
  if (!dir) {
    throw new ToolError(EXIT.precheck, `No host.json was found in ${root}, its azure.yaml services, or one child folder.`, {
      findings: [{ severity: 'error', code: 'NotAFunctionsProject', message: 'This folder is not an Azure Functions project.', fix: 'Pass --dir <function app folder>, or create one with `templates list` and `templates get`.' }],
      next: ['Read playbooks/create.md.'],
    });
  }
  const project = detectProject(dir);
  const language = project.language;
  if (!language || language === 'java' || language === 'custom') {
    throw new ToolError(EXIT.unsupported, `local verify does not run ${language ?? 'this'} projects yet.`, {
      findings: [{ severity: 'info', code: 'LanguageNotSupported', message: language === 'java' ? 'Java needs a Maven or Gradle build first.' : 'The language could not be detected or is a custom handler.', fix: language === 'java' ? 'Run `mvn clean package` then `mvn azure-functions:run`.' : 'Build the handler, then run `func start` yourself.' }],
    });
  }
  const deps = context.local;
  const workDir = localWorkDir(dir);
  const run: Run = { deps, context, dir, workDir, findings: [] };
  const timeout = intFlag(args, 'timeout', 120, 900);
  const settings = ensureSettings(dir, language);
  const triggers = scanTriggers(dir);
  const data = {
    functionDir: dir,
    workDir,
    language,
    settings: { created: settings.created },
    triggers,
    storage: { connection: 'missing', need: 'optional', azurite: 'not-needed' as AzuriteState },
    install: { skipped: true, steps: [] as string[] },
    host: null as { port: number; state: string } | null,
    functions: [] as { name: string; trigger: string }[],
    invocation: null as Awaited<ReturnType<typeof invoke>>,
    hostOutput: undefined as string | undefined,
    cleanup: { host: 'not-started', azurite: 'not-started' },
  };
  if (settings.created) run.findings.push({ severity: 'info', code: 'LocalSettingsCreated', message: 'Created local.settings.json with development storage.', fix: 'Add app settings your code reads to Values. Do not commit this file.' });
  try {
    await requireCommand(run, 'func', ['--version'], 'CoreToolsMissing', 'Install Azure Functions Core Tools 4.x (`env check` shows the command).');
    if (language === 'go') await requireCommand(run, 'go', ['version'], 'GoMissing', 'Install Go 1.24 or later from https://go.dev/dl/.');
    if (language === 'dotnet') await requireCommand(run, 'dotnet', ['--version'], 'DotnetMissing', 'Install the .NET SDK your project targets.');
    data.storage = await prepareStorage(run, args, settings.values, triggers);
    data.install.skipped = false;
    const installed = await install(run, language, boolFlag(args, 'no-install'), data.install.steps);
    data.install.skipped = installed.skipped;
    const requestedPort = stringFlag(args, 'port');
    const port = requestedPort ? intFlag(args, 'port', 7071, 65535) : (await deps.portInUse(7071)) ? await deps.freePort() : 7071;
    const host = await hostDir(run, language, data.install.steps, installed.env, settings.values);
    run.host = deps.start('func', ['start', '--port', String(port)], host) ?? undefined;
    if (!run.host) throw new ToolError(EXIT.precheck, 'func is not on PATH.', { findings: [{ severity: 'error', code: 'CoreToolsMissing', message: 'func was not found.', fix: 'Install Azure Functions Core Tools 4.x.' }] });
    const state = await waitForHost(run, port, timeout);
    data.host = { port, state };
    const index = await readIndex(run, port);
    data.functions = index.map(fn => ({ name: fn.name ?? '', trigger: triggerOf(fn) }));
    if (!index.length) {
      run.findings.push({ severity: 'error', code: 'NoFunctionsIndexed', message: 'The host is running but indexed no functions.', fix: 'Read data.hostOutput. Common causes: an import error, a missing decorator registration, or a build that did not run.' });
    } else {
      data.invocation = await invoke(run, port, index, stringFlag(args, 'invoke'));
    }
    if (run.findings.some(finding => finding.severity === 'error')) data.hostOutput = tail(run.host.output());
  } catch (error) {
    if (error instanceof ToolError) {
      const extra = (error.options.data ?? {}) as Record<string, unknown>;
      await cleanup(run, args, data.cleanup);
      throw new ToolError(error.exitCode, error.message, { ...error.options, data: { ...data, ...extra }, findings: [...run.findings, ...(error.options.findings ?? [])] });
    }
    await cleanup(run, args, data.cleanup);
    throw error;
  }
  await cleanup(run, args, data.cleanup);
  const failed = run.findings.some(finding => finding.severity === 'error');
  if (failed) throw new ToolError(EXIT.failed, 'The host started, but the local check failed.', { data, findings: run.findings });
  return {
    summary: `Host ran on port ${data.host?.port} with ${data.functions.length} function(s)${data.invocation ? `; ${data.invocation.method} ${data.invocation.function} returned ${data.invocation.status}` : ''}. The host is stopped.`,
    data,
    findings: run.findings,
    next: ['Run `func start` yourself to keep the host running while you test.', 'Deploy when ready: read playbooks/deploy.md.'],
  };
}

async function cleanup(run: Run, args: ParsedArgs, state: { host: string; azurite: string }): Promise<void> {
  if (run.host) {
    await run.host.stop();
    state.host = 'stopped';
  }
  if (run.azurite) {
    if (boolFlag(args, 'keep-azurite')) {
      run.azurite.release();
      state.azurite = 'kept';
    } else {
      await run.azurite.stop();
      state.azurite = 'stopped';
    }
  }
}

export const localCommands: CommandSpec[] = [
  {
    name: 'local verify',
    usage: 'local verify [--dir <path>] [--port <n>] [--timeout <s>] [--invoke <function>] [--start-azurite] [--keep-azurite] [--no-install]',
    description: 'Run the project locally once: install dependencies, start func on a free port, list indexed functions, call one HTTP function, then stop the host.',
    details: [
      'Finds host.json in --dir, an azure.yaml service, or one child folder. Creates local.settings.json when it is missing.',
      'Python uses .venv (uv when available); Node runs npm install and npm run build. Reinstalls only when requirements change.',
      'Storage-backed triggers need Azurite: --start-azurite starts it (azurite or docker) and stops it afterward unless --keep-azurite.',
      'The install marker and local Azurite files are kept outside the project in data.workDir.',
      'Java and custom handlers exit 3. Output: functions, invocation {status, body}, and hostOutput on failure (secrets redacted).',
    ],
    handler: verify,
  },
];
