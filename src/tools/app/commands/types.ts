import type { ParsedArgs } from '../args.js';
import type { CommandResult } from '../output.js';

type FetchLike = (url: string, init: RequestInit) => Promise<Pick<Response, 'status' | 'text' | 'arrayBuffer'>>;

export interface ToolContext {
  fetch: FetchLike;
  now: () => Date;
}

export interface CommandSpec {
  name: string;
  usage: string;
  description: string;
  details: string[];
  handler: (args: ParsedArgs, context: ToolContext) => Promise<CommandResult>;
}
