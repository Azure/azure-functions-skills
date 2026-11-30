import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { boolFlag, intFlag, stringFlag, type ParsedArgs } from '../args.js';
import { AzureError, SCM_RESOURCE, type AzureClient } from '../azure.js';
import { detectPlan, scmHost, type HostingPlan, type Plan, type Site } from '../inspect.js';
import { EXIT, ToolError, type Finding } from '../output.js';
import { detectProject, type Language } from '../project.js';
import { scrubText } from '../redact.js';
import { WEB_API_VERSION, type AppTarget } from '../target.js';
import { filterZip, readZip, type ZipEntry } from '../zip.js';
import { appTarget, isOutcomeUnknown, outcomeUnknown, tryRead, waitFor, type Risk } from './common.js';
import { WORKER_RUNTIME, ensureStateDir, findFunctionDir } from './local.js';
import type { CommandSpec, ToolContext } from './types.js';

const DEPLOYER = 'azure_functions_skills';
const PACK_TIMEOUT_MS = 900_000;
const TRACK_INTERVAL_MS = 5_000;
const VERIFY_WAIT_MS = 180_000;
const VERIFY_INTERVAL_MS = 10_000;
const LOG_LINES = 20;
const STATUS: Record<number, string> = { 0: 'Pending', 1: 'Building', 2: 'Deploying', 3: 'Failed', 4: 'Success' };
const NEVER_TOP = new Set(['.azure-functions', '.git', '.venv', '.vscode']);

interface Deployment {
  id: string;
  status: number;
  complete?: boolean;
  message?: string;
}

interface SavedPlan {
  planId: string;
  appId: string;
  endpoint: string;
  contentType: string;
  packageSha256: string;
}

interface PackageInfo {
  path: string;
  bytes: number;
  files: number;
  sha256: string;
  excluded: string[];
}

/** Local-only files that `func pack` keeps unless .funcignore lists them. */
function isLocalOnly(name: string): boolean {
  const parts = name.split('/');
  const base = parts[parts.length - 1];
  return NEVER_TOP.has(parts[0]) || parts.includes('__pycache__') || base === 'local.settings.json' || base === '.env' || base.startsWith('.env.');
}

/** Template and tooling files with no runtime use; dropped only when the project has no .funcignore. */
const TOOLING_TOP = new Set(['infra', '.devcontainer', '.github', 'azure.yaml']);

function excludeFilter(dir: string): (name: string) => boolean {
  const useDefaults = !existsSync(join(dir, '.funcignore'));
  return name => isLocalOnly(name) || (useDefaults && TOOLING_TOP.has(name.split('/')[0]));
}

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function planIdOf(appId: string, endpoint: string, packageSha: string): string {
  return sha256(`${appId.toLowerCase()}\n${endpoint}\n${packageSha}`).slice(0, 16);
}

function projectDir(args: ParsedArgs): { dir: string; language: Language; workerRuntime?: string } {
  const root = resolve(stringFlag(args, 'dir') ?? '.');
  const dir = findFunctionDir(root);
  if (!dir) {
    throw new ToolError(EXIT.precheck, `No host.json was found in ${root}, its azure.yaml services, or one child folder.`, {
      findings: [{ severity: 'error', code: 'NotAFunctionsProject', message: 'This folder is not an Azure Functions project.', fix: 'Pass --dir <function app folder>.' }],
    });
  }
  const project = detectProject(dir);
  if (!project.language || project.language === 'java' || project.language === 'custom') {
    throw new ToolError(EXIT.unsupported, `deploy code does not package ${project.language ?? 'this'} projects yet.`, {
      findings: [{ severity: 'info', code: 'LanguageNotSupported', message: project.language === 'java' ? 'Java packages come from Maven or Gradle.' : 'The language could not be detected or is a custom handler.', fix: project.language === 'java' ? 'Run `mvn clean package azure-functions:deploy`, or zip the staging folder and follow `docs get authoring/deploy-code-r1-to-a-slot-r2-to-production`.' : 'Zip the folder with host.json at the root and follow `docs get authoring/deploy-code-r1-to-a-slot-r2-to-production`.' }],
    });
  }
  return { dir, language: project.language, workerRuntime: project.workerRuntime };
}

function stateDir(dir: string): string {
  const state = join(ensureStateDir(dir), 'deploy');
  mkdirSync(state, { recursive: true });
  return state;
}

async function pack(context: ToolContext, dir: string, language: Language, workerRuntime: string | undefined): Promise<{ zip: Buffer; output: string }> {
  const out = mkdtempSync(join(tmpdir(), 'func-pack-'));
  try {
    const env: Record<string, string | undefined> = { ...context.local.env };
    if (!workerRuntime) env.FUNCTIONS_WORKER_RUNTIME = WORKER_RUNTIME[language];
    if (language === 'go') env.FUNCTIONS_CLI_NATIVE_LANGUAGE = 'go';
    const args = ['pack', ...(language === 'python' ? ['--no-build'] : []), '--output', out];
    const result = await context.local.run('func', args, { cwd: dir, env, timeoutMs: PACK_TIMEOUT_MS });
    const output = scrubText(`${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/).slice(-LOG_LINES).join('\n'));
    if (result.notFound) {
      throw new ToolError(EXIT.precheck, 'func is not on PATH.', { findings: [{ severity: 'error', code: 'CoreToolsMissing', message: 'Packaging uses `func pack` from Core Tools 4.x.', fix: 'Install Azure Functions Core Tools 4.x (`env check` shows the command).' }] });
    }
    const zipName = readdirSync(out).find(name => name.toLowerCase().endsWith('.zip'));
    if (result.code !== 0 || !zipName) {
      throw new ToolError(EXIT.failed, result.timedOut ? '`func pack` timed out.' : '`func pack` failed.', { data: { packOutput: output }, findings: [{ severity: 'error', code: 'PackFailed', message: 'The project could not be built or packaged.', fix: 'Read data.packOutput, fix the build, and run `local verify` before deploying.' }] });
    }
    return { zip: readFileSync(join(out, zipName)), output };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

async function readSite(client: AzureClient, app: AppTarget): Promise<{ site: Site; hostingPlan: HostingPlan; host: string }> {
  const site = await client.arm<Site>('GET', app.id, WEB_API_VERSION);
  const plan = site.properties.serverFarmId && !site.properties.functionAppConfig ? await tryRead(() => client.arm<Plan>('GET', site.properties.serverFarmId as string, WEB_API_VERSION)) : undefined;
  const hostingPlan = detectPlan(site, plan);
  const linux = (site.kind ?? '').includes('linux');
  if (hostingPlan === 'ContainerApps' || (hostingPlan === 'Consumption' && linux)) {
    throw new ToolError(EXIT.unsupported, `deploy code does not support ${hostingPlan === 'ContainerApps' ? 'Container Apps hosting' : 'Linux Consumption'}.`, {
      findings: [{ severity: 'info', code: 'PlanNotSupported', message: hostingPlan === 'ContainerApps' ? 'Container Apps hosting deploys a container image.' : 'Linux Consumption is retiring and deploys from a package URL.', fix: hostingPlan === 'ContainerApps' ? 'Build and push an image, then update the app image.' : 'Migrate to Flex Consumption (`docs search migrate linux consumption flex`).' }],
    });
  }
  const host = scmHost(site);
  if (!host) throw new ToolError(EXIT.unsupported, 'This app has no SCM endpoint.', { next: ['Follow `docs get authoring/deploy-code-r1-to-a-slot-r2-to-production`.'] });
  return { site, hostingPlan, host };
}

function endpointOf(host: string, hostingPlan: HostingPlan, remoteBuild: boolean): { endpoint: string; contentType: string } {
  return hostingPlan === 'FlexConsumption'
    ? { endpoint: `https://${host}/api/publish?RemoteBuild=${remoteBuild}&Deployer=${DEPLOYER}`, contentType: 'application/zip' }
    : { endpoint: `https://${host}/api/zipdeploy?isAsync=true&Deployer=${DEPLOYER}`, contentType: 'application/octet-stream' };
}

async function latest(client: AzureClient, host: string): Promise<Deployment | undefined> {
  return tryRead(() => client.request<Deployment>('GET', `https://${host}/api/deployments/latest`, SCM_RESOURCE));
}

async function planDeploy(args: ParsedArgs, context: ToolContext, app: AppTarget): Promise<never> {
  const { client } = context;
  const { dir, language, workerRuntime } = projectDir(args);
  const { site, hostingPlan, host } = await readSite(client, app);
  const findings: Finding[] = [];
  const packed = await pack(context, dir, language, workerRuntime);
  let entries: ZipEntry[];
  try {
    entries = readZip(packed.zip);
  } catch (error) {
    throw new ToolError(EXIT.failed, `The package from func pack could not be read: ${String(error)}`);
  }
  const names = entries.map(entry => entry.name);
  if (!names.includes('host.json')) {
    throw new ToolError(EXIT.precheck, 'The package has no host.json at its root.', {
      data: { sample: names.slice(0, 10) },
      findings: [{ severity: 'error', code: 'HostJsonNotAtRoot', message: 'The host cannot start without host.json at the package root.', fix: 'Pass --dir <folder that contains host.json>.' }],
    });
  }
  const isExcluded = excludeFilter(dir);
  const excluded = names.filter(isExcluded);
  const kept = entries.filter(entry => !isExcluded(entry.name));
  const zip = excluded.length ? filterZip(packed.zip, entries, entry => !isExcluded(entry.name)) : packed.zip;
  const has = (prefix: string) => kept.some(entry => entry.name.startsWith(prefix));
  const remoteBuild = (language === 'python' && !has('.python_packages/')) || (language === 'node' && !has('node_modules/'));

  if (hostingPlan !== 'FlexConsumption') {
    const settings = (await client.arm<{ properties: Record<string, string> }>('POST', `${app.id}/config/appsettings/list`, WEB_API_VERSION, { idempotent: true })).properties;
    if (remoteBuild && settings.SCM_DO_BUILD_DURING_DEPLOYMENT?.toLowerCase() !== 'true') {
      throw new ToolError(EXIT.precheck, 'The package needs a remote build, but the app does not build during deployment.', {
        findings: [{ severity: 'error', code: 'RemoteBuildDisabled', message: `${language} dependencies are installed on the server, which needs SCM_DO_BUILD_DURING_DEPLOYMENT=true.`, fix: `Run \`settings set ${app.ref} --set SCM_DO_BUILD_DURING_DEPLOYMENT=true\` (approval needed), then plan again.` }],
      });
    }
    if (!remoteBuild && settings.WEBSITE_RUN_FROM_PACKAGE !== '1') {
      findings.push({ severity: 'info', code: 'RunFromPackageOff', message: 'WEBSITE_RUN_FROM_PACKAGE is not 1, so files are extracted to wwwroot.', fix: `Recommended: \`settings set ${app.ref} --set WEBSITE_RUN_FROM_PACKAGE=1\` (approval needed).` });
    }
  }

  const state = stateDir(dir);
  const packagePath = join(state, 'package.zip');
  writeFileSync(packagePath, zip);
  const packageSha256 = sha256(zip);
  const { endpoint, contentType } = endpointOf(host, hostingPlan, remoteBuild);
  const planId = planIdOf(app.id, endpoint, packageSha256);
  const saved: SavedPlan = { planId, appId: app.id, endpoint, contentType, packageSha256 };
  writeFileSync(join(state, 'plan.json'), `${JSON.stringify(saved, null, 2)}\n`);
  const previous = await latest(client, host);
  const risk: Risk = app.slot ? 'R1' : 'R2';
  const pkg: PackageInfo = { path: packagePath, bytes: zip.length, files: kept.length, sha256: packageSha256, excluded };
  if (excluded.length) findings.push({ severity: 'info', code: 'LocalFilesExcluded', message: `${excluded.length} local-only file(s) were left out of the package (local.settings.json, .env, caches, tool state).`, fix: 'Add them to .funcignore to skip them at pack time.' });
  throw new ToolError(EXIT.approval, `${risk} change needs approval: deploy ${pkg.files} file(s) to ${app.label} (${hostingPlan}).`, {
    data: {
      planId,
      risk,
      impact: `Replaces the running code of ${app.label}.${app.slot ? '' : ' Production traffic is affected.'}`,
      app: app.label,
      hostingPlan,
      runtime: site.properties.functionAppConfig?.runtime,
      language,
      endpoint,
      remoteBuild,
      package: pkg,
      previousDeployment: previous ? { id: previous.id, status: STATUS[previous.status] ?? String(previous.status) } : null,
      rollback: app.slot ? 'Deploy the previous package to the slot again.' : 'Redeploy the previous package, or swap back if you deployed through a slot.',
    },
    findings,
    next: [`Show this plan to the user. After they approve, run \`deploy code ${app.ref} --dir ${dir} --plan ${planId} --approve\`. The package is not rebuilt.`],
  });
}

function loadPlan(dir: string, planId: string, app: AppTarget): { saved: SavedPlan; zip: Buffer; planPath: string } {
  const state = stateDir(dir);
  const planPath = join(state, 'plan.json');
  const packagePath = join(state, 'package.zip');
  const mismatch = (message: string) =>
    new ToolError(EXIT.precheck, message, {
      findings: [{ severity: 'error', code: 'PlanMismatch', message, fix: `Plan again without --approve: \`deploy code ${app.ref} --dir ${dir}\`, and show the new plan to the user.` }],
    });
  if (!existsSync(planPath) || !existsSync(packagePath)) throw mismatch('No saved deployment plan was found (it is removed after use).');
  let saved: SavedPlan;
  try {
    saved = JSON.parse(readFileSync(planPath, 'utf-8')) as SavedPlan;
  } catch {
    throw mismatch('The saved deployment plan is not valid JSON.');
  }
  const zip = readFileSync(packagePath);
  if (saved.planId !== planId) throw mismatch(`--plan ${planId} is not the saved plan.`);
  if (saved.appId.toLowerCase() !== app.id.toLowerCase()) throw mismatch(`The saved plan targets ${saved.appId}, not ${app.id}.`);
  if (sha256(zip) !== saved.packageSha256 || planIdOf(saved.appId, saved.endpoint, saved.packageSha256) !== planId) throw mismatch('The package or plan changed after approval.');
  return { saved, zip, planPath };
}

async function deploymentLog(client: AzureClient, host: string, id: string): Promise<string[]> {
  const log = await tryRead(() => client.request<{ message?: string }[]>('GET', `https://${host}/api/deployments/${id}/log`, SCM_RESOURCE));
  return (log ?? []).slice(-LOG_LINES).map(line => scrubText(line.message ?? ''));
}

async function applyDeploy(args: ParsedArgs, context: ToolContext, app: AppTarget, planId: string) {
  const { client } = context;
  const { dir } = projectDir(args);
  const { saved, zip, planPath } = loadPlan(dir, planId, app);
  const { host } = await readSite(client, app);
  if (!saved.endpoint.startsWith(`https://${host}/`)) throw new ToolError(EXIT.precheck, 'The SCM host of the app changed since the plan was made.', { next: [`Plan again: \`deploy code ${app.ref} --dir ${dir}\`.`] });
  const waitMs = intFlag(args, 'wait', 900, 1800) * 1000;
  const previous = await latest(client, host);
  unlinkSync(planPath);
  const check = `deployments list ${app.ref}`;
  let location: string | undefined;
  try {
    const response = await client.send('POST', saved.endpoint, SCM_RESOURCE, { rawBody: zip, headers: { 'Content-Type': saved.contentType }, idempotent: false });
    location = response.headers.location;
  } catch (error) {
    if (isOutcomeUnknown(error)) throw outcomeUnknown(error as AzureError, 'Code upload', check);
    throw error;
  }
  const trackUrl = location ? new URL(location, `https://${host}`) : undefined;
  const url = trackUrl && trackUrl.host === host ? trackUrl.toString() : `https://${host}/api/deployments/latest`;
  const tracked = await waitFor(
    () => tryRead(() => client.request<Deployment>('GET', url, SCM_RESOURCE)),
    deployment => deployment.id !== previous?.id && (deployment.status === 3 || (deployment.status === 4 && deployment.complete !== false)),
    { sleep: context.sleep, waitMs, intervalMs: TRACK_INTERVAL_MS },
  );
  const deployment = tracked.value && tracked.value.id !== previous?.id ? tracked.value : undefined;
  const summary = deployment ? { id: deployment.id, status: STATUS[deployment.status] ?? String(deployment.status) } : null;
  if (!tracked.done || !deployment) {
    throw new ToolError(EXIT.failed, `The deployment did not finish within ${waitMs / 1000}s.`, {
      data: { deployment: summary },
      findings: [{ severity: 'warning', code: 'DeploymentStillRunning', message: 'The upload was accepted; the build or deployment is still running.', fix: `Check with \`${check}\`. Do not upload again.` }],
      next: [`Run \`${check}\` in a minute.`],
    });
  }
  if (deployment.status === 3) {
    throw new ToolError(EXIT.failed, `Deployment ${deployment.id} failed.`, {
      data: { deployment: summary, log: await deploymentLog(client, host, deployment.id) },
      findings: [{ severity: 'error', code: 'DeploymentFailed', message: 'The server rejected the package or the remote build failed.', fix: 'Read data.log, fix the cause locally (`local verify`), then plan a new deployment.' }],
    });
  }
  const listed = await waitFor(
    () => tryRead(() => client.arm<{ value: { name: string }[] }>('GET', `${app.id}/functions`, WEB_API_VERSION)),
    result => result.value.length > 0,
    { sleep: context.sleep, waitMs: VERIFY_WAIT_MS, intervalMs: VERIFY_INTERVAL_MS },
  );
  const functions = (listed.value?.value ?? []).map(fn => fn.name.split('/').pop() ?? fn.name);
  if (!functions.length) {
    throw new ToolError(EXIT.failed, `Deployment ${deployment.id} succeeded, but the host lists no functions after ${VERIFY_WAIT_MS / 1000}s.`, {
      data: { deployment: summary, functions },
      findings: [{ severity: 'error', code: 'NoFunctionsAfterDeploy', message: 'The code is deployed but no function was indexed.', fix: `Check \`logs query ${app.ref} --preset errors\` and \`host status ${app.ref}\`. If they look healthy, sync triggers once: \`rest POST ${app.id}/syncfunctiontriggers --api-version ${WEB_API_VERSION} --approve\`.` }],
    });
  }
  return {
    summary: `Deployment ${deployment.id} succeeded on ${app.label}; ${functions.length} function(s) listed.`,
    data: { deployment: summary, functions },
    next: [`Smoke test: \`functions invoke ${app.ref} --function <name>\`, or \`logs tail ${app.ref} --invoke <name>\`.`],
  };
}

async function deployCode(args: ParsedArgs, context: ToolContext) {
  const planId = stringFlag(args, 'plan');
  const approved = boolFlag(args, 'approve');
  if (approved && !planId) throw new ToolError(EXIT.usage, '--approve needs --plan <planId> from the plan output.', { next: ['Run `deploy code --app <app> --dir <dir>` first to get a plan.'] });
  if (planId && !approved) throw new ToolError(EXIT.usage, '--plan is only used together with --approve.');
  const app = await appTarget(context.client, args);
  return planId ? applyDeploy(args, context, app, planId) : planDeploy(args, context, app);
}

export const deployCommands: CommandSpec[] = [
  {
    name: 'deploy code',
    usage: 'deploy code --app <name|id> [--slot <s>] [--dir <path>] [--plan <planId> --approve] [--wait 900]',
    description: 'Package the project with `func pack`, show a deployment plan (exit 5), then upload the approved package over SCM, track it, and confirm the functions are listed.',
    details: [
      'Flex Consumption uses /api/publish; Premium, Dedicated, and Windows Consumption use /api/zipdeploy. Linux Consumption, Container Apps, Java, and custom handlers exit 3.',
      'local.settings.json, .env files, __pycache__, .git, .venv, .vscode, and .azure-functions are always left out. Python and Node without bundled dependencies use a remote build.',
      'The plan saves .azure-functions/deploy/package.zip and plan.json. --plan <id> --approve uploads that exact package once; the plan is then removed.',
      'Never uploads twice: on a timeout or server error, check `deployments list` instead.',
    ],
    handler: deployCode,
  },
];
