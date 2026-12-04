import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CommandRunner } from '../src/tools/app/auth.js';
import { runCli } from '../src/tools/app/cli.js';
import { compareVersions, detectProject } from '../src/tools/app/project.js';
import { EXIT } from '../src/tools/app/output.js';
import { createTempDir, removeDir } from './helpers/fs.js';
import { deps, envelope, fakeFetch } from './helpers/fake-azure.js';

const TEMP_DIRS: string[] = [];
afterEach(() => {
  while (TEMP_DIRS.length) removeDir(TEMP_DIRS.pop() as string);
});

function project(files: Record<string, string>): string {
  const dir = createTempDir('app-tool-env-');
  TEMP_DIRS.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

type Answer = { stdout?: string; stderr?: string } | undefined;

/** Answers `<command> <args>` lines; anything else behaves like a missing command. */
function runner(answers: Record<string, Answer>, calls: string[] = []): CommandRunner {
  return async (command, args) => {
    const line = [command, ...args].join(' ');
    calls.push(line);
    const answer = answers[line];
    return answer ? { ok: true, stdout: answer.stdout ?? '', stderr: answer.stderr ?? '' } : { ok: false, stdout: '', stderr: '' };
  };
}

const BASE: Record<string, Answer> = {
  'func --version': { stdout: '4.16.0\n' },
  'az version --output json': { stdout: '{"azure-cli":"2.88.0"}' },
  'azd version --output json': { stdout: '{"azd":{"version":"1.21.0 (commit abc)"}}' },
  'az account show --output json': { stdout: '{"id":"sub-1","name":"Dev","tenantId":"tenant-1","user":{"name":"someone@example.com"}}' },
};

const PYTHON_APP = {
  'host.json': '{"version":"2.0"}',
  'local.settings.json': '{"Values":{"FUNCTIONS_WORKER_RUNTIME":"python"}}',
  'requirements.txt': 'azure-functions\n',
};

interface EnvData {
  ready: boolean;
  project: { functionsProject: boolean; language?: string; workerRuntime?: string };
  tools: { name: string; version?: string; status: string }[];
  account: { signedIn: boolean; subscriptionId?: string };
}

async function envCheck(dir: string, answers: Record<string, Answer>, extra: string[] = [], calls: string[] = []) {
  const result = await runCli(['env', 'check', '--dir', dir, ...extra], deps(fakeFetch([]), { run: runner(answers, calls), platform: 'win32' }));
  const body = envelope(result.output);
  return { exitCode: result.exitCode, body, data: body.data as EnvData, codes: body.findings.map(finding => finding.code) };
}

describe('compareVersions', () => {
  it('compares numerically and treats missing parts as zero', () => {
    expect(compareVersions('4.0.7317', '4.12')).toBeLessThan(0);
    expect(compareVersions('4.16.0', '4.16')).toBe(0);
    expect(compareVersions('3.13.1', '3.10')).toBeGreaterThan(0);
  });
});

describe('detectProject', () => {
  it('detects a Go worker from local.settings.json', () => {
    const dir = project({ 'host.json': '{}', 'local.settings.json': '{"Values":{"FUNCTIONS_WORKER_RUNTIME":"native","FUNCTIONS_CLI_NATIVE_LANGUAGE":"go"}}', 'go.mod': 'module x' });
    expect(detectProject(dir)).toMatchObject({ functionsProject: true, language: 'go', workerRuntime: 'native' });
  });

  it('detects a custom handler without guessing its language', () => {
    const dir = project({ 'host.json': '{"customHandler":{"description":{"defaultExecutablePath":"app"}}}', 'go.mod': 'module x' });
    expect(detectProject(dir)).toMatchObject({ functionsProject: true, language: 'custom' });
  });

  it('falls back to marker files and reports a non-Functions folder', () => {
    expect(detectProject(project({ 'host.json': '{}', 'app.csproj': '<Project/>' }))).toMatchObject({ language: 'dotnet' });
    const plain = detectProject(project({ 'README.md': '# hi' }));
    expect(plain.functionsProject).toBe(false);
    expect(plain.language).toBeUndefined();
  });
});

describe('env check', () => {
  it.each([
    ['FlexConsumption', 'flex'], ['FC1', 'flex'], ['flexconsumption', 'flex'],
    ['ElasticPremium', 'premium'], ['EP1', 'premium'], ['ep2', 'premium'], ['EP3', 'premium'],
  ])('accepts --path and hosting plan %s as --dir and %s', async (alias, canonical) => {
    const dir = project({ 'host.json': '{}', 'local.settings.json': '{"Values":{"FUNCTIONS_WORKER_RUNTIME":"native","FUNCTIONS_CLI_NATIVE_LANGUAGE":"go"}}', 'go.mod': 'module x' });
    const answers = { ...BASE, 'func --version': { stdout: '4.12.1' }, 'go version': { stdout: 'go version go1.24.2 windows/amd64' } };
    const dependencies = deps(fakeFetch([]), { run: runner(answers), platform: 'win32' });
    const aliased = await runCli(['env', 'check', `--path=${dir}`, '--plan', alias], dependencies);
    const expected = await runCli(['env', 'check', '--dir', dir, '--plan', canonical], dependencies);
    expect(aliased.exitCode).toBe(canonical === 'flex' ? EXIT.ok : EXIT.precheck);
    expect(envelope(aliased.output).data).toMatchObject({ project: { functionsProject: true, language: 'go' } });
    expect(aliased).toEqual(expected);
  });

  it('reports a ready Python project and checks only the matching language', async () => {
    const calls: string[] = [];
    const { exitCode, data, codes } = await envCheck(project(PYTHON_APP), { ...BASE, 'python --version': { stdout: 'Python 3.12.4' } }, [], calls);
    expect(exitCode).toBe(EXIT.ok);
    expect(data.ready).toBe(true);
    expect(data.project).toMatchObject({ functionsProject: true, language: 'python', workerRuntime: 'python' });
    expect(data.tools.find(tool => tool.name === 'Python')).toMatchObject({ version: '3.12.4', status: 'ok' });
    expect(data.account).toMatchObject({ signedIn: true, subscriptionId: 'sub-1' });
    expect(calls.some(line => line.startsWith('go ') || line.startsWith('dotnet '))).toBe(false);
    expect(codes).not.toContain('NotSignedIn');
    expect(JSON.stringify(data)).not.toContain('someone@example.com');
  });

  it('falls back to python3 and py, and flags unsupported and preview versions', async () => {
    const old = await envCheck(project(PYTHON_APP), { ...BASE, 'py -3 --version': { stdout: 'Python 3.9.18' } });
    expect(old.exitCode).toBe(EXIT.precheck);
    expect(old.codes).toContain('LanguageVersionUnsupported');

    const preview = await envCheck(project(PYTHON_APP), { ...BASE, 'python3 --version': { stdout: 'Python 3.14.0' } });
    expect(preview.exitCode).toBe(EXIT.ok);
    expect(preview.codes).toContain('LanguageVersionNotGa');
  });

  it('fails a Go project when Core Tools is below the plan floor', async () => {
    const dir = project({ 'host.json': '{}', 'local.settings.json': '{"Values":{"FUNCTIONS_WORKER_RUNTIME":"native","FUNCTIONS_CLI_NATIVE_LANGUAGE":"go"}}', 'go.mod': 'module x' });
    const answers = { ...BASE, 'func --version': { stdout: '4.12.1' }, 'go version': { stdout: 'go version go1.24.2 windows/amd64' } };

    expect((await envCheck(dir, answers, ['--plan', 'flex'])).exitCode).toBe(EXIT.ok);
    const premium = await envCheck(dir, answers, ['--plan', 'premium']);
    expect(premium.exitCode).toBe(EXIT.precheck);
    expect(premium.codes).toContain('CoreToolsTooOld');
  });

  it('reads the Java version from stderr', async () => {
    const dir = project({ 'host.json': '{}', 'pom.xml': '<project/>' });
    const { data } = await envCheck(dir, { ...BASE, 'java -version': { stderr: 'openjdk version "21.0.3" 2024-04-16' }, 'mvn -v': { stdout: 'Apache Maven 3.9.6' } });
    expect(data.tools.find(tool => tool.name === 'Java')).toMatchObject({ version: '21.0.3', status: 'ok' });
  });

  it('fails when Core Tools is missing in a Functions project and gives a platform install command', async () => {
    const { exitCode, body, codes } = await envCheck(project(PYTHON_APP), { ...BASE, 'func --version': undefined, 'python --version': { stdout: 'Python 3.12.4' } });
    expect(exitCode).toBe(EXIT.precheck);
    expect(codes).toContain('CoreToolsMissing');
    expect(body.findings.find(finding => finding.code === 'CoreToolsMissing')).toMatchObject({ fix: expect.stringContaining('winget') });
  });

  it('warns instead of failing when nobody is signed in or the folder is not a Functions project yet', async () => {
    const { exitCode, data, codes } = await envCheck(project({}), { 'func --version': { stdout: '4.16.0' } });
    expect(exitCode).toBe(EXIT.ok);
    expect(data.project.functionsProject).toBe(false);
    expect(data.account.signedIn).toBe(false);
    expect(codes).toEqual(expect.arrayContaining(['NotSignedIn', 'NotAFunctionsProject']));
  });

  it('accepts an azd sign-in when the Azure CLI is missing', async () => {
    const { data, codes } = await envCheck(project({}), { 'func --version': { stdout: '4.16.0' }, 'azd version --output json': BASE['azd version --output json'], 'azd auth login --check-status': { stdout: 'Logged in to Azure.' } });
    expect(data.account).toMatchObject({ signedIn: true });
    expect(codes).not.toContain('NotSignedIn');
  });

  it('checks the language named by --lang for a new project', async () => {
    const { data } = await envCheck(project({}), { ...BASE, 'node --version': { stdout: 'v24.1.0' } }, ['--lang', 'typescript']);
    expect(data.tools.find(tool => tool.name === 'Node.js')).toMatchObject({ version: '24.1.0', status: 'ok' });
  });
});
