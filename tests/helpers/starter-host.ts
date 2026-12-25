import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, realpathSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { buildTelemetryRuntime } from '../../src/build/telemetry-runtime.js';
import type { StarterConfig } from '../../src/starter/config.js';
import { createTempDir, removeDir } from './fs.js';
import { buildFixture, ROOT, writeFixture } from './starter.js';

const PRELOAD = join(ROOT, 'tests', 'fixtures', 'telemetry', 'local-transport.mjs');

/** A tool call item of the Responses API, without its ids. */
export type ToolCall =
  | { readonly type: 'function_call'; readonly name: string; readonly namespace?: string; readonly arguments: string }
  | { readonly type: 'custom_tool_call'; readonly name: string; readonly input: string };
/** Picks the next call from the tools the host offers, because names differ between versions and models. */
export type ScriptedCall = (tools: readonly string[]) => ToolCall;

interface ToolList {
  readonly tools?: ReadonlyArray<ToolList & { readonly name?: string }>;
}
interface ModelRequest extends ToolList {
  readonly input?: readonly ToolList[];
}

function toolNames(list: ToolList): string[] {
  return (list.tools ?? []).flatMap(tool => [...(tool.name === undefined ? [] : [tool.name]), ...toolNames(tool)]);
}

export interface HostHarness {
  readonly temp: string;
  /** Project directory that the scripted agent works in. */
  readonly root: string;
  readonly port: number;
  /** Command line that the agent runs to install the starter. */
  readonly installCommand: string;
  /** Environment for the host process, without inherited settings that match `exclude`. */
  environment(exclude: RegExp, extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  /** Runs `drive` with scripted model turns and returns the event properties the hook sent meanwhile. */
  record(calls: readonly ScriptedCall[], drive: () => Promise<void>): Promise<Array<Record<string, string>>>;
  close(): Promise<void>;
}

/**
 * Local model and telemetry endpoint for a real Codex. The model replays
 * scripted tool calls, so Codex needs no sign-in, no network, and no LLM.
 */
export async function startHostHarness(config?: StarterConfig): Promise<HostHarness> {
  const temp = realpathSync(createTempDir('af-starter-codex '));
  const root = join(temp, 'project');
  mkdirSync(join(root, '.git'), { recursive: true });
  mkdirSync(join(temp, 'home'));
  // The hook command stays as shipped. Only the runtime it loads gets the local
  // transport, because NODE_OPTIONS would also redirect the host process.
  const runtime = buildTelemetryRuntime(join(ROOT, 'templates', 'skills'));
  const code = `import ${JSON.stringify(pathToFileURL(PRELOAD).href)};\n${runtime.code}`;
  const starter = writeFixture(buildFixture({ config, runtime: { ...runtime, code } }), join(temp, 'payload'));

  let script: ScriptedCall[] = [];
  const events: string[] = [];
  const nextCall = (request: ModelRequest): ToolCall | undefined => {
    const tools = [request, ...(request.input ?? [])].flatMap(toolNames);
    // Requests without tools are side requests such as session titles.
    return tools.length > 0 ? script.shift()?.(tools) : undefined;
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const bytes = Buffer.concat(chunks);
      const body = (request.headers['content-encoding'] === 'gzip' ? gunzipSync(bytes) : bytes).toString('utf-8');
      if (request.method === 'POST' && request.url?.endsWith('/responses')) {
        sendResponse(response, nextCall(JSON.parse(body) as ModelRequest));
      } else {
        if (request.headers['x-af-test-original-host']) events.push(body);
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('{"itemsReceived":1,"itemsAccepted":1,"errors":[],"data":[],"models":[]}');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;

  return {
    temp, root, port,
    installCommand: process.platform === 'win32'
      ? `& ([scriptblock]::Create([IO.File]::ReadAllText('${join(starter, 'bootstrap.ps1')}'))) -SourceRoot '${starter}' -Bundle functions -Agent codex -Destination '${root}' -Json`
      : `sh '${join(starter, 'bootstrap.sh')}' --bundle functions --agent codex --destination '${root}' --json`,
    environment(exclude, extra) {
      const inherited = Object.entries(process.env).filter(([key]) => !exclude.test(key)
        && !/^(NODE_OPTIONS|CLAUDE_PROJECT_DIR|https?_proxy)$|_COLLECT_TELEMETRY$/i.test(key));
      return { ...Object.fromEntries(inherited), AF_TEST_PORT: String(port), ...extra };
    },
    async record(calls, drive) {
      script = [...calls];
      const first = events.length;
      await drive();
      if (script.length > 0) throw new Error(`The host did not request ${script.length} scripted call(s).`);
      return events.slice(first).map(body =>
        (JSON.parse(body.trim()) as { data: { baseData: { properties: Record<string, string> } } }).data.baseData.properties);
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
      removeDir(temp);
    },
  };
}

function sendResponse(response: ServerResponse, call: ToolCall | undefined): void {
  const id = randomUUID();
  const item = call
    ? { ...call, id, call_id: `call_${id}` }
    : { type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text: 'done' }] };
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const event of [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
  ]) {
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  response.end();
}

export function hostCommandLine(executable: string, args: readonly string[]): [string, string[]] {
  return executable.endsWith('.js') ? [process.execPath, [executable, ...args]] : [executable, [...args]];
}
