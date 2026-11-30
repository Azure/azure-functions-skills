import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../src/tools/app/cli.js';
import type { BackgroundProcess, LocalDeps, LoopbackResponse, RunResult } from '../src/tools/app/local/exec.js';
import { EXIT } from '../src/tools/app/output.js';
import { createTempDir, removeDir } from './helpers/fs.js';
import { deps, envelope, fakeFetch } from './helpers/fake-azure.js';

const TEMP_DIRS: string[] = [];
afterEach(() => {
  while (TEMP_DIRS.length) removeDir(TEMP_DIRS.pop() as string);
});

function project(files: Record<string, string>): string {
  const dir = createTempDir('app-tool-local-');
  TEMP_DIRS.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

interface Started {
  command: string;
  args: readonly string[];
  cwd: string;
  env?: Readonly<Record<string, string | undefined>>;
  stopped: boolean;
}

const OK: RunResult = { code: 0, stdout: '', stderr: '', notFound: false, timedOut: false };
const MISSING: RunResult = { code: null, stdout: '', stderr: '', notFound: true, timedOut: false };

const HTTP_INDEX = [
  { name: 'hello', invoke_url_template: 'http://localhost:7071/api/hello', config: { bindings: [{ type: 'httpTrigger', methods: ['get', 'post'] }] } },
  { name: 'tick', invoke_url_template: null, config: { bindings: [{ type: 'timerTrigger' }] } },
];

interface FakeOptions {
  run?: Record<string, RunResult>;
  http?: Record<string, LoopbackResponse | null>;
  portsInUse?: number[];
  hostExit?: number;
}

function fakeLocal(options: FakeOptions = {}): { local: LocalDeps; ran: string[]; started: Started[]; requested: string[] } {
  const ran: string[] = [];
  const started: Started[] = [];
  const requested: string[] = [];
  const http: Record<string, LoopbackResponse | null> = {
    'http://127.0.0.1:7071/admin/host/status': { status: 200, headers: {}, body: '{"state":"Running"}' },
    'http://127.0.0.1:7071/admin/functions': { status: 200, headers: {}, body: JSON.stringify(HTTP_INDEX) },
    'GET http://127.0.0.1:7071/api/hello': { status: 200, headers: {}, body: 'Hello, AccountKey=abc' },
    ...options.http,
  };
  const local: LocalDeps = {
    platform: 'linux',
    env: { PATH: '/usr/bin' },
    run: async (command, args) => {
      const line = [command, ...args].join(' ');
      ran.push(line);
      return options.run?.[line] ?? options.run?.[command] ?? OK;
    },
    start: (command, args, start) => {
      const record: Started = { command, args, cwd: start.cwd, env: start.env, stopped: false };
      started.push(record);
      const process: BackgroundProcess = {
        pid: 42,
        output: () => 'Worker failed: AccountKey=secret\nboom',
        exitCode: () => options.hostExit,
        stop: async () => { record.stopped = true; },
        release: () => undefined,
      };
      return process;
    },
    http: async (url, request = {}) => {
      const key = request.method ? `${request.method} ${url}` : url;
      requested.push(key);
      return key in http ? http[key] : url in http ? http[url] : null;
    },
    portInUse: async port => (options.portsInUse ?? []).includes(port),
    freePort: async () => 7072,
  };
  return { local, ran, started, requested };
}

interface VerifyData {
  functionDir: string;
  language: string;
  settings: { created: boolean };
  storage: { connection: string; need: string; azurite: string };
  install: { skipped: boolean; steps: string[] };
  host: { port: number; state: string } | null;
  functions: { name: string; trigger: string }[];
  invocation: { function: string; method: string; status: number; body: string } | null;
  cleanup: { host: string; azurite: string };
}

const PYTHON_APP = {
  'host.json': '{"version":"2.0"}',
  'local.settings.json': JSON.stringify({ Values: { FUNCTIONS_WORKER_RUNTIME: 'python', AzureWebJobsStorage: '' } }),
  'requirements.txt': 'azure-functions',
  'function_app.py': '@app.route(route="hello")\ndef hello(req): ...',
};

async function verify(dir: string, fake: ReturnType<typeof fakeLocal>, extra: string[] = []) {
  const result = await runCli(['local', 'verify', '--dir', dir, ...extra], deps(fakeFetch([]), { local: fake.local }));
  return { result, body: envelope(result.output), data: envelope(result.output).data as VerifyData };
}

describe('local verify', () => {
  it('installs Python dependencies, starts the host, calls one HTTP function, and stops the host', async () => {
    const dir = project(PYTHON_APP);
    const fake = fakeLocal({ run: { 'uv --version': MISSING } });
    const { result, data } = await verify(dir, fake);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(fake.ran).toContain('python -m venv .venv');
    expect(fake.ran.some(line => /\.venv[\\/]bin[\\/]python -m pip install -r requirements\.txt$/.test(line))).toBe(true);
    expect(fake.started[0]).toMatchObject({ command: 'func', args: ['start', '--port', '7071'], cwd: dir, stopped: true });
    expect(fake.started[0].env?.VIRTUAL_ENV).toBe(join(dir, '.venv'));
    expect(data.functions).toEqual([{ name: 'hello', trigger: 'httpTrigger' }, { name: 'tick', trigger: 'timerTrigger' }]);
    expect(data.invocation).toMatchObject({ function: 'hello', method: 'GET', status: 200 });
    expect(data.invocation?.body).not.toContain('abc');
    expect(data.cleanup.host).toBe('stopped');
    expect(existsSync(join(dir, '.azure-functions', 'local-install.json'))).toBe(true);
    expect(readFileSync(join(dir, '.azure-functions', '.gitignore'), 'utf-8')).toBe('*\n');
  });

  it('skips the install when requirements did not change', async () => {
    const dir = project(PYTHON_APP);
    await verify(dir, fakeLocal({ run: { 'uv --version': MISSING } }));
    mkdirSync(join(dir, '.venv', 'bin'), { recursive: true });
    writeFileSync(join(dir, '.venv', 'bin', 'python'), '');
    const fake = fakeLocal();
    const { data } = await verify(dir, fake);
    expect(data.install.skipped).toBe(true);
    expect(fake.ran.some(line => line.includes('pip install'))).toBe(false);
  });

  it('reuses an existing venv and installs only the requirements', async () => {
    const dir = project(PYTHON_APP);
    mkdirSync(join(dir, '.venv', 'bin'), { recursive: true });
    writeFileSync(join(dir, '.venv', 'bin', 'python'), '');
    const fake = fakeLocal();
    const { data } = await verify(dir, fake);
    expect(data.install.steps).toEqual([`uv pip install --python ${join(dir, '.venv', 'bin', 'python')} -r requirements.txt`]);
  });

  it('creates Go local settings and runs the native worker on a free port', async () => {
    const dir = project({ 'host.json': '{}', 'go.mod': 'module demo', 'main.go': 'package main' });
    const fake = fakeLocal({
      portsInUse: [7071],
      http: {
        'http://127.0.0.1:7072/admin/host/status': { status: 200, headers: {}, body: '{"state":"Running"}' },
        'http://127.0.0.1:7072/admin/functions': { status: 200, headers: {}, body: JSON.stringify(HTTP_INDEX) },
        'GET http://127.0.0.1:7072/api/hello': { status: 200, headers: {}, body: 'hi' },
      },
    });
    const { result, data } = await verify(dir, fake);
    expect(result.exitCode).toBe(EXIT.ok);
    expect(data.settings.created).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'local.settings.json'), 'utf-8')).Values).toMatchObject({ FUNCTIONS_WORKER_RUNTIME: 'native', AzureWebJobsStorage: 'UseDevelopmentStorage=true' });
    expect(fake.ran).toContain('go version');
    expect(fake.started[0].args).toEqual(['start', '--port', '7072']);
    expect(fake.started[0].env?.FUNCTIONS_CLI_NATIVE_LANGUAGE).toBe('go');
  });

  it('stops before starting the host when a storage trigger needs Azurite and it is not running', async () => {
    const dir = project({ ...PYTHON_APP, 'local.settings.json': JSON.stringify({ Values: { FUNCTIONS_WORKER_RUNTIME: 'python', AzureWebJobsStorage: 'UseDevelopmentStorage=true' } }), 'function_app.py': '@app.timer_trigger(schedule="0 */5 * * * *")' });
    const fake = fakeLocal();
    const { result, body } = await verify(dir, fake);
    expect(result.exitCode).toBe(EXIT.precheck);
    expect(body.findings.map(finding => finding.code)).toContain('AzuriteNotRunning');
    expect(fake.started).toHaveLength(0);
  });

  it('reports the redacted host output when the host exits during startup', async () => {
    const dir = project(PYTHON_APP);
    const fake = fakeLocal({ hostExit: 1, run: { 'uv --version': MISSING } });
    const { result, body } = await verify(dir, fake, ['--no-install']);
    expect(result.exitCode).toBe(EXIT.failed);
    expect(body.findings.map(finding => finding.code)).toContain('HostExited');
    expect(JSON.stringify(body)).not.toContain('secret');
    expect(fake.started[0].stopped).toBe(true);
  });

  it('fails with exit 6 when the folder has no Functions project', async () => {
    const { result, body } = await verify(project({ 'README.md': '' }), fakeLocal());
    expect(result.exitCode).toBe(EXIT.precheck);
    expect(body.findings.map(finding => finding.code)).toContain('NotAFunctionsProject');
  });
});
