import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../src/tools/app/cli.js';
import type { LocalDeps, RunOptions, RunResult } from '../src/tools/app/local/exec.js';
import { EXIT } from '../src/tools/app/output.js';
import { filterZip, readZip } from '../src/tools/app/zip.js';
import { createTempDir, removeDir } from './helpers/fs.js';
import { APP_ID, deps, envelope, fakeFetch, on, sequence, type Call, type Route } from './helpers/fake-azure.js';

const TEMP_DIRS: string[] = [];
afterEach(() => {
  while (TEMP_DIRS.length) removeDir(TEMP_DIRS.pop() as string);
});

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Writes an uncompressed zip like the ones `func pack` produces. */
function makeZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const records: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(content);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24);
    record.writeUInt16LE(nameBytes.length, 28);
    record.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    records.push(record, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(records);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe('zip', () => {
  it('lists entries and copies only the kept ones', () => {
    const zip = makeZip({ 'host.json': '{}', '.env': 'A=1', 'function_app.py': 'print(1)' });
    const entries = readZip(zip);
    expect(entries.map(entry => entry.name)).toEqual(['host.json', '.env', 'function_app.py']);
    const filtered = filterZip(zip, entries, entry => entry.name !== '.env');
    const kept = readZip(filtered);
    expect(kept.map(entry => entry.name)).toEqual(['host.json', 'function_app.py']);
    const app = kept[1];
    const nameLength = filtered.readUInt16LE(app.offset + 26);
    expect(filtered.toString('utf-8', app.offset + 30 + nameLength, app.offset + 30 + nameLength + app.size)).toBe('print(1)');
  });

  it('rejects data that is not a zip', () => {
    expect(() => readZip(Buffer.from('not a zip at all, really not'))).toThrow(/Invalid zip/);
  });
});

const OK: RunResult = { code: 0, stdout: '', stderr: '', notFound: false, timedOut: false };
const PY_PACKAGE = {
  'host.json': '{}',
  'function_app.py': 'import azure.functions',
  'requirements.txt': 'azure-functions',
  '.env': 'SECRET=1',
  'local.settings.json': '{}',
  '.azure-functions/azurite/db.json': '{}',
  '__pycache__/a.pyc': 'x',
};

interface Packed {
  args: readonly string[];
  options?: RunOptions;
}

function fakeLocal(packageFiles: Record<string, string>, packed: Packed[]): LocalDeps {
  return {
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    run: async (command, args, options) => {
      if (command === 'func' && args[0] === 'pack') {
        packed.push({ args, options });
        const output = args[args.indexOf('--output') + 1];
        mkdirSync(output, { recursive: true });
        writeFileSync(join(output, 'app.zip'), makeZip(packageFiles));
      }
      return OK;
    },
    start: () => null,
    http: async () => null,
    portInUse: async () => false,
    freePort: async () => 7072,
  };
}

function project(files: Record<string, string>): string {
  const dir = createTempDir('app-tool-deploy-');
  TEMP_DIRS.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

const PY_PROJECT = { 'host.json': '{}', 'function_app.py': 'import azure.functions', 'requirements.txt': 'azure-functions' };
const SCM = 'func-demo.scm.azurewebsites.net';
const FLEX_SITE = {
  id: APP_ID,
  name: 'func-demo',
  location: 'japaneast',
  kind: 'functionapp,linux',
  properties: { functionAppConfig: { runtime: { name: 'python', version: '3.12' } }, hostNameSslStates: [{ name: SCM, hostType: 'Repository' }] },
};
const PLAN_ID = '/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/rg-demo/providers/Microsoft.Web/serverfarms/plan-demo';
const PREMIUM_SITE = {
  ...FLEX_SITE,
  properties: { serverFarmId: PLAN_ID, hostNameSslStates: [{ name: SCM, hostType: 'Repository' }] },
};
const FUNCTIONS = { value: [{ name: 'func-demo/http_get', properties: { config: { bindings: [{ type: 'httpTrigger' }] } } }] };

function siteRoutes(site: unknown = FLEX_SITE): Route[] {
  return [
    on('GET', `${APP_ID}?api-version`, site),
    on('GET', '/api/deployments/latest', { id: 'old-1', status: 4, complete: true }),
  ];
}

async function plan(dir: string, routes: Route[] = siteRoutes(), files: Record<string, string> = PY_PACKAGE, calls: Call[] = []) {
  const packed: Packed[] = [];
  const result = await runCli(['deploy', 'code', '--app', APP_ID, '--dir', dir], deps(fakeFetch(routes, calls), { local: fakeLocal(files, packed) }));
  return { result, packed, data: envelope(result.output).data as { planId: string; endpoint: string; remoteBuild: boolean; package: { files: number; excluded: string[] } } };
}

describe('deploy code', () => {
  it('packages, filters local-only files, and stops with a plan', async () => {
    const dir = project(PY_PROJECT);
    const calls: Call[] = [];
    const { result, packed, data } = await plan(dir, siteRoutes(), PY_PACKAGE, calls);
    expect(result.exitCode).toBe(EXIT.approval);
    expect(packed[0].args).toContain('--no-build');
    expect(packed[0].options?.env?.FUNCTIONS_WORKER_RUNTIME).toBe('python');
    expect(data.endpoint).toBe(`https://${SCM}/api/publish?RemoteBuild=true&Deployer=azure_functions_skills`);
    expect(data.remoteBuild).toBe(true);
    expect(data.package.files).toBe(3);
    expect(data.package.excluded.sort()).toEqual(['.azure-functions/azurite/db.json', '.env', '__pycache__/a.pyc', 'local.settings.json']);
    expect(calls.some(call => call.method === 'POST')).toBe(false);
    const names = readZip(readFileSync(join(dir, '.azure-functions', 'deploy', 'package.zip'))).map(entry => entry.name);
    expect(names).toEqual(['host.json', 'function_app.py', 'requirements.txt']);
    expect(envelope(result.output).next.join(' ')).toContain(`--plan ${data.planId} --approve`);
  });

  it('uploads the approved package once, tracks it, and checks the functions', async () => {
    const dir = project(PY_PROJECT);
    const { data } = await plan(dir);
    const calls: Call[] = [];
    const routes = [
      on('POST', '/api/publish', '', 202, { location: `https://${SCM}/api/deployments/new-2` }),
      sequence('GET', '/api/deployments/new-2', [{ status: 200, body: { id: 'new-2', status: 1, complete: false } }, { status: 200, body: { id: 'new-2', status: 4, complete: true } }]),
      on('GET', `${APP_ID}/functions`, FUNCTIONS),
      ...siteRoutes(),
    ];
    const result = await runCli(['deploy', 'code', '--app', APP_ID, '--dir', dir, '--plan', data.planId, '--approve'], deps(fakeFetch(routes, calls), { local: fakeLocal(PY_PACKAGE, []) }));
    expect(result.exitCode).toBe(EXIT.ok);
    const uploads = calls.filter(call => call.method === 'POST');
    expect(uploads).toHaveLength(1);
    expect(uploads[0].headers?.['Content-Type']).toBe('application/zip');
    expect(uploads[0].body).toBeInstanceOf(Uint8Array);
    expect(envelope(result.output).data).toMatchObject({ deployment: { id: 'new-2', status: 'Success' }, functions: ['http_get'] });
    expect(existsSync(join(dir, '.azure-functions', 'deploy', 'plan.json'))).toBe(false);
  });

  it('refuses a plan id that does not match the package', async () => {
    const dir = project(PY_PROJECT);
    await plan(dir);
    const calls: Call[] = [];
    const result = await runCli(['deploy', 'code', '--app', APP_ID, '--dir', dir, '--plan', 'deadbeefdeadbeef', '--approve'], deps(fakeFetch(siteRoutes(), calls), { local: fakeLocal(PY_PACKAGE, []) }));
    expect(result.exitCode).toBe(EXIT.precheck);
    expect(calls.some(call => call.method === 'POST')).toBe(false);
  });

  it('reports the deployment log when the build fails and does not upload again', async () => {
    const dir = project(PY_PROJECT);
    const { data } = await plan(dir);
    const calls: Call[] = [];
    const routes = [
      on('POST', '/api/publish', '', 202, { location: `https://${SCM}/api/deployments/new-3` }),
      on('GET', '/api/deployments/new-3/log', [{ message: 'pip install failed: AccountKey=abc' }]),
      on('GET', '/api/deployments/new-3', { id: 'new-3', status: 3, complete: true }),
      ...siteRoutes(),
    ];
    const result = await runCli(['deploy', 'code', '--app', APP_ID, '--dir', dir, '--plan', data.planId, '--approve'], deps(fakeFetch(routes, calls), { local: fakeLocal(PY_PACKAGE, []) }));
    expect(result.exitCode).toBe(EXIT.failed);
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect(envelope(result.output).findings.map(finding => finding.code)).toContain('DeploymentFailed');
    expect(JSON.stringify(result.output)).toContain('pip install failed');
    expect(JSON.stringify(result.output)).not.toContain('AccountKey=abc');
  });

  it('never re-uploads when the upload outcome is unknown', async () => {
    const dir = project(PY_PROJECT);
    const { data } = await plan(dir);
    const calls: Call[] = [];
    const routes = [on('POST', '/api/publish', { error: 'boom' }, 502), ...siteRoutes()];
    const result = await runCli(['deploy', 'code', '--app', APP_ID, '--dir', dir, '--plan', data.planId, '--approve'], deps(fakeFetch(routes, calls), { local: fakeLocal(PY_PACKAGE, []) }));
    expect(result.exitCode).toBe(EXIT.azure);
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
    expect(envelope(result.output).findings.map(finding => finding.code)).toContain('OutcomeUnknown');
  });

  it('uses zipdeploy on Premium and requires the build setting for a remote build', async () => {
    const dir = project(PY_PROJECT);
    const premium = [on('GET', '/serverfarms/plan-demo', { name: 'plan-demo', sku: { name: 'EP1', tier: 'ElasticPremium' } }), ...siteRoutes(PREMIUM_SITE)];
    const missing = await plan(dir, [on('POST', '/config/appsettings/list', { properties: { FUNCTIONS_WORKER_RUNTIME: 'python' } }), ...premium]);
    expect(missing.result.exitCode).toBe(EXIT.precheck);
    expect(envelope(missing.result.output).findings.map(finding => finding.code)).toContain('RemoteBuildDisabled');
    const ready = await plan(dir, [on('POST', '/config/appsettings/list', { properties: { SCM_DO_BUILD_DURING_DEPLOYMENT: 'true' } }), ...premium]);
    expect(ready.result.exitCode).toBe(EXIT.approval);
    expect(ready.data.endpoint).toBe(`https://${SCM}/api/zipdeploy?isAsync=true&Deployer=azure_functions_skills`);
  });

  it('drops template tooling files only when the project has no .funcignore', async () => {
    const tooling = { ...PY_PACKAGE, 'infra/main.bicep': 'x', 'azure.yaml': 'name: a', '.devcontainer/devcontainer.json': '{}' };
    const plain = await plan(project(PY_PROJECT), siteRoutes(), tooling);
    expect(plain.data.package.excluded).toEqual(expect.arrayContaining(['infra/main.bicep', 'azure.yaml', '.devcontainer/devcontainer.json']));
    const custom = await plan(project({ ...PY_PROJECT, '.funcignore': '.venv\n' }), siteRoutes(), tooling);
    expect(custom.data.package.excluded).not.toContain('infra/main.bicep');
  });

  it('stops before packaging when the package has no host.json at its root', async () => {
    const dir = project(PY_PROJECT);
    const { result } = await plan(dir, siteRoutes(), { 'src/host.json': '{}' });
    expect(result.exitCode).toBe(EXIT.precheck);
    expect(envelope(result.output).findings.map(finding => finding.code)).toContain('HostJsonNotAtRoot');
  });
});
