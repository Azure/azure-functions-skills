import { parseArgs } from './args.js';
import { templatesCommands } from './commands/templates.js';
import type { ToolContext } from './commands/types.js';
import { EXIT, ToolError, errorEnvelope, successEnvelope, type ExitCode } from './output.js';

interface CliResult {
  exitCode: ExitCode;
  output: unknown;
}

export async function runCli(argv: readonly string[], context: ToolContext): Promise<CliResult> {
  let command = 'help';
  try {
    const args = parseArgs(argv);
    const [name = 'help', ...rest] = args.positionals;
    command = name;
    if (name === 'help') {
      return {
        exitCode: EXIT.ok,
        output: successEnvelope(name, {
          summary: 'templates: list and download official Azure Functions project templates. Output is JSON. Run `<command> --help` for options.',
          data: templatesCommands.map(({ usage, description }) => ({ usage, description })),
        }),
      };
    }
    const spec = templatesCommands.find(candidate => candidate.name === name);
    if (!spec) {
      throw new ToolError(EXIT.unsupported, `"${name}" is not a templates command. Run \`help\` for available commands.`);
    }
    if (args.flags.get('help') === true) {
      return {
        exitCode: EXIT.ok,
        output: successEnvelope(name, {
          summary: spec.description,
          data: { usage: spec.usage, details: spec.details, commonFlags: '[--lean] [--help]' },
        }),
      };
    }
    const allowed = new Set(['lean', 'help', ...[...spec.usage.matchAll(/--([a-z][a-z0-9-]*)/g)].map(match => match[1])]);
    const unknown = [...args.flags.keys()].filter(flag => !allowed.has(flag));
    if (unknown.length) {
      throw new ToolError(EXIT.usage, `Unknown flag for ${name}: ${unknown.map(flag => `--${flag}`).join(', ')}. Usage: ${spec.usage}`);
    }
    const result = await spec.handler({ ...args, positionals: rest }, context);
    return { exitCode: EXIT.ok, output: args.flags.get('lean') === true ? result.data ?? null : successEnvelope(name, result) };
  } catch (error) {
    if (error instanceof ToolError) {
      return { exitCode: error.exitCode, output: errorEnvelope(command, error.exitCode, error.message, error.options) };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { exitCode: EXIT.failed, output: errorEnvelope(command, EXIT.failed, `Unexpected failure: ${message}`) };
  }
}
