import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { runCli } from '../src/tools/app/cli.js';
import type { ToolContext } from '../src/tools/app/commands/types.js';
import { EXIT, type Envelope } from '../src/tools/app/output.js';
import { extractTarGz } from '../src/tools/app/tarball.js';
import { createTempDir, removeDir } from './helpers/fs.js';

const TEMP_DIRS: string[] = [];
afterEach(() => {
  while (TEMP_DIRS.length) removeDir(TEMP_DIRS.pop() as string);
});

function tempDir(): string {
  const dir = createTempDir('app-tool-templates-');
  TEMP_DIRS.push(dir);
  return dir;
}

function header(name: string, size: number, type: string): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, 'utf-8');
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(type, 156);
  block.write('ustar\0', 257);
  block.write('00', 263);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

/** Builds a GitHub-style tarball: everything sits under one top folder. */
function tarGz(files: Record<string, string>, options: { pax?: Record<string, string>; symlink?: string } = {}): Buffer {
  const blocks: Buffer[] = [];
  const add = (name: string, content: Buffer, type: string): void => {
    blocks.push(header(name, content.length, type), content, Buffer.alloc((512 - (content.length % 512)) % 512));
  };
  add('pax_global_header', Buffer.from('52 comment=0123456789012345678901234567890123456789\n'), 'g');
  add('repo-v1/', Buffer.alloc(0), '5');
  for (const [name, content] of Object.entries(files)) add(`repo-v1/${name}`, Buffer.from(content), '0');
  for (const [path, content] of Object.entries(options.pax ?? {})) {
    const record = ` path=repo-v1/${path}\n`;
    const length = String(record.length + String(record.length + 2).length);
    add('PaxHeader', Buffer.from(`${length}${record}`), 'x');
    add('repo-v1/truncated-name', Buffer.from(content), '0');
  }
  if (options.symlink) add(`repo-v1/${options.symlink}`, Buffer.alloc(0), '2');
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const TEMPLATE = (over: Record<string, unknown>) => ({
  displayName: 'HTTP',
  shortDescription: 'HTTP starter',
  bindingType: 'trigger',
  resource: 'http',
  iac: 'bicep',
  priority: 0,
  categories: ['starters'],
  repositoryUrl: 'https://github.com/Azure-Samples/functions-quickstart-python-http-azd',
  folderPath: '.',
  gitRef: 'refs/tags/v1.0.0',
  ...over,
});

const MANIFEST = {
  version: '1.14.0',
  runtimeVersions: { Python: { supported: ['3.11', '3.12', '3.13'], preview: ['3.15'], deprecated: ['3.10'], default: '3.13' }, TypeScript: { supported: ['22', '24'], default: '22' } },
  templates: [
    TEMPLATE({ id: 'http-trigger-python-azd', language: 'Python' }),
    TEMPLATE({ id: 'timer-trigger-python-azd', language: 'Python', resource: 'timer', priority: 1, displayName: 'Timer', shortDescription: 'Runs on a schedule' }),
    TEMPLATE({ id: 'http-trigger-typescript-azd', language: 'TypeScript', repositoryUrl: 'https://github.com/Azure-Samples/functions-quickstart-typescript-azd' }),
    TEMPLATE({ id: 'ai-hosted-skills-python', language: 'Python', categories: ['starters', 'hosted-skills'], repositoryUrl: 'https://github.com/Azure-Samples/azure-functions-hosted-skills-samples' }),
    TEMPLATE({ id: 'starter-queue-python', language: 'Python', resource: 'queue', folderPath: 'starter-queue', repositoryUrl: 'https://github.com/Azure-Samples/many-samples', gitRef: 'main' }),
  ],
};

const CDN = 'cdn.functions.azure.com/public/templates-manifest/manifest.json';
const RAW = 'raw.githubusercontent.com/Azure/azure-functions-templates';

function route(fragment: string, body: unknown, status = 200) {
  return { fragment, body, status };
}

function deps(routes: ReturnType<typeof route>[], calls: string[] = []): ToolContext {
  return {
    fetch: async (url, init) => {
      calls.push(url);
      const match = init.method === 'GET' && routes.find(({ fragment }) => url.includes(fragment));
      if (!match) return new Response(null, { status: 404 });
      const body = Buffer.isBuffer(match.body) ? Uint8Array.from(match.body) : JSON.stringify(match.body);
      return new Response(body, { status: match.status });
    },
    now: () => new Date('2026-01-02T00:00:00Z'),
  };
}

function envelope(output: unknown): Envelope {
  return output as Envelope;
}

interface ListData {
  manifest: { version: string; source: string };
  runtimeVersions: Record<string, unknown>;
  templates: { id: string; language: string; resource: string }[];
}

interface GetData {
  mode: 'new' | 'staged';
  dir: string;
  files: number;
  runtimeVersion?: string;
}

describe('tarball', () => {
  it('strips the top folder, follows pax paths, and skips links', () => {
    const files = extractTarGz(tarGz({ 'host.json': '{}', 'src/app.py': 'x' }, { pax: { 'a/very/long/name.txt': 'long' }, symlink: 'evil' }), '.');
    expect(files.map(file => file.path).sort()).toEqual(['a/very/long/name.txt', 'host.json', 'src/app.py']);
  });

  it('keeps only the template folder and rejects unsafe paths', () => {
    expect(extractTarGz(tarGz({ 'starter-queue/host.json': '{}', 'other/host.json': '{}' }), 'starter-queue').map(file => file.path)).toEqual(['host.json']);
    expect(() => extractTarGz(tarGz({ '../escape.txt': 'x' }), '.')).toThrow(/Unsafe/);
  });
});

describe('list', () => {
  it('filters by language alias, hides Hosted Skills templates, and shows runtime versions', async () => {
    const result = await runCli(['list', '--lang', 'py'], deps([route(CDN, MANIFEST)]));
    const body = envelope(result.output);
    const data = body.data as ListData;
    expect(result.exitCode).toBe(EXIT.ok);
    expect(data.templates.map(template => template.id)).toEqual(['http-trigger-python-azd', 'starter-queue-python', 'timer-trigger-python-azd']);
    expect(data.runtimeVersions).toEqual({ Python: MANIFEST.runtimeVersions.Python });
    expect(body.findings.map(finding => finding.code)).toContain('HostedSkillsTemplatesHidden');
  });

  it('matches --resource and --search words, and treats node as JavaScript or TypeScript', async () => {
    const context = deps([route(CDN, MANIFEST)]);
    const timer = envelope((await runCli(['list', '--search', 'schedule'], context)).output).data as ListData;
    expect(timer.templates.map(template => template.id)).toEqual(['timer-trigger-python-azd']);
    const node = envelope((await runCli(['list', '--lang', 'node', '--resource', 'HTTP'], context)).output).data as ListData;
    expect(node.templates.map(template => template.id)).toEqual(['http-trigger-typescript-azd']);
  });

  it('falls back to the GitHub copy of the manifest', async () => {
    const result = await runCli(['list'], deps([route(CDN, 'down', 503), route(RAW, MANIFEST)]));
    expect((envelope(result.output).data as ListData).manifest.source).toBe('github');
  });

  it('fails with exit 6 when no manifest answers', async () => {
    const result = await runCli(['list'], deps([]));
    expect(result.exitCode).toBe(EXIT.precheck);
  });
});

describe('get', () => {
  const PROJECT = { 'host.json': '{"version":"2.0"}', 'function_app.py': 'import azure.functions', 'infra/main.bicep': "param pythonVersion string = '{{pythonVersion}}'", 'azure.yaml': 'name: demo' };

  it('writes a new project into an empty folder from the pinned tag and fills runtime placeholders', async () => {
    const dir = tempDir();
    const calls: string[] = [];
    const result = await runCli(['get', 'http-trigger-python-azd', '--dir', dir], deps([
      route(CDN, MANIFEST),
      route('codeload.github.com/Azure-Samples/functions-quickstart-python-http-azd/tar.gz/refs/tags/v1.0.0', tarGz(PROJECT)),
    ], calls));
    const data = envelope(result.output).data as GetData;
    expect(result.exitCode).toBe(EXIT.ok);
    expect(data).toMatchObject({ mode: 'new', files: 4, runtimeVersion: '3.13' });
    expect(readFileSync(join(dir, 'infra', 'main.bicep'), 'utf-8')).toContain("'3.13'");
    expect(existsSync(join(dir, '.azure-functions'))).toBe(false);
    expect(calls.some(url => url.includes('api.github.com'))).toBe(false);
  });

  it('stages into .azure-functions/templates/<id> when the folder already has a project, without touching it', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'host.json'), 'existing');
    const result = await runCli(['get', 'starter-queue-python', '--dir', dir, '--runtime-version', '3.12'], deps([
      route(CDN, MANIFEST),
      route('codeload.github.com/Azure-Samples/many-samples/tar.gz/main', tarGz({ 'starter-queue/host.json': '{}', 'starter-queue/function_app.py': 'q', 'other/x.py': 'no' })),
    ]));
    const body = envelope(result.output);
    const data = body.data as GetData;
    const staged = join(dir, '.azure-functions', 'templates', 'starter-queue-python');
    expect(result.exitCode).toBe(EXIT.ok);
    expect(data).toMatchObject({ mode: 'staged', dir: staged, files: 2, runtimeVersion: '3.12' });
    expect(readFileSync(join(dir, 'host.json'), 'utf-8')).toBe('existing');
    expect(JSON.parse(readFileSync(join(staged, '.template.json'), 'utf-8'))).toMatchObject({ id: 'starter-queue-python', gitRef: 'main' });
    expect(existsSync(join(staged, 'x.py'))).toBe(false);
    expect(body.next.join(' ')).toContain(staged);
  });

  it('refuses to overwrite an earlier staged copy', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'host.json'), 'existing');
    mkdirSync(join(dir, '.azure-functions', 'templates', 'http-trigger-python-azd'), { recursive: true });
    const result = await runCli(['get', 'http-trigger-python-azd', '--dir', dir], deps([route(CDN, MANIFEST)]));
    expect(result.exitCode).toBe(EXIT.precheck);
  });

  it('lists files without writing on --dry-run', async () => {
    const dir = tempDir();
    const result = await runCli(['get', 'http-trigger-python-azd', '--dir', dir, '--dry-run'], deps([
      route(CDN, MANIFEST), route('codeload.github.com', tarGz(PROJECT)),
    ]));
    expect(result.exitCode).toBe(EXIT.ok);
    expect(existsSync(join(dir, 'host.json'))).toBe(false);
  });

  it('suggests close IDs for an unknown template and never guesses', async () => {
    const result = await runCli(['get', 'http-python', '--dir', tempDir()], deps([route(CDN, MANIFEST)]));
    const body = envelope(result.output);
    expect(result.exitCode).toBe(EXIT.usage);
    expect(body.data).toContain('http-trigger-python-azd');
  });
});
