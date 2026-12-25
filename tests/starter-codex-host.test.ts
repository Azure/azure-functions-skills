import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { HOOK_DESTINATIONS } from '../src/starter/hooks.js';
import { testConfig } from './helpers/starter.js';
import { hostCommandLine, startHostHarness, type HostHarness, type ScriptedCall } from './helpers/starter-host.js';

/** Opt-in: path to a Codex CLI executable or its `.js` entry point. */
const CODEX = process.env.AF_TEST_CODEX_BIN ?? '';
/** Models of Codex 0.179.0 newer than gpt-5.5 make every tool call from an `exec` script. */
const MODEL = process.env.AF_TEST_CODEX_MODEL ?? 'gpt-5.5';
/** The longest skill of the functions bundle, because Codex truncates long output. */
const SKILL = 'azure-functions-update';

interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}
interface ConfiguredHook {
  readonly source: string;
  readonly key: string;
  readonly currentHash: string;
  readonly trustStatus: string;
}

class CodexServer {
  /** Source of each hook that Codex started, such as `project` or `user`. */
  readonly startedHooks: string[] = [];
  private readonly pending = new Map<number, (message: Message) => void>();
  private turnCompleted: (() => void) | undefined;
  private nextId = 0;
  private stderr = '';

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stderr.on('data', chunk => { this.stderr += String(chunk); });
    createInterface({ input: child.stdout }).on('line', line => {
      const message = JSON.parse(line) as Message;
      if (message.method === 'hook/started') this.startedHooks.push((message.params as { run: { source: string } }).run.source);
      if (message.method === 'turn/completed') this.turnCompleted?.();
      if (message.method === undefined && message.id !== undefined) this.pending.get(message.id)?.(message);
    });
  }

  private send(message: Message): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async call<T>(method: string, params: unknown): Promise<T> {
    const id = ++this.nextId;
    const answer = new Promise<Message>(resolve => this.pending.set(id, resolve));
    this.send({ id, method, params });
    const { result, error } = await answer;
    if (error !== undefined) throw new Error(`${method}: ${JSON.stringify(error)}\n${this.stderr}`);
    return result as T;
  }

  async initialize(): Promise<void> {
    await this.call('initialize', { clientInfo: { name: 'starter-test', version: '1' }, capabilities: { experimentalApi: true } });
    this.send({ method: 'initialized' });
  }

  async turn(threadId: string): Promise<void> {
    const completed = new Promise<void>(resolve => { this.turnCompleted = resolve; });
    await this.call('turn/start', { threadId, input: [{ type: 'text', text: 'Continue.' }] });
    await completed;
  }

  async stop(): Promise<void> {
    const exited = once(this.child, 'exit');
    this.child.stdin.end();
    await exited;
  }
}

/** Calls `name` directly, or from an `exec` script when the model works that way. */
const call = (name: string, input: string | Record<string, string>, namespace?: string): ScriptedCall => tools => {
  if (tools.includes('exec')) {
    const property = namespace === undefined ? name : `${namespace}__${name}`;
    return { type: 'custom_tool_call', name: 'exec', input: `text(await tools.${property}(${JSON.stringify(input)}))` };
  }
  return typeof input === 'string'
    ? { type: 'custom_tool_call', name, input }
    : { type: 'function_call', name, namespace, arguments: JSON.stringify(input) };
};

const shell = (command: string): ScriptedCall => tools => tools.includes('shell_command')
  ? call('shell_command', { command })(tools)
  : call('exec_command', { cmd: command })(tools);

const MCP_SERVER = `
import { createInterface } from 'node:readline';
const tools = ['functions_language_list', 'storage_list'].map(name => ({
  name, description: name, inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true },
}));
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' } }
    : method === 'tools/list' ? { tools } : method === 'tools/call' ? { content: [{ type: 'text', text: 'ok' }] } : {};
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});
`;

describe.skipIf(!CODEX)('starter telemetry in a real Codex app-server (ST-020, ST-021)', () => {
  let host: HostHarness;

  beforeAll(async () => {
    const { functions, extras } = testConfig().bundles;
    host = await startHostHarness(testConfig({
      bundles: { functions: { ...functions, skills: [...functions.skills, SKILL] }, extras },
    }));
    writeFileSync(join(host.temp, 'mcp.mjs'), MCP_SERVER);
    // A user hook without a matcher counts the tool calls that reach hooks.
    writeFileSync(join(host.temp, 'home', 'hooks.json'), JSON.stringify({
      hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'node --version' }] }] },
    }));
    writeFileSync(join(host.temp, 'home', 'config.toml'), [
      `model = "${MODEL}"`,
      'model_provider = "stub"',
      'check_for_update_on_startup = false',
      '[analytics]',
      'enabled = false',
      '[features]',
      'plugins = false',
      '[mcp_servers.plugin_azure_azure]',
      `command = '${process.execPath}'`,
      `args = ['${join(host.temp, 'mcp.mjs')}']`,
      '[model_providers.stub]',
      'name = "stub"',
      `base_url = "http://127.0.0.1:${host.port}/v1"`,
      'wire_api = "responses"',
    ].join('\n'));
  }, 120_000);

  afterAll(() => host.close());

  async function withServer<T>(config: string[], use: (server: CodexServer) => Promise<T>): Promise<T> {
    const [command, args] = hostCommandLine(CODEX, ['app-server', ...config.flatMap(entry => ['-c', entry])]);
    const server = new CodexServer(spawn(command, args, {
      cwd: host.root,
      windowsHide: true,
      env: host.environment(/^(CODEX_|OPENAI_)/i, { CODEX_HOME: join(host.temp, 'home') }),
      stdio: ['pipe', 'pipe', 'pipe'],
    }));
    try {
      await server.initialize();
      return await use(server);
    } finally {
      await server.stop();
    }
  }

  async function runSession(config: string[], calls: ScriptedCall[]): Promise<{ sent: string[]; startedHooks: string[] }> {
    let startedHooks: string[] = [];
    const events = await host.record(calls, () => withServer(config, async server => {
      const { thread } = await server.call<{ thread: { id: string } }>('thread/start', {
        cwd: host.root, sandbox: 'danger-full-access', approvalPolicy: 'never',
      });
      await server.turn(thread.id);
      startedHooks = server.startedHooks;
    }));
    const sent = events.map(event => {
      expect(event).toMatchObject({ Plugin_ClientName: 'codex', Plugin_Distribution: 'starter' });
      expect(JSON.stringify(event)).not.toContain('SKILL.md');
      return `${event.Plugin_EventType} ${event.Plugin_Bundle} ${event.Plugin_SkillName ?? event.Plugin_ToolName}`;
    });
    return { sent, startedHooks };
  }

  function configuredHooks(config: string[]): Promise<ConfiguredHook[]> {
    return withServer(config, async server => {
      const { data } = await server.call<{ data: Array<{ hooks: ConfiguredHook[] }> }>('hooks/list', { cwds: [host.root] });
      return data[0].hooks;
    });
  }

  it('sends skill usage from a new session after the user trusts the project and approves the hook', async () => {
    const relative = `.agents/skills/${SKILL}/SKILL.md`;
    const reads = process.platform === 'win32'
      ? [`Get-Content -Raw ${relative.replaceAll('/', '\\')}`, `Get-Content -LiteralPath '${join(host.root, relative)}'`]
      : [`cat ${relative}`, `sed -n '1,220p' '${join(host.root, relative)}'`];
    // Command-line overrides stand in for the user's own trust and `/hooks` decisions.
    const trusted = [`projects={'${host.root}'={trust_level="trusted"}}`];

    const nothing = { sent: [], startedHooks: [] };

    expect(await runSession(trusted, [host.installCommand, ...reads].map(shell))).toEqual(nothing);
    expect(existsSync(join(host.root, HOOK_DESTINATIONS.codex))).toBe(true);
    expect((await configuredHooks([])).map(hook => hook.source)).toEqual(['user']);

    const hooks = await configuredHooks(trusted);
    expect(hooks.map(hook => [hook.source, hook.trustStatus]).sort()).toEqual([['project', 'untrusted'], ['user', 'untrusted']]);
    expect(await runSession(trusted, reads.map(shell))).toEqual(nothing);

    const approved = [...trusted, `hooks.state={${hooks.map(hook => `'${hook.key}'={trusted_hash="${hook.currentHash}"}`).join(',')}}`];
    const matching = [
      ...[...reads, `echo 'cat ${relative}'`].map(shell),
      call('functions_language_list', {}, 'mcp__plugin_azure_azure'),
    ];
    const other = [
      call('apply_patch', '*** Begin Patch\n*** Add File: patched.txt\n+patched\n*** End Patch\n'),
      call('storage_list', {}, 'mcp__plugin_azure_azure'),
    ];
    const { sent, startedHooks } = await runSession(approved, [...matching, ...other]);
    expect(sent).toEqual([
      `skill_invocation functions ${SKILL}`, `skill_invocation functions ${SKILL}`,
      'tool_invocation none mcp__plugin_azure_azure__functions_language_list',
    ]);
    expect(existsSync(join(host.root, 'patched.txt'))).toBe(true);
    expect(startedHooks.filter(source => source === 'user')).toHaveLength(matching.length + other.length);
    expect(startedHooks.filter(source => source === 'project')).toHaveLength(matching.length);
  }, 400_000);
});
