import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { boolFlag, intFlag, listFlag, stringFlag, type ParsedArgs } from '../args.js';
import { EXIT, ToolError, type Finding } from '../output.js';
import { scrubText } from '../redact.js';
import { WEB_API_VERSION, validateScope } from '../target.js';
import type { RunResult } from '../local/exec.js';
import { tryRead, type Risk } from './common.js';
import { ensureStateDir } from './local.js';
import type { CommandSpec, ToolContext } from './types.js';

const PREVIEW_TIMEOUT_MS = 600_000;
const ENV_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const VALUE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_NAME = /SECRET|PASSWORD|TOKEN|KEY|CONNECTION/i;
/** Values azd sets itself; pass --env, --location, or --subscription instead of --set. */
const AZD_MANAGED = new Set(['AZURE_ENV_NAME', 'AZURE_LOCATION', 'AZURE_SUBSCRIPTION_ID', 'AZURE_PRINCIPAL_ID', 'AZURE_PRINCIPAL_TYPE']);
/** Inputs of the official quickstart templates with a safe default. The plan shows each one. */
const KNOWN_DEFAULTS: Record<string, string> = { VNET_ENABLED: 'false' };
const CHANGE = /^\s*(Create|Modify|Delete|Deploy|NoChange|Ignore|Skip|Unsupported)\s*:\s*(.+?)\s*:\s*(\S.*?)\s*$/;
const TAIL_LINES = 30;
const SUBSCRIPTIONS_API_VERSION = '2022-12-01';

interface Change {
  action: string;
  type: string;
  name: string;
}

interface PlannedValue {
  name: string;
  value: string;
  source: 'option' | 'environment' | 'template default' | 'known default';
}

interface InputNeeded {
  name: string;
  option: string;
  reason: string;
  suggested?: string;
  allowed?: string[];
}

interface SavedPlan {
  planId: string;
  environment: string;
  subscriptionId: string;
  location: string;
  fingerprint: string;
  resourceGroups: string[];
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function stateDir(dir: string): string {
  const state = join(ensureStateDir(dir), 'provision');
  mkdirSync(state, { recursive: true });
  return state;
}

function tail(result: RunResult): string {
  return scrubText(`${result.stdout}\n${result.stderr}`.split(/\r?\n/).filter(line => line.trim()).slice(-TAIL_LINES).join('\n'));
}

function projectDir(args: ParsedArgs): string {
  const dir = resolve(stringFlag(args, 'dir') ?? '.');
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new ToolError(EXIT.usage, `--dir is not a folder: ${dir}`);
  if (!existsSync(join(dir, 'azure.yaml'))) {
    throw new ToolError(EXIT.precheck, 'The folder has no azure.yaml.', {
      findings: [{
        severity: 'error', code: 'NoAzdProject', message: 'infra provision runs azd with the project azure.yaml and infra/ Bicep files.',
        fix: 'For an existing project, run `templates get <id> --dir <project> --stage`, copy azure.yaml and infra/ from .azure-functions/templates/<id>/ into the project, set each service `project:` path, then plan again.',
      }],
    });
  }
  const yaml = readFileSync(join(dir, 'azure.yaml'), 'utf-8');
  if (/^\s*provider:\s*["']?terraform/m.test(yaml) || existsSync(join(dir, 'infra', 'main.tf'))) {
    throw new ToolError(EXIT.unsupported, 'Terraform infrastructure is not supported by infra provision.', {
      next: ['Follow `docs search terraform function app` and run Terraform yourself with the user\'s approval.'],
    });
  }
  if (!existsSync(join(dir, 'infra', 'main.bicep'))) {
    throw new ToolError(EXIT.precheck, 'The project has no infra/main.bicep.', {
      findings: [{ severity: 'error', code: 'NoBicep', message: 'azd provisions the Bicep files under infra/.', fix: 'Stage a template with `templates get <id> --stage` and copy its infra/ folder.' }],
    });
  }
  return dir;
}

/** Hashes azure.yaml and every file under infra/, so any edit after the plan is detected. */
function filesFingerprint(dir: string): string {
  const files: string[] = [join(dir, 'azure.yaml')];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(join(dir, 'infra'));
  const hash = createHash('sha256');
  for (const file of files) hash.update(`${relative(dir, file).replace(/\\/g, '/')}\0`).update(readFileSync(file)).update('\0');
  return hash.digest('hex');
}

function fingerprintOf(files: string, environment: string, values: Record<string, string>): string {
  const sorted = Object.keys(values).sort().map(name => [name, values[name]]);
  return sha256(JSON.stringify({ files, environment, values: sorted }));
}

function planIdOf(fingerprint: string): string {
  return sha256(`provision\n${fingerprint}`).slice(0, 16);
}

/** `${NAME}` and `${NAME=default}` references in main.parameters.json, with the parameter they feed. */
function parameterInputs(dir: string): Array<{ name: string; parameter: string; fallback?: string }> {
  const path = join(dir, 'infra', 'main.parameters.json');
  if (!existsSync(path)) return [];
  let parsed: { parameters?: Record<string, { value?: unknown }> };
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8')) as typeof parsed;
  } catch {
    throw new ToolError(EXIT.precheck, 'infra/main.parameters.json is not valid JSON.');
  }
  const inputs: Array<{ name: string; parameter: string; fallback?: string }> = [];
  for (const [parameter, entry] of Object.entries(parsed.parameters ?? {})) {
    for (const match of JSON.stringify(entry?.value ?? '').matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?:=([^}]*))?\}/g)) {
      inputs.push({ name: match[1], parameter, fallback: match[2] });
    }
  }
  return inputs;
}

interface BicepParam {
  type: string;
  hasDefault: boolean;
  allowed?: string[];
}

function bicepParams(dir: string): Map<string, BicepParam> {
  const text = readFileSync(join(dir, 'infra', 'main.bicep'), 'utf-8');
  const params = new Map<string, BicepParam>();
  let decorators = '';
  for (const line of text.split(/\r?\n/)) {
    const match = /^param\s+(\w+)\s+(\w+)(\s*=)?/.exec(line);
    if (match) {
      const allowed = /@allowed\(\[([\s\S]*?)\]\)/.exec(decorators);
      params.set(match[1], { type: match[2], hasDefault: Boolean(match[3]), allowed: allowed ? [...allowed[1].matchAll(/'([^']+)'/g)].map(item => item[1]) : undefined });
      decorators = '';
    } else if (/^\s*(@|[\]})'\w,]|$)/.test(line)) {
      decorators += `${line}\n`;
    } else {
      decorators = '';
    }
  }
  return params;
}

function parseSets(args: ParsedArgs): Map<string, string> {
  const sets = new Map<string, string>();
  for (const pair of listFlag(args, 'set')) {
    const eq = pair.indexOf('=');
    const name = eq > 0 ? pair.slice(0, eq) : '';
    if (!VALUE_NAME.test(name)) throw new ToolError(EXIT.usage, `--set needs NAME=VALUE; got "${pair}".`);
    if (AZD_MANAGED.has(name)) throw new ToolError(EXIT.usage, `${name} is managed by azd; use --env, --location, or --subscription.`);
    sets.set(name, pair.slice(eq + 1));
  }
  return sets;
}

function displayValue(name: string, value: string): string {
  return SECRET_NAME.test(name) && value ? '<redacted>' : value;
}

async function azd(context: ToolContext, dir: string, args: string[], timeoutMs = 60_000): Promise<RunResult> {
  const result = await context.local.run('azd', args, { cwd: dir, timeoutMs, env: { ...context.local.env, AZD_SKIP_UPDATE_CHECK: 'true' } });
  if (result.notFound) {
    throw new ToolError(EXIT.precheck, 'The Azure Developer CLI (azd) is not installed.', {
      findings: [{ severity: 'error', code: 'AzdMissing', message: 'infra provision runs azd provision.', fix: 'Run `env check` for the install command.' }],
    });
  }
  return result;
}

async function environmentValues(context: ToolContext, dir: string, environment: string): Promise<Record<string, string> | undefined> {
  if (!existsSync(join(dir, '.azure', environment, '.env'))) return undefined;
  const result = await azd(context, dir, ['env', 'get-values', '-e', environment, '--output', 'json']);
  if (result.code !== 0) throw new ToolError(EXIT.failed, `azd could not read environment ${environment}.`, { data: { output: tail(result) } });
  try {
    return JSON.parse(result.stdout) as Record<string, string>;
  } catch {
    throw new ToolError(EXIT.failed, `azd returned unreadable values for environment ${environment}.`);
  }
}

function defaultEnvironment(dir: string): string | undefined {
  try {
    return (JSON.parse(readFileSync(join(dir, '.azure', 'config.json'), 'utf-8')) as { defaultEnvironment?: string }).defaultEnvironment;
  } catch {
    return undefined;
  }
}

async function azdDefault(context: ToolContext, dir: string, key: string): Promise<string | undefined> {
  const result = await azd(context, dir, ['config', 'get', key]);
  const value = result.code === 0 ? result.stdout.trim().replace(/^"|"$/g, '') : '';
  return value && !value.startsWith('{') ? value : undefined;
}

async function subscriptionChoices(context: ToolContext): Promise<Array<{ id: string; name: string }>> {
  const list = await tryRead(() => context.client.arm<{ value: Array<{ subscriptionId: string; displayName: string; state: string }> }>('GET', '/subscriptions', SUBSCRIPTIONS_API_VERSION));
  return (list?.value ?? []).filter(item => item.state === 'Enabled').map(item => ({ id: item.subscriptionId, name: item.displayName }));
}

function parseChanges(output: string): Change[] {
  return output.split(/\r?\n/).map(line => CHANGE.exec(line)).filter((match): match is RegExpExecArray => Boolean(match))
    .map(match => ({ action: match[1], type: match[2], name: match[3] }));
}

function savePlan(dir: string, plan: SavedPlan): void {
  writeFileSync(join(stateDir(dir), 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
}

function loadPlan(dir: string, planId: string): SavedPlan {
  const path = join(stateDir(dir), 'plan.json');
  if (!existsSync(path)) throw new ToolError(EXIT.precheck, 'No saved provisioning plan was found (it is removed after use).', { next: ['Run `infra provision` without --plan to plan again.'] });
  const plan = JSON.parse(readFileSync(path, 'utf-8')) as SavedPlan;
  if (plan.planId !== planId) {
    throw new ToolError(EXIT.precheck, 'The plan id does not match the saved plan.', {
      findings: [{ severity: 'error', code: 'PlanMismatch', message: `Saved plan is ${plan.planId}; --plan was ${planId}.`, fix: 'Plan again and get approval for the new plan.' }],
    });
  }
  return plan;
}

async function planProvision(args: ParsedArgs, context: ToolContext): Promise<never> {
  const dir = projectDir(args);
  const sets = parseSets(args);
  const requestedEnv = stringFlag(args, 'env');
  if (requestedEnv !== undefined && !ENV_NAME.test(requestedEnv)) throw new ToolError(EXIT.usage, '--env may contain only letters, digits, and hyphens (64 characters at most).');
  validateScope({ subscription: stringFlag(args, 'subscription') });

  const login = await azd(context, dir, ['auth', 'login', '--check-status']);
  if (login.code !== 0) {
    throw new ToolError(EXIT.precheck, 'azd is not signed in.', {
      findings: [{ severity: 'error', code: 'AzdSignedOut', message: tail(login), fix: 'Ask the user to run `azd auth login`, then plan again.' }],
    });
  }

  const findings: Finding[] = [];
  const needed: InputNeeded[] = [];
  const environment = requestedEnv ?? defaultEnvironment(dir);
  const existing = environment ? await environmentValues(context, dir, environment) : undefined;
  if (!environment) {
    needed.push({ name: 'environment', option: '--env', reason: 'No azd environment exists yet.', suggested: `${basename(dir).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '').slice(0, 50) || 'func'}-dev` });
  }

  const pick = (name: string, option: string, requested: string | undefined, current: string | undefined): string | undefined => {
    if (requested && current && requested.toLowerCase() !== current.toLowerCase()) {
      throw new ToolError(EXIT.precheck, `Environment ${environment} already targets ${name} ${current}.`, {
        findings: [{ severity: 'error', code: 'EnvironmentTargetMismatch', message: `${option} ${requested} differs from the environment value ${current}.`, fix: `Drop ${option}, or plan a new environment with --env <name>.` }],
      });
    }
    return requested ?? current;
  };
  let subscriptionId = pick('subscription', '--subscription', stringFlag(args, 'subscription'), existing?.AZURE_SUBSCRIPTION_ID) ?? await azdDefault(context, dir, 'defaults.subscription');
  if (!subscriptionId) {
    const choices = await subscriptionChoices(context);
    if (choices.length === 1) subscriptionId = choices[0].id;
    else needed.push({ name: 'subscription', option: '--subscription', reason: 'No subscription is set in the environment or the azd defaults.', allowed: choices.slice(0, 20).map(item => `${item.id} (${item.name})`) });
  }

  const params = bicepParams(dir);
  const allowedLocations = params.get('location')?.allowed;
  const location = pick('location', '--location', stringFlag(args, 'location'), existing?.AZURE_LOCATION) ?? await azdDefault(context, dir, 'defaults.location');
  if (!location) needed.push({ name: 'location', option: '--location', reason: 'No location is set in the environment or the azd defaults.', allowed: allowedLocations });
  else if (allowedLocations && !allowedLocations.includes(location)) {
    throw new ToolError(EXIT.precheck, `The template does not allow location ${location}.`, {
      findings: [{ severity: 'error', code: 'LocationNotAllowed', message: `Allowed: ${allowedLocations.join(', ')}.`, fix: 'Plan again with an allowed --location.' }],
    });
  }

  const values: PlannedValue[] = [];
  const seen = new Set<string>();
  const inputs = parameterInputs(dir);
  for (const input of inputs) {
    if (AZD_MANAGED.has(input.name) || seen.has(input.name)) continue;
    seen.add(input.name);
    const param = params.get(input.parameter);
    const set = sets.get(input.name);
    const current = existing?.[input.name];
    if (set !== undefined) values.push({ name: input.name, value: set, source: 'option' });
    else if (current !== undefined) values.push({ name: input.name, value: current, source: 'environment' });
    else if (input.fallback !== undefined || param?.hasDefault) continue;
    else if (KNOWN_DEFAULTS[input.name] !== undefined) values.push({ name: input.name, value: KNOWN_DEFAULTS[input.name], source: 'known default' });
    else needed.push({ name: input.name, option: `--set ${input.name}=<value>`, reason: `Template parameter ${input.parameter}${param ? ` (${param.type})` : ''} has no default.`, allowed: param?.allowed ?? (param?.type === 'bool' ? ['true', 'false'] : undefined) });
  }
  for (const [name, value] of sets) if (!seen.has(name)) values.push({ name, value, source: 'option' });
  for (const value of values) {
    if (params.get(inputs.find(input => input.name === value.name)?.parameter ?? '')?.type === 'bool' && !/^(true|false)$/i.test(value.value)) {
      throw new ToolError(EXIT.usage, `${value.name} must be true or false.`);
    }
  }

  if (needed.length || !environment || !subscriptionId || !location) {
    throw new ToolError(EXIT.usage, `Missing ${needed.length} provisioning input(s): ${needed.map(item => item.name).join(', ')}.`, {
      data: { inputsNeeded: needed },
      next: ['Ask the user for each input (show suggested and allowed values), then plan again with the listed options.'],
    });
  }

  // The azd environment is local state; preview needs it, and nothing in Azure changes yet.
  if (!existing) {
    const created = await azd(context, dir, ['env', 'new', environment, '--subscription', subscriptionId, '--location', location, '--no-prompt']);
    if (created.code !== 0) throw new ToolError(EXIT.failed, `azd could not create environment ${environment}.`, { data: { output: tail(created) } });
  }
  for (const value of values) {
    if (existing?.[value.name] === value.value) continue;
    const set = await azd(context, dir, ['env', 'set', value.name, value.value, '-e', environment]);
    if (set.code !== 0) throw new ToolError(EXIT.failed, `azd could not set ${value.name}.`, { data: { output: tail(set) } });
  }

  const preview = await azd(context, dir, ['provision', '--preview', '--no-prompt', '-e', environment], PREVIEW_TIMEOUT_MS);
  if (preview.code !== 0) {
    throw new ToolError(EXIT.azure, preview.timedOut ? 'azd provision --preview timed out.' : 'azd provision --preview failed.', {
      data: { output: tail(preview) },
      next: ['Read data.output. Fix the template inputs or permissions, then plan again. Nothing was changed in Azure.'],
    });
  }
  const changes = parseChanges(preview.stdout);
  if (!changes.length) findings.push({ severity: 'warning', code: 'PreviewUnparsed', message: 'No resource changes were found in the azd preview output; show data.previewOutput to the user.' });

  const finalValues = await environmentValues(context, dir, environment) ?? {};
  const fingerprint = fingerprintOf(filesFingerprint(dir), environment, finalValues);
  const planId = planIdOf(fingerprint);
  const resourceGroups = changes.filter(change => /resource group/i.test(change.type)).map(change => change.name);
  savePlan(dir, { planId, environment, subscriptionId, location, fingerprint, resourceGroups });

  const destructive = changes.some(change => change.action === 'Delete' || change.action === 'Modify');
  const risk: Risk = destructive ? 'R2' : 'R1';
  const counts = changes.reduce<Record<string, number>>((all, change) => ({ ...all, [change.action]: (all[change.action] ?? 0) + 1 }), {});
  throw new ToolError(EXIT.approval, `${risk} change needs approval: provision environment ${environment} (${Object.entries(counts).map(([action, count]) => `${count} ${action}`).join(', ') || 'see preview'}).`, {
    data: {
      planId, risk, environment, environmentExisted: Boolean(existing), subscriptionId, location,
      impact: destructive ? 'Changes or deletes existing Azure resources.' : 'Creates Azure resources that are billed until deleted.',
      values: values.map(value => ({ ...value, value: displayValue(value.name, value.value) })),
      changes,
      ...(changes.length ? {} : { previewOutput: scrubText(preview.stdout).slice(-4000) }),
      rollback: destructive ? 'Modified resources keep no backup; redeploy the previous template to restore settings. Deleted resources cannot be restored.' : `Delete the created resource group${resourceGroups.length > 1 ? 's' : ''} (${resourceGroups.join(', ') || 'see changes'}) to remove everything.`,
    },
    findings,
    next: [`Show the changes and values to the user. After they approve, run \`infra provision --dir ${dir} --plan ${planId} --approve\`.`],
  });
}

interface SiteRow {
  id: string;
  name: string;
  kind?: string;
  properties?: { defaultHostName?: string; state?: string };
}

async function applyProvision(args: ParsedArgs, context: ToolContext, planId: string): Promise<{ summary: string; data: unknown; findings: Finding[]; next: string[] }> {
  const dir = projectDir(args);
  const plan = loadPlan(dir, planId);
  const requestedEnv = stringFlag(args, 'env');
  if (requestedEnv && requestedEnv !== plan.environment) throw new ToolError(EXIT.precheck, `The plan is for environment ${plan.environment}, not ${requestedEnv}.`);
  const values = await environmentValues(context, dir, plan.environment);
  if (!values || fingerprintOf(filesFingerprint(dir), plan.environment, values) !== plan.fingerprint) {
    throw new ToolError(EXIT.precheck, 'The infra files or environment values changed after the plan.', {
      findings: [{ severity: 'error', code: 'PlanMismatch', message: 'azure.yaml, infra/, or the azd environment differ from what was approved.', fix: 'Plan again and get approval for the new plan.' }],
    });
  }
  unlinkSync(join(stateDir(dir), 'plan.json'));

  const waitSeconds = intFlag(args, 'wait', 1800, 3600);
  const started = Date.now();
  const result = await azd(context, dir, ['provision', '--no-prompt', '-e', plan.environment], waitSeconds * 1000);
  const seconds = Math.round((Date.now() - started) / 1000);
  if (result.code !== 0) {
    throw new ToolError(result.timedOut ? EXIT.failed : EXIT.azure, result.timedOut ? `azd provision did not finish in ${waitSeconds}s.` : 'azd provision failed.', {
      data: { environment: plan.environment, seconds, output: tail(result) },
      findings: [{ severity: 'error', code: result.timedOut ? 'ProvisionStillRunning' : 'ProvisionFailed', message: 'Some resources may already exist.', fix: 'Read data.output, fix the cause, then plan again. ARM deployments are idempotent, so a new approved plan converges the resources.' }],
      next: ['Plan again with `infra provision --dir <dir>` and show the new preview before any retry.'],
    });
  }

  const after = await environmentValues(context, dir, plan.environment) ?? {};
  const groups = [...new Set([after.AZURE_RESOURCE_GROUP, ...plan.resourceGroups].filter((name): name is string => Boolean(name)))];
  const apps: SiteRow[] = [];
  for (const group of groups) {
    const list = await tryRead(() => context.client.arm<{ value: SiteRow[] }>('GET', `/subscriptions/${plan.subscriptionId}/resourceGroups/${group}/providers/Microsoft.Web/sites`, WEB_API_VERSION));
    apps.push(...(list?.value ?? []).filter(site => site.kind?.includes('functionapp')));
  }
  const findings: Finding[] = [];
  if (!apps.length) findings.push({ severity: 'warning', code: 'NoFunctionAppFound', message: `No Function App was found in ${groups.join(', ') || 'the provisioned resource groups'}.`, fix: 'Run `app find` to locate it.' });
  return {
    summary: `Provisioned environment ${plan.environment} in ${seconds}s; ${apps.length} Function App(s) found.`,
    data: {
      environment: plan.environment,
      seconds,
      resourceGroups: groups,
      apps: apps.map(app => ({ name: app.name, id: app.id, defaultHostName: app.properties?.defaultHostName, state: app.properties?.state })),
      outputs: Object.fromEntries(Object.entries(after).filter(([name]) => !AZD_MANAGED.has(name)).map(([name, value]) => [name, displayValue(name, value)])),
    },
    findings,
    next: apps.length ? apps.map(app => `Deploy code: \`deploy code --app ${app.id} --dir ${dir}\` (plan first, then approval).`) : [],
  };
}

export const infraCommands: CommandSpec[] = [
  {
    name: 'infra provision',
    usage: 'infra provision [--dir <path>] [--env <name>] [--location <region>] [--subscription <id>] [--set NAME=VALUE]... [--plan <planId> --approve] [--wait 1800]',
    description: 'Provision the azure.yaml + infra/ Bicep project with azd: preview the changes (exit 5), then provision after approval and list the new Function Apps',
    details: [
      'Plan: resolves the azd environment, subscription, location, and every template input without a default (missing ones exit 2 with data.inputsNeeded), writes them to the local azd environment, runs `azd provision --preview`, and stops with data.changes.',
      'Apply: refuses the plan when azure.yaml, infra/, or the environment values changed (exit 6 PlanMismatch), runs `azd provision` once, and lists the Function Apps in the provisioned resource groups.',
      'Code is deployed separately with `deploy code`. Terraform projects exit 3.',
    ],
    handler: async (args, context) => {
      const planId = stringFlag(args, 'plan');
      const approve = boolFlag(args, 'approve');
      if (approve !== Boolean(planId)) throw new ToolError(EXIT.usage, 'Use --plan <planId> together with --approve.');
      if (!planId) return planProvision(args, context);
      return applyProvision(args, context, planId);
    },
  },
];
