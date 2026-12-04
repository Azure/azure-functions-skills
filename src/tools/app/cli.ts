import { parseArgs } from './args.js';
import { runCommand, type CommandRunner } from './auth.js';
import { AzureClient, type AzureClientDeps } from './azure.js';
import { checkCommands } from './commands/check.js';
import { monitorCommands } from './commands/monitor.js';
import { deleteCommands } from './commands/delete.js';
import { deployCommands } from './commands/deploy.js';
import { docsCommands } from './commands/docs.js';
import { envCommands } from './commands/env.js';
import { infraCommands } from './commands/infra.js';
import { invokeCommands } from './commands/invoke.js';
import { localCommands } from './commands/local.js';
import { logStreamCommands } from './commands/logstream.js';
import { migrateCommands } from './commands/migrate.js';
import { networkCommands } from './commands/network.js';
import { opsCommands } from './commands/ops.js';
import { readCommands } from './commands/read.js';
import { restCommands } from './commands/rest.js';
import { settingsCommands } from './commands/settings.js';
import { slotsCommands } from './commands/slots.js';
import { templatesCommands } from './commands/templates.js';
import type { CommandSpec } from './commands/types.js';
import { createLocalDeps, type LocalDeps } from './local/exec.js';
import { EXIT, ToolError, errorEnvelope, successEnvelope, type CommandResult, type Envelope, type ExitCode } from './output.js';
import { scrubText } from './redact.js';

export const COMMANDS: readonly CommandSpec[] = [...envCommands, ...templatesCommands, ...localCommands, ...infraCommands, ...deployCommands, ...docsCommands, ...readCommands, ...checkCommands, ...migrateCommands, ...monitorCommands, ...logStreamCommands, ...invokeCommands, ...settingsCommands, ...opsCommands, ...deleteCommands, ...slotsCommands, ...networkCommands, ...restCommands];

export interface CliDeps extends AzureClientDeps {
  referencesDir: string;
  assetsDir: string;
  now: () => Date;
  readInput: (source: string) => Promise<string>;
  /** Defaults to running the real local CLI. */
  run?: CommandRunner;
  /** Defaults to `process.platform`. */
  platform?: string;
  /** Defaults to real processes and loopback HTTP. */
  local?: LocalDeps;
}

export interface CliResult {
  exitCode: ExitCode;
  /** JSON envelope, or only `data` with `--lean` on success. */
  output: unknown;
}

const BOOLEAN_FLAGS = new Set(['lean', 'help', 'approve', 'all', 'full', 'create-subnet', 'create-vnet', 'connection-string', 'sticky', 'stage', 'dry-run', 'start-azurite', 'keep-azurite', 'no-install', 'offline', 'delete-empty-plan']);
const FALLBACK = [
  'Fall back to REST now: `docs search <task>` then `docs get <id>` for a recipe, `api find <words>` for the operation, then `rest <METHOD> <path>`.',
  'Writes still need a plan and user approval. Never guess a URL.',
];

function help(): CommandResult {
  return {
    summary: 'functions: Azure Functions operations over Azure REST APIs. Output is JSON; exit codes: 0 ok, 2 usage, 3 unsupported (fall back to REST), 4 Azure error, 5 approval needed, 6 pre-check failed. Every --app command also takes --slot <name>, --resource-group, and --subscription. Run `<command> --help` for output fields and limits.',
    data: COMMANDS.map(command => ({ usage: command.usage, description: command.description })),
  };
}

function findCommand(positionals: readonly string[]): { spec: CommandSpec; rest: string[] } | undefined {
  for (const words of [2, 1]) {
    const name = positionals.slice(0, words).join(' ');
    const spec = COMMANDS.find(command => command.name === name);
    if (spec) return { spec, rest: positionals.slice(words) };
  }
  return undefined;
}

const GLOBAL_FLAGS = { lean: '[--lean]', help: '[--help]' };
const APP_FLAGS = { slot: '[--slot <name>]', 'resource-group': '[--resource-group <name>]', subscription: '[--subscription <id>]' };

function namedFlags(spec: CommandSpec): string[] {
  return [...spec.usage.matchAll(/--([a-z][a-z0-9-]*)/g)].map(match => match[1]);
}

function commonFlags(named: readonly string[]): Readonly<Record<string, string>> {
  return named.includes('app') ? { ...GLOBAL_FLAGS, ...APP_FLAGS } : GLOBAL_FLAGS;
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

function checkFlags(spec: CommandSpec, flags: ReadonlyMap<string, unknown>): void {
  const named = namedFlags(spec);
  const allowed = new Set([...Object.keys(commonFlags(named)), ...named]);
  const unknown = [...flags.keys()].filter(name => !allowed.has(name));
  if (!unknown.length) return;
  const hints = unknown.map(name => {
    const close = [...allowed].filter(candidate => candidate.startsWith(name) || name.startsWith(candidate) || distance(name, candidate) <= 2);
    return close.length ? `--${name} (did you mean --${close.join(' or --')}?)` : `--${name}`;
  });
  throw new ToolError(EXIT.usage, `Unknown flag for ${spec.name}: ${hints.join(', ')}. Usage: ${spec.usage}`);
}

export async function runCli(argv: readonly string[], deps: CliDeps): Promise<CliResult> {
  let commandName = argv.filter(arg => !arg.startsWith('--')).slice(0, 2).join(' ') || 'help';
  try {
    const args = parseArgs(argv, BOOLEAN_FLAGS);
    const lean = args.flags.get('lean') === true;
    if (args.positionals.length === 0 || args.positionals[0] === 'help') {
      return { exitCode: EXIT.ok, output: successEnvelope('help', help()) };
    }
    const match = findCommand(args.positionals);
    if (!match) {
      throw new ToolError(EXIT.unsupported, `"${args.positionals.slice(0, 2).join(' ')}" is not a functions command.`, {
        data: COMMANDS.map(command => command.name),
        next: FALLBACK,
      });
    }
    commandName = match.spec.name;
    if (args.flags.get('help') === true) {
      return {
        exitCode: EXIT.ok,
        output: successEnvelope(commandName, {
          summary: match.spec.description,
          data: { usage: match.spec.usage, details: match.spec.details, commonFlags: Object.values(commonFlags(namedFlags(match.spec))).join(' ') },
        }),
      };
    }
    checkFlags(match.spec, args.flags);
    const context = { client: new AzureClient(deps), run: deps.run ?? runCommand, platform: deps.platform ?? process.platform, local: deps.local ?? createLocalDeps(), referencesDir: deps.referencesDir, assetsDir: deps.assetsDir, now: deps.now, sleep: deps.sleep, fetch: deps.fetch, readInput: deps.readInput };
    const result = await match.spec.handler({ ...args, positionals: match.rest }, context);
    const envelope = successEnvelope(commandName, result);
    return { exitCode: EXIT.ok, output: lean ? envelope.data ?? null : envelope };
  } catch (error) {
    return { exitCode: exitCodeOf(error), output: toErrorEnvelope(commandName, error) };
  }
}

function exitCodeOf(error: unknown): ExitCode {
  return error instanceof ToolError ? error.exitCode : EXIT.failed;
}

function toErrorEnvelope(command: string, error: unknown): Envelope {
  if (error instanceof ToolError) {
    const next = error.options.next ?? (error.exitCode === EXIT.azure ? azureNext(command) : []);
    return errorEnvelope(command, error.exitCode, error.message, { ...error.options, next });
  }
  const message = error instanceof Error ? error.message : String(error);
  return errorEnvelope(command, EXIT.failed, `Unexpected failure: ${scrubText(message)}`, { next: FALLBACK });
}

function azureNext(command: string): string[] {
  return command.startsWith('docs') || command.startsWith('api')
    ? []
    : ['Follow the findings. For a read, you may retry once with `rest GET <path>`. Never resend a write until `changes` or a GET shows it did not apply.'];
}
