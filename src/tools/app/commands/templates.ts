import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { boolFlag, stringFlag } from '../args.js';
import type { FetchLike } from '../azure.js';
import { EXIT, ToolError, type Finding } from '../output.js';
import { normalizeLanguage } from '../project.js';
import { extractTarGz, type ArchiveFile } from '../tarball.js';
import type { CommandSpec } from './types.js';

const MANIFEST_SOURCES = [
  { name: 'cdn', url: 'https://cdn.functions.azure.com/public/templates-manifest/manifest.json' },
  { name: 'github', url: 'https://raw.githubusercontent.com/Azure/azure-functions-templates/dev/Functions.Templates/Template-Manifest/manifest.json' },
] as const;
const HOSTED_SKILLS = 'hosted-skills';
const LIST_LIMIT = 40;
const STAGE_ROOT = join('.azure-functions', 'templates');
/** Folders that do not make a folder count as an existing project. */
const IGNORED_ENTRIES = new Set(['.git', '.azure-functions']);

const MANIFEST_LANGUAGES: Record<string, readonly string[]> = {
  python: ['Python'],
  node: ['JavaScript', 'TypeScript'],
  javascript: ['JavaScript'],
  typescript: ['TypeScript'],
  dotnet: ['CSharp'],
  java: ['Java'],
  go: ['Go'],
  powershell: ['PowerShell'],
};

const PLACEHOLDERS: Record<string, readonly string[]> = {
  Python: ['pythonVersion'],
  JavaScript: ['nodeVersion'],
  TypeScript: ['nodeVersion'],
  Java: ['javaVersion'],
  CSharp: ['dotnetVersion'],
  PowerShell: ['powershellVersion'],
  Go: ['goVersion'],
};

interface RuntimeVersions {
  supported?: string[];
  preview?: string[];
  deprecated?: string[];
  default?: string;
}

interface Template {
  id: string;
  displayName?: string;
  shortDescription?: string;
  language: string;
  resource?: string;
  iac?: string;
  priority?: number;
  categories?: string[];
  tags?: string[];
  repositoryUrl: string;
  folderPath?: string;
  gitRef?: string;
}

interface Manifest {
  version: string;
  source: string;
  runtimeVersions: Record<string, RuntimeVersions>;
  templates: Template[];
}

async function fetchManifest(fetch: FetchLike): Promise<Manifest> {
  const failures: string[] = [];
  for (const source of MANIFEST_SOURCES) {
    try {
      const response = await fetch(source.url, { method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      if (response.status !== 200) {
        failures.push(`${source.name}: HTTP ${response.status}`);
        continue;
      }
      const body = JSON.parse(await response.text()) as Partial<Manifest>;
      if (!Array.isArray(body.templates)) {
        failures.push(`${source.name}: no templates array`);
        continue;
      }
      return { version: String(body.version ?? 'unknown'), source: source.name, runtimeVersions: body.runtimeVersions ?? {}, templates: body.templates };
    } catch (error) {
      failures.push(`${source.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new ToolError(EXIT.precheck, 'Could not download the Azure Functions template manifest.', {
    data: failures,
    next: ['Check network access to cdn.functions.azure.com or raw.githubusercontent.com, then retry.'],
  });
}

function manifestLanguages(raw: string): readonly string[] {
  const key = raw.toLowerCase();
  const languages = MANIFEST_LANGUAGES[key] ?? MANIFEST_LANGUAGES[normalizeLanguage(raw) ?? ''];
  if (!languages) throw new ToolError(EXIT.usage, `Unknown --lang "${raw}". Use python, node, typescript, javascript, dotnet, java, go, or powershell.`);
  return languages;
}

function isHostedSkills(template: Template): boolean {
  return (template.categories ?? []).includes(HOSTED_SKILLS);
}

function searchable(template: Template): string {
  return [template.id, template.displayName, template.shortDescription, template.resource, ...(template.tags ?? []), ...(template.categories ?? [])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function byPriority(a: Template, b: Template): number {
  return (a.priority ?? 99) - (b.priority ?? 99) || a.id.localeCompare(b.id);
}

function suggestions(templates: readonly Template[], id: string): string[] {
  const words = id.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return templates
    .map(template => ({ id: template.id, score: words.filter(word => template.id.toLowerCase().includes(word)).length }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 5)
    .map(entry => entry.id);
}

function tarballUrl(template: Template): string {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(template.repositoryUrl);
  if (!match) throw new ToolError(EXIT.unsupported, `Template ${template.id} is not hosted on github.com (${template.repositoryUrl}).`);
  const ref = (template.gitRef || 'HEAD').split('/').map(encodeURIComponent).join('/');
  return `https://codeload.github.com/${match[1]}/${match[2]}/tar.gz/${ref}`;
}

async function download(fetch: FetchLike, template: Template): Promise<ArchiveFile[]> {
  const url = tarballUrl(template);
  const response = await fetch(url, { method: 'GET', headers: {}, signal: AbortSignal.timeout(120_000) });
  if (response.status !== 200 || !response.arrayBuffer) {
    throw new ToolError(EXIT.failed, `Downloading template ${template.id} failed (HTTP ${response.status}).`, { data: { url }, next: ['Retry once. If it still fails, check access to codeload.github.com.'] });
  }
  try {
    return extractTarGz(Buffer.from(await response.arrayBuffer()), template.folderPath || '.');
  } catch (error) {
    throw new ToolError(EXIT.failed, `Template ${template.id} could not be unpacked: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function hasContent(dir: string): boolean {
  return existsSync(dir) && readdirSync(dir).some(entry => !IGNORED_ENTRIES.has(entry));
}

function fillPlaceholders(files: ArchiveFile[], language: string, version: string | undefined): ArchiveFile[] {
  if (!version) return files;
  const names = ['runtimeVersion', ...(PLACEHOLDERS[language] ?? [])];
  return files.map(file => {
    if (file.content.includes(0)) return file;
    const text = file.content.toString('utf-8');
    const filled = names.reduce((current, name) => current.split(`{{${name}}}`).join(version), text);
    return filled === text ? file : { ...file, content: Buffer.from(filled, 'utf-8') };
  });
}

function writeAll(target: string, files: readonly ArchiveFile[]): void {
  for (const file of files) {
    const path = resolve(target, file.path);
    if (!path.startsWith(target + sep)) throw new ToolError(EXIT.failed, `Refusing to write outside ${target}: ${file.path}`);
    if (existsSync(path)) throw new ToolError(EXIT.precheck, `${relative(target, path)} already exists; nothing was overwritten.`);
  }
  for (const file of files) {
    const path = resolve(target, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content, { flag: 'wx' });
  }
}

export const templatesCommands: CommandSpec[] = [
  {
    name: 'templates list',
    usage: 'templates list [--lang python|node|typescript|dotnet|java|go|powershell] [--resource http|timer|blob|queue|...] [--iac bicep|terraform] [--search <words>] [--all]',
    description: 'List official Azure Functions project templates from the template manifest. Pick an id here; never guess one.',
    details: [
      'Rows: id, displayName, language, resource, iac, summary. Sorted by manifest priority; the first row per filter is the recommended starter.',
      'data.runtimeVersions shows supported, preview, deprecated, and default language versions for Azure Functions.',
      `Hosted Skills templates are hidden; use the Hosted Skills skill for them. Shows ${LIST_LIMIT} rows unless --all.`,
    ],
    handler: async (args, context) => {
      const manifest = await fetchManifest(context.fetch);
      const lang = stringFlag(args, 'lang');
      const languages = lang ? manifestLanguages(lang) : undefined;
      const resource = stringFlag(args, 'resource')?.toLowerCase();
      const iac = stringFlag(args, 'iac')?.toLowerCase();
      const words = (stringFlag(args, 'search') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const matches = manifest.templates.filter(template =>
        (!languages || languages.includes(template.language)) &&
        (!resource || template.resource?.toLowerCase() === resource) &&
        (!iac || template.iac?.toLowerCase() === iac) &&
        words.every(word => searchable(template).includes(word)));
      const hidden = matches.filter(isHostedSkills).length;
      const visible = matches.filter(template => !isHostedSkills(template)).sort(byPriority);
      const shown = boolFlag(args, 'all') ? visible : visible.slice(0, LIST_LIMIT);
      const findings: Finding[] = [];
      if (hidden) findings.push({ severity: 'info', code: 'HostedSkillsTemplatesHidden', message: `${hidden} Hosted Skills template(s) hidden; use the Hosted Skills skill for those.` });
      if (shown.length < visible.length) findings.push({ severity: 'info', code: 'Truncated', message: `Showing ${shown.length} of ${visible.length}; narrow with --lang, --resource, or --search, or pass --all.` });
      const runtimeVersions = Object.fromEntries(Object.entries(manifest.runtimeVersions).filter(([name]) => !languages || languages.includes(name)));
      return {
        summary: `${visible.length} template(s) match (manifest ${manifest.version}).`,
        data: {
          manifest: { version: manifest.version, source: manifest.source },
          runtimeVersions,
          templates: shown.map(template => ({
            id: template.id,
            displayName: template.displayName,
            language: template.language,
            resource: template.resource,
            iac: template.iac,
            summary: template.shortDescription,
          })),
        },
        findings,
        next: visible.length ? ['Run `templates get <id> --dir <folder>` with an id from this list.'] : ['Broaden the filters, or run `templates list` without --search.'],
      };
    },
  },
  {
    name: 'templates get',
    usage: 'templates get <id> [--dir .] [--stage] [--runtime-version <v>] [--dry-run]',
    description: 'Download a template. Writes a new project into an empty --dir; otherwise stages it under .azure-functions/templates/<id> for you to merge.',
    details: [
      'Downloads the pinned gitRef from GitHub in one request (no API rate limit) and keeps only the template folder.',
      'Never overwrites files. --stage forces staging even into an empty folder.',
      'Fills {{runtimeVersion}} and language placeholders such as {{pythonVersion}} with --runtime-version or the manifest default.',
      'A staged copy includes .template.json with the source; merge only the function code and settings you need (see playbooks/create.md).',
    ],
    handler: async (args, context) => {
      const id = args.positionals[0];
      if (!id) throw new ToolError(EXIT.usage, 'Missing template id. Run `templates list` to find one.');
      const dir = resolve(stringFlag(args, 'dir') ?? process.cwd());
      const manifest = await fetchManifest(context.fetch);
      const template = manifest.templates.find(entry => entry.id === id);
      if (!template) {
        throw new ToolError(EXIT.usage, `Unknown template "${id}". Use an id from \`templates list\`.`, { data: suggestions(manifest.templates, id) });
      }
      const staged = boolFlag(args, 'stage') || hasContent(dir);
      const target = staged ? join(dir, STAGE_ROOT, template.id) : dir;
      if (staged && existsSync(target)) {
        throw new ToolError(EXIT.precheck, `${relative(dir, target)} already exists from an earlier run.`, { next: [`Merge from that copy, or delete ${target} and rerun.`] });
      }

      const findings: Finding[] = [];
      const versions = manifest.runtimeVersions[template.language] ?? {};
      const runtimeVersion = stringFlag(args, 'runtime-version') ?? versions.default;
      if (runtimeVersion && versions.deprecated?.includes(runtimeVersion)) {
        findings.push({ severity: 'warning', code: 'RuntimeVersionDeprecated', message: `${template.language} ${runtimeVersion} is deprecated on Azure Functions.`, fix: `Use ${versions.default ?? 'a supported version'}.` });
      } else if (runtimeVersion && versions.preview?.includes(runtimeVersion)) {
        findings.push({ severity: 'warning', code: 'RuntimeVersionPreview', message: `${template.language} ${runtimeVersion} is in preview on Azure Functions.` });
      } else if (runtimeVersion && versions.supported && !versions.supported.includes(runtimeVersion)) {
        findings.push({ severity: 'warning', code: 'RuntimeVersionUnknown', message: `${template.language} ${runtimeVersion} is not in the manifest's supported list (${versions.supported.join(', ')}).` });
      }

      const files = fillPlaceholders(await download(context.fetch, template), template.language, runtimeVersion);
      if (!files.length) throw new ToolError(EXIT.failed, `Template ${template.id} has no files under "${template.folderPath}".`);
      const dryRun = boolFlag(args, 'dry-run');
      if (!dryRun) {
        mkdirSync(target, { recursive: true });
        writeAll(resolve(target), files);
        if (staged) {
          const source = { id: template.id, repositoryUrl: template.repositoryUrl, gitRef: template.gitRef, folderPath: template.folderPath, manifestVersion: manifest.version, fetchedAt: context.now().toISOString() };
          writeFileSync(join(target, '.template.json'), `${JSON.stringify(source, null, 2)}\n`);
        }
      }
      const paths = files.map(file => file.path).sort();
      const mode = staged ? 'staged' : 'new';
      return {
        summary: `${dryRun ? 'Would write' : 'Wrote'} ${files.length} file(s) from ${template.id} to ${target} (${mode}).`,
        data: {
          mode,
          dir: target,
          dryRun,
          files: files.length,
          runtimeVersion,
          template: { id: template.id, language: template.language, repositoryUrl: template.repositoryUrl, gitRef: template.gitRef, folderPath: template.folderPath || '.' },
          paths: paths.slice(0, 60),
        },
        findings,
        next: staged
          ? [`Follow playbooks/create.md (existing project): copy only the needed function code, settings, and dependencies from ${target}; keep the project's programming model and infra.`]
          : [`Follow playbooks/create.md: run \`env check --dir "${dir}"\`, then build and run the app locally.`],
      };
    },
  },
];
