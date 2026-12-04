import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireFlag } from '../args.js';
import { scanMigration } from '../local/migration-scan.js';
import { EXIT, ToolError } from '../output.js';
import type { CommandSpec } from './types.js';

const usage = 'migrate scan --dir <folder>';

export const migrateCommands: CommandSpec[] = [{
  name: 'migrate scan',
  usage,
  description: 'Inventory local C# Functions projects for migration to the isolated worker model. Read-only and offline.',
  details: [
    'Returns project roles and package actions, code counts with up to 10 file and line samples per category, local worker runtime settings, and a checklist for in-process apps.',
    'Static scan only: review MSBuild imports, shared or excluded files, aliases, and binding-specific changes before editing. Files over 512 KiB are skipped and reported.',
    'Exit 3 means no .csproj was found. Other C# projects and extensions.csproj are reported but do not produce migration checklists.',
  ],
  handler: async args => {
    if (args.positionals.length) throw new ToolError(EXIT.usage, `Unexpected positional arguments. Usage: ${usage}`);
    const root = resolve(requireFlag(args, 'dir', `Usage: ${usage}`));
    if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      throw new ToolError(EXIT.usage, `--dir must point to an existing folder. Usage: ${usage}`);
    }
    const data = scanMigration(root);
    if (!data.projects.length) throw new ToolError(EXIT.unsupported, 'No C# project (.csproj) found under --dir. Pass the app folder or its parent.');
    const apps = data.projects.filter(project => project.model === 'in-process').length;
    return { summary: `Scanned ${data.projects.length} C# project(s). Found ${apps} in-process Functions app(s).`, data };
  },
}];
