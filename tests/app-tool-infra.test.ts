import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../src/tools/app/cli.js';
import type { LocalDeps, RunResult } from '../src/tools/app/local/exec.js';
import { EXIT } from '../src/tools/app/output.js';
import { createTempDir, removeDir } from './helpers/fs.js';
import { SUB, deps, envelope, fakeFetch, on, type Call } from './helpers/fake-azure.js';

const TEMP_DIRS: string[] = [];
afterEach(() => {
  while (TEMP_DIRS.length) removeDir(TEMP_DIRS.pop() as string);
});

const BICEP = `@minLength(1)
@allowed([
  'japaneast'
  'eastus'
])
param location string
param environmentName string
param vnetEnabled bool
param apiServiceName string = ''
`;
const PARAMETERS = JSON.stringify({
  parameters: {
    environmentName: { value: '${AZURE_ENV_NAME}' },
    location: { value: '${AZURE_LOCATION}' },
    vnetEnabled: { value: '${VNET_ENABLED}' },
    apiServiceName: { value: '${API_NAME}' },
    skuName: { value: '${SKU=FC1}' },
  },
});
const PREVIEW = `Resources:

  Create : Resource group           : rg-demo
  Create : Function App             : func-api-abc
  Create : Storage account          : stabc
`;

function project(): string {
  const dir = createTempDir('app-tool-infra-');
  TEMP_DIRS.push(dir);
  mkdirSync(join(dir, 'infra'));
  writeFileSync(join(dir, 'azure.yaml'), 'name: demo\nservices:\n  api:\n    project: .\n    host: function\n    language: python\n');
  writeFileSync(join(dir, 'infra', 'main.bicep'), BICEP);
  writeFileSync(join(dir, 'infra', 'main.parameters.json'), PARAMETERS);
  return dir;
}

interface FakeAzd {
  signedIn?: boolean;
  missing?: boolean;
  previewCode?: number;
  previewOutput?: string;
  provisionCode?: number;
  calls: string[][];
}

const result = (code: number, stdout = '', stderr = ''): RunResult => ({ code, stdout, stderr, notFound: false, timedOut: false });

/** Keeps azd environment values on disk the way azd does, so the tool sees real .azure/<env>/.env files. */
function fakeAzd(dir: string, azd: FakeAzd): LocalDeps {
  const pending = new Map<string, Record<string, string>>();
  const values = {
    get: (env: string): Record<string, string> | undefined => {
      const path = join(dir, '.azure', env, '.env');
      if (!existsSync(path)) return undefined;
      return Object.fromEntries(readFileSync(path, 'utf-8').split('\n').filter(Boolean).map(line => {
        const match = /^([^=]+)="(.*)"$/.exec(line) as RegExpExecArray;
        return [match[1], match[2]];
      }));
    },
    set: (env: string, next: Record<string, string>) => { pending.set(env, next); },
  };
  const write = (env: string) => {
    mkdirSync(join(dir, '.azure', env), { recursive: true });
    writeFileSync(join(dir, '.azure', env, '.env'), Object.entries(pending.get(env) ?? {}).map(([k, v]) => `${k}="${v}"`).join('\n'));
  };
  return {
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    run: async (command, args) => {
      if (command !== 'azd') return result(1);
      if (azd.missing) return { code: null, stdout: '', stderr: '', notFound: true, timedOut: false };
      azd.calls.push([...args]);
      const env = args[args.indexOf('-e') + 1];
      switch (`${args[0]} ${args[1]}`) {
        case 'auth login': return azd.signedIn === false ? result(1, '', 'ERROR: not logged in') : result(0, 'Logged in');
        case 'config get': return result(1, '', 'key not found');
        case 'env new': {
          values.set(args[2], { AZURE_ENV_NAME: args[2], AZURE_SUBSCRIPTION_ID: args[args.indexOf('--subscription') + 1], AZURE_LOCATION: args[args.indexOf('--location') + 1] });
          write(args[2]);
          writeFileSync(join(dir, '.azure', 'config.json'), JSON.stringify({ version: 1, defaultEnvironment: args[2] }));
          return result(0);
        }
        case 'env set': values.set(env, { ...values.get(env), [args[2]]: args[3] }); write(env); return result(0);
        case 'env get-values': return result(0, JSON.stringify(values.get(env) ?? {}));
        default: break;
      }
      if (args[0] === 'provision' && args[1] === '--preview') return result(azd.previewCode ?? 0, azd.previewOutput ?? PREVIEW, azd.previewCode ? 'ERROR: InvalidTemplate key=abc' : '');
      if (args[0] === 'provision') {
        if (azd.provisionCode) return result(azd.provisionCode, '', 'ERROR: deployment failed: QuotaExceeded');
        values.set(env, { ...values.get(env), AZURE_FUNCTION_NAME: 'func-api-abc', AZURE_TENANT_ID: 't' });
        write(env);
        return result(0, 'SUCCESS');
      }
      return result(1);
    },
    start: () => null,
    http: async () => null,
    portInUse: async () => false,
    freePort: async () => 7072,
  };
}

const SITES = {
  value: [
    { id: `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Web/sites/func-api-abc`, name: 'func-api-abc', kind: 'functionapp,linux', properties: { defaultHostName: 'func-api-abc.azurewebsites.net', state: 'Running' } },
    { id: `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/Microsoft.Web/sites/web-x`, name: 'web-x', kind: 'app' },
  ],
};

const PLAN_ARGS = ['infra', 'provision', '--env', 'demo-dev', '--location', 'japaneast', '--subscription', SUB];

async function plan(dir: string, azd: FakeAzd, extra: string[] = [], calls: Call[] = []) {
  const output = await runCli([...PLAN_ARGS, '--dir', dir, ...extra], deps(fakeFetch([], calls), { local: fakeAzd(dir, azd) }));
  return { result: output, body: envelope(output.output) };
}

describe('infra provision', () => {
  it('prepares the local azd environment, previews, and stops with a plan', async () => {
    const dir = project();
    const azd: FakeAzd = { calls: [] };
    const calls: Call[] = [];
    const { result: output, body } = await plan(dir, azd, ['--set', 'API_NAME=api'], calls);
    expect(output.exitCode).toBe(EXIT.approval);
    const data = body.data as { planId: string; risk: string; changes: Array<{ action: string; name: string }>; values: Array<{ name: string; value: string; source: string }> };
    expect(data.risk).toBe('R1');
    expect(data.changes.map(change => change.name)).toEqual(['rg-demo', 'func-api-abc', 'stabc']);
    expect(data.values).toEqual(expect.arrayContaining([{ name: 'VNET_ENABLED', value: 'false', source: 'known default' }, { name: 'API_NAME', value: 'api', source: 'option' }]));
    expect(data.values.some(value => value.name === 'SKU')).toBe(false);
    expect(azd.calls.some(args => args[0] === 'provision' && !args.includes('--preview'))).toBe(false);
    expect(calls).toHaveLength(0);
    expect(body.next.join(' ')).toContain(`--plan ${data.planId} --approve`);
  });

  it('lists the inputs it needs instead of guessing', async () => {
    const dir = project();
    const output = await runCli(['infra', 'provision', '--dir', dir], deps(fakeFetch([on('GET', '/subscriptions', { value: [{ subscriptionId: 'a', displayName: 'A', state: 'Enabled' }, { subscriptionId: 'b', displayName: 'B', state: 'Enabled' }] })]), { local: fakeAzd(dir, { calls: [] }) }));
    expect(output.exitCode).toBe(EXIT.usage);
    const needed = (envelope(output.output).data as { inputsNeeded: Array<{ name: string; allowed?: string[] }> }).inputsNeeded;
    expect(needed.map(item => item.name)).toEqual(['environment', 'subscription', 'location']);
    expect(needed[2].allowed).toEqual(['japaneast', 'eastus']);
    expect(existsSync(join(dir, '.azure'))).toBe(false);
  });

  it('rejects a location the template does not allow and azd-managed --set names', async () => {
    const dir = project();
    const bad = await runCli(['infra', 'provision', '--dir', dir, '--env', 'demo-dev', '--location', 'westus', '--subscription', SUB], deps(fakeFetch([]), { local: fakeAzd(dir, { calls: [] }) }));
    expect(bad.exitCode).toBe(EXIT.precheck);
    expect(envelope(bad.output).findings[0].code).toBe('LocationNotAllowed');
    const managed = await plan(dir, { calls: [] }, ['--set', 'AZURE_LOCATION=eastus']);
    expect(managed.result.exitCode).toBe(EXIT.usage);
  });

  it('stops with actionable findings when azd is missing or signed out', async () => {
    const dir = project();
    expect(envelope((await plan(dir, { missing: true, calls: [] })).result.output).findings[0].code).toBe('AzdMissing');
    expect(envelope((await plan(dir, { signedIn: false, calls: [] })).result.output).findings[0].code).toBe('AzdSignedOut');
  });

  it('requires an azd project and points to the staged template', async () => {
    const dir = createTempDir('app-tool-infra-');
    TEMP_DIRS.push(dir);
    const output = await runCli(['infra', 'provision', '--dir', dir], deps(fakeFetch([]), { local: fakeAzd(dir, { calls: [] }) }));
    expect(output.exitCode).toBe(EXIT.precheck);
    expect(envelope(output.output).findings[0].code).toBe('NoAzdProject');
  });

  it('returns the preview failure without changing Azure', async () => {
    const dir = project();
    const { result: output, body } = await plan(dir, { previewCode: 1, calls: [] });
    expect(output.exitCode).toBe(EXIT.azure);
    expect((body.data as { output: string }).output).toContain('InvalidTemplate');
  });

  it('provisions the approved plan once and returns the deploy next step', async () => {
    const dir = project();
    const azd: FakeAzd = { calls: [] };
    const { body } = await plan(dir, azd);
    const { planId } = body.data as { planId: string };
    const calls: Call[] = [];
    const output = await runCli(['infra', 'provision', '--dir', dir, '--plan', planId, '--approve'], deps(fakeFetch([on('GET', '/resourceGroups/rg-demo/providers/Microsoft.Web/sites', SITES)], calls), { local: fakeAzd(dir, azd) }));
    expect(output.exitCode).toBe(EXIT.ok);
    expect(azd.calls.filter(args => args[0] === 'provision' && !args.includes('--preview'))).toHaveLength(1);
    const data = envelope(output.output).data as { apps: Array<{ name: string }> };
    expect(data.apps.map(app => app.name)).toEqual(['func-api-abc']);
    expect(envelope(output.output).next[0]).toContain('deploy code --app /subscriptions/');
    expect(existsSync(join(dir, '.azure-functions', 'provision', 'plan.json'))).toBe(false);
  });

  it('refuses the plan when infra files change after approval', async () => {
    const dir = project();
    const azd: FakeAzd = { calls: [] };
    const { planId } = (await plan(dir, azd)).body.data as { planId: string };
    writeFileSync(join(dir, 'infra', 'main.bicep'), `${BICEP}\nparam extra string = 'x'\n`);
    const output = await runCli(['infra', 'provision', '--dir', dir, '--plan', planId, '--approve'], deps(fakeFetch([]), { local: fakeAzd(dir, azd) }));
    expect(output.exitCode).toBe(EXIT.precheck);
    expect(envelope(output.output).findings[0].code).toBe('PlanMismatch');
    expect(azd.calls.some(args => args[0] === 'provision' && !args.includes('--preview'))).toBe(false);
  });

  it('reports a failed provision with the scrubbed output tail', async () => {
    const dir = project();
    const azd: FakeAzd = { calls: [] };
    const { planId } = (await plan(dir, azd)).body.data as { planId: string };
    azd.provisionCode = 1;
    const output = await runCli(['infra', 'provision', '--dir', dir, '--plan', planId, '--approve'], deps(fakeFetch([]), { local: fakeAzd(dir, azd) }));
    expect(output.exitCode).toBe(EXIT.azure);
    expect(envelope(output.output).findings[0].code).toBe('ProvisionFailed');
    expect((envelope(output.output).data as { output: string }).output).toContain('QuotaExceeded');
  });
});
