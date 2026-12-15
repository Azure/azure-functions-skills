#!/usr/bin/env node

// src/tools/app/output.ts
var EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  unsupported: 3,
  precheck: 6
};
var STATUS_BY_EXIT = {
  0: "ok",
  1: "failed",
  2: "usage_error",
  3: "unsupported",
  6: "precheck_failed"
};
var ToolError = class extends Error {
  constructor(exitCode, message, options = {}) {
    super(message);
    this.exitCode = exitCode;
    this.options = options;
    this.name = "ToolError";
  }
  exitCode;
  options;
};
function successEnvelope(command, result2) {
  return {
    schemaVersion: 1,
    command,
    ok: true,
    status: "ok",
    summary: result2.summary,
    data: result2.data,
    findings: result2.findings ?? [],
    next: result2.next ?? []
  };
}
function errorEnvelope(command, exitCode, message, options = {}) {
  return {
    schemaVersion: 1,
    command,
    ok: false,
    status: STATUS_BY_EXIT[exitCode],
    summary: message,
    data: options.data,
    findings: options.findings ?? [],
    next: options.next ?? []
  };
}

// src/tools/app/args.ts
var BOOLEAN_FLAGS = /* @__PURE__ */ new Set(["all", "dry-run", "help", "lean", "stage"]);
function parseArgs(argv) {
  const positionals = [];
  const flags = /* @__PURE__ */ new Map();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!name) throw new ToolError(EXIT.usage, `Invalid flag "${arg}".`);
    if (eq !== -1) {
      flags.set(name, arg.slice(eq + 1));
    } else if (BOOLEAN_FLAGS.has(name) || i + 1 >= argv.length || argv[i + 1].startsWith("--")) {
      flags.set(name, true);
    } else {
      flags.set(name, argv[++i]);
    }
  }
  return { positionals, flags };
}
function stringFlag(args, name) {
  const value = args.flags.get(name);
  if (value === true) throw new ToolError(EXIT.usage, `Flag --${name} requires a value.`);
  return value;
}
function boolFlag(args, name) {
  const value = args.flags.get(name);
  return value === true || value === "true";
}

// src/tools/app/commands/templates.ts
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

// src/tools/app/tarball.ts
import { gunzipSync } from "node:zlib";
var BLOCK = 512;
var MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
var MAX_FILES = 5e3;
function readString(block, offset, length) {
  const slice = block.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString("utf-8");
}
function readOctal(block, offset, length) {
  const text = readString(block, offset, length).trim();
  return text ? parseInt(text, 8) : 0;
}
function paxPath(data) {
  let offset = 0;
  let path;
  while (offset < data.length) {
    const space = data.indexOf(32, offset);
    if (space === -1) break;
    const length = Number(data.subarray(offset, space).toString("utf-8"));
    if (!Number.isInteger(length) || length <= 0) break;
    const record = data.subarray(space + 1, offset + length - 1).toString("utf-8");
    const eq = record.indexOf("=");
    if (eq !== -1 && record.slice(0, eq) === "path") path = record.slice(eq + 1);
    offset += length;
  }
  return path;
}
function safeRelative(path) {
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (path.startsWith("/") || path.includes("\\") || /^[a-zA-Z]:/.test(path) || parts.some((part) => part === "..")) {
    throw new Error(`Unsafe path in template archive: ${path}`);
  }
  return parts.join("/");
}
function extractTarGz(archive, folder) {
  const tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  const prefix = safeRelative(folder);
  const files = [];
  let offset = 0;
  let nextPath;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const size = readOctal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 48);
    const data = tar.subarray(offset + BLOCK, offset + BLOCK + size);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    if (type === "x") {
      nextPath = paxPath(data);
      continue;
    }
    if (type === "L") {
      nextPath = readString(data, 0, data.length);
      continue;
    }
    if (type === "g") continue;
    const ustarPrefix = readString(header, 345, 155);
    const name = nextPath ?? (ustarPrefix ? `${ustarPrefix}/${readString(header, 0, 100)}` : readString(header, 0, 100));
    nextPath = void 0;
    if (type !== "0" && type !== "7") continue;
    const withoutTop = name.split("/").slice(1).join("/");
    const relative2 = safeRelative(withoutTop);
    if (!relative2) continue;
    let path = relative2;
    if (prefix) {
      if (!relative2.startsWith(`${prefix}/`)) continue;
      path = relative2.slice(prefix.length + 1);
    }
    files.push({ path, content: Buffer.from(data) });
    if (files.length > MAX_FILES) throw new Error(`The template archive has more than ${MAX_FILES} files.`);
  }
  return files;
}

// src/tools/app/commands/templates.ts
var MANIFEST_SOURCES = [
  { name: "cdn", url: "https://cdn.functions.azure.com/public/templates-manifest/manifest.json" },
  { name: "github", url: "https://raw.githubusercontent.com/Azure/azure-functions-templates/dev/Functions.Templates/Template-Manifest/manifest.json" }
];
var HOSTED_SKILLS = "hosted-skills";
var LIST_LIMIT = 40;
var STAGE_ROOT = join(".azure-functions", "templates");
var IGNORED_ENTRIES = /* @__PURE__ */ new Set([".git", ".azure-functions"]);
var MANIFEST_LANGUAGES = {
  python: ["Python"],
  node: ["JavaScript", "TypeScript"],
  javascript: ["JavaScript"],
  typescript: ["TypeScript"],
  dotnet: ["CSharp"],
  java: ["Java"],
  go: ["Go"],
  powershell: ["PowerShell"]
};
var LANGUAGE_ALIASES = /* @__PURE__ */ new Map([
  ["js", "node"],
  ["ts", "node"],
  ["nodejs", "node"],
  ["csharp", "dotnet"],
  ["c#", "dotnet"],
  ["dotnet-isolated", "dotnet"],
  ["py", "python"],
  ["golang", "go"],
  ["pwsh", "powershell"]
]);
var PLACEHOLDERS = {
  Python: ["pythonVersion"],
  JavaScript: ["nodeVersion"],
  TypeScript: ["nodeVersion"],
  Java: ["javaVersion"],
  CSharp: ["dotnetVersion"],
  PowerShell: ["powershellVersion"],
  Go: ["goVersion"]
};
async function fetchManifest(fetch2) {
  const failures = [];
  for (const source of MANIFEST_SOURCES) {
    try {
      const response = await fetch2(source.url, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(2e4) });
      if (response.status !== 200) {
        failures.push(`${source.name}: HTTP ${response.status}`);
        continue;
      }
      const body = JSON.parse(await response.text());
      if (!Array.isArray(body.templates)) {
        failures.push(`${source.name}: no templates array`);
        continue;
      }
      return { version: String(body.version ?? "unknown"), source: source.name, runtimeVersions: body.runtimeVersions ?? {}, templates: body.templates };
    } catch (error) {
      failures.push(`${source.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new ToolError(EXIT.precheck, "Could not download the Azure Functions template manifest.", {
    data: failures,
    next: ["Check network access to cdn.functions.azure.com or raw.githubusercontent.com, then retry."]
  });
}
function manifestLanguages(raw) {
  const lower = raw.toLowerCase();
  const key = LANGUAGE_ALIASES.get(lower) ?? lower;
  if (!Object.hasOwn(MANIFEST_LANGUAGES, key)) throw new ToolError(EXIT.usage, `Unknown --lang "${raw}". Use python, node, typescript, javascript, dotnet, java, go, or powershell.`);
  return MANIFEST_LANGUAGES[key];
}
function isHostedSkills(template) {
  return (template.categories ?? []).includes(HOSTED_SKILLS);
}
function searchable(template) {
  return [template.id, template.displayName, template.shortDescription, template.resource, ...template.tags ?? [], ...template.categories ?? []].filter(Boolean).join(" ").toLowerCase();
}
function byPriority(a, b) {
  return (a.priority ?? 99) - (b.priority ?? 99) || a.id.localeCompare(b.id);
}
function suggestions(templates, id) {
  const words = id.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return templates.map((template) => ({ id: template.id, score: words.filter((word) => template.id.toLowerCase().includes(word)).length })).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 5).map((entry) => entry.id);
}
function tarballUrl(template) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(template.repositoryUrl);
  if (!match) throw new ToolError(EXIT.unsupported, `Template ${template.id} is not hosted on github.com (${template.repositoryUrl}).`);
  const ref = (template.gitRef || "HEAD").split("/").map(encodeURIComponent).join("/");
  return `https://codeload.github.com/${match[1]}/${match[2]}/tar.gz/${ref}`;
}
async function download(fetch2, template) {
  const url = tarballUrl(template);
  const response = await fetch2(url, { method: "GET", headers: {}, signal: AbortSignal.timeout(12e4) });
  if (response.status !== 200) {
    throw new ToolError(EXIT.failed, `Downloading template ${template.id} failed (HTTP ${response.status}).`, { data: { url }, next: ["Retry once. If it still fails, check access to codeload.github.com."] });
  }
  try {
    return extractTarGz(Buffer.from(await response.arrayBuffer()), template.folderPath || ".");
  } catch (error) {
    throw new ToolError(EXIT.failed, `Template ${template.id} could not be unpacked: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function hasContent(dir) {
  return existsSync(dir) && readdirSync(dir).some((entry) => !IGNORED_ENTRIES.has(entry));
}
function fillPlaceholders(files, language, version) {
  if (!version) return files;
  const names = ["runtimeVersion", ...PLACEHOLDERS[language] ?? []];
  return files.map((file) => {
    if (file.content.includes(0)) return file;
    const text = file.content.toString("utf-8");
    const filled = names.reduce((current, name) => current.split(`{{${name}}}`).join(version), text);
    return filled === text ? file : { ...file, content: Buffer.from(filled, "utf-8") };
  });
}
function writeAll(target, files) {
  for (const file of files) {
    const path = resolve(target, file.path);
    if (!path.startsWith(target + sep)) throw new ToolError(EXIT.failed, `Refusing to write outside ${target}: ${file.path}`);
    if (existsSync(path)) throw new ToolError(EXIT.precheck, `${relative(target, path)} already exists; nothing was overwritten.`);
  }
  for (const file of files) {
    const path = resolve(target, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content, { flag: "wx" });
  }
}
var templatesCommands = [
  {
    name: "list",
    usage: "list [--lang python|node|typescript|javascript|dotnet|java|go|powershell] [--resource http|timer|blob|queue|...] [--iac bicep|terraform] [--search <words>] [--all]",
    description: "List official Azure Functions project templates from the template manifest. Pick an id here; never guess one.",
    details: [
      "Rows: id, displayName, language, resource, iac, summary. Sorted by manifest priority; the first row per filter is the recommended starter.",
      "data.runtimeVersions shows supported, preview, deprecated, and default language versions for Azure Functions.",
      `Hosted Skills templates are hidden; use the Hosted Skills skill for them. Shows ${LIST_LIMIT} rows unless --all.`
    ],
    handler: async (args, context) => {
      const manifest = await fetchManifest(context.fetch);
      const lang = stringFlag(args, "lang");
      const languages = lang ? manifestLanguages(lang) : void 0;
      const resource = stringFlag(args, "resource")?.toLowerCase();
      const iac = stringFlag(args, "iac")?.toLowerCase();
      const words = (stringFlag(args, "search") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const matches = manifest.templates.filter((template) => (!languages || languages.includes(template.language)) && (!resource || template.resource?.toLowerCase() === resource) && (!iac || template.iac?.toLowerCase() === iac) && words.every((word) => searchable(template).includes(word)));
      const hidden = matches.filter(isHostedSkills).length;
      const visible = matches.filter((template) => !isHostedSkills(template)).sort(byPriority);
      const shown = boolFlag(args, "all") ? visible : visible.slice(0, LIST_LIMIT);
      const findings = [];
      if (hidden) findings.push({ severity: "info", code: "HostedSkillsTemplatesHidden", message: `${hidden} Hosted Skills template(s) hidden; use the Hosted Skills skill for those.` });
      if (shown.length < visible.length) findings.push({ severity: "info", code: "Truncated", message: `Showing ${shown.length} of ${visible.length}; narrow with --lang, --resource, or --search, or pass --all.` });
      const runtimeVersions = Object.fromEntries(Object.entries(manifest.runtimeVersions).filter(([name]) => !languages || languages.includes(name)));
      return {
        summary: `${visible.length} template(s) match (manifest ${manifest.version}).`,
        data: {
          manifest: { version: manifest.version, source: manifest.source },
          runtimeVersions,
          templates: shown.map((template) => ({
            id: template.id,
            displayName: template.displayName,
            language: template.language,
            resource: template.resource,
            iac: template.iac,
            summary: template.shortDescription
          }))
        },
        findings,
        next: visible.length ? ["Run `get <id> --dir <folder>` with an id from this list."] : ["Broaden the filters, or run `list` without --search."]
      };
    }
  },
  {
    name: "get",
    usage: "get <id> [--dir .] [--stage] [--runtime-version <v>] [--dry-run]",
    description: "Download a template. Writes a new project into an empty --dir; otherwise stages it under .azure-functions/templates/<id> for you to merge.",
    details: [
      "Downloads the pinned gitRef from GitHub in one request (no API rate limit) and keeps only the template folder.",
      "Never overwrites files. --stage forces staging even into an empty folder.",
      "Fills {{runtimeVersion}} and language placeholders such as {{pythonVersion}} with --runtime-version or the manifest default.",
      "A staged copy includes .template.json with the source; merge only the function code and settings you need."
    ],
    handler: async (args, context) => {
      const id = args.positionals[0];
      if (!id) throw new ToolError(EXIT.usage, "Missing template id. Run `list` to find one.");
      const dir = resolve(stringFlag(args, "dir") ?? process.cwd());
      const manifest = await fetchManifest(context.fetch);
      const template = manifest.templates.find((entry) => entry.id === id);
      if (!template) {
        throw new ToolError(EXIT.usage, `Unknown template "${id}". Use an id from \`list\`.`, { data: suggestions(manifest.templates, id) });
      }
      const staged = boolFlag(args, "stage") || hasContent(dir);
      const target = staged ? join(dir, STAGE_ROOT, template.id) : dir;
      if (staged && existsSync(target)) {
        throw new ToolError(EXIT.precheck, `${relative(dir, target)} already exists from an earlier run.`, { next: [`Merge from that copy, or delete ${target} and rerun.`] });
      }
      const findings = [];
      const versions = manifest.runtimeVersions[template.language] ?? {};
      const runtimeVersion = stringFlag(args, "runtime-version") ?? versions.default;
      if (runtimeVersion && versions.deprecated?.includes(runtimeVersion)) {
        findings.push({ severity: "warning", code: "RuntimeVersionDeprecated", message: `${template.language} ${runtimeVersion} is deprecated on Azure Functions.`, fix: `Use ${versions.default ?? "a supported version"}.` });
      } else if (runtimeVersion && versions.preview?.includes(runtimeVersion)) {
        findings.push({ severity: "warning", code: "RuntimeVersionPreview", message: `${template.language} ${runtimeVersion} is in preview on Azure Functions.` });
      } else if (runtimeVersion && versions.supported && !versions.supported.includes(runtimeVersion)) {
        findings.push({ severity: "warning", code: "RuntimeVersionUnknown", message: `${template.language} ${runtimeVersion} is not in the manifest's supported list (${versions.supported.join(", ")}).` });
      }
      const files = fillPlaceholders(await download(context.fetch, template), template.language, runtimeVersion);
      if (!files.length) throw new ToolError(EXIT.failed, `Template ${template.id} has no files under "${template.folderPath}".`);
      const dryRun = boolFlag(args, "dry-run");
      if (!dryRun) {
        mkdirSync(target, { recursive: true });
        writeAll(resolve(target), files);
        if (staged) {
          const source = { id: template.id, repositoryUrl: template.repositoryUrl, gitRef: template.gitRef, folderPath: template.folderPath, manifestVersion: manifest.version, fetchedAt: context.now().toISOString() };
          writeFileSync(join(target, ".template.json"), `${JSON.stringify(source, null, 2)}
`);
        }
      }
      const paths = files.map((file) => file.path).sort();
      const mode = staged ? "staged" : "new";
      return {
        summary: `${dryRun ? "Would write" : "Wrote"} ${files.length} file(s) from ${template.id} to ${target} (${mode}).`,
        data: {
          mode,
          dir: target,
          dryRun,
          files: files.length,
          runtimeVersion,
          template: { id: template.id, language: template.language, repositoryUrl: template.repositoryUrl, gitRef: template.gitRef, folderPath: template.folderPath || "." },
          paths: paths.slice(0, 60)
        },
        findings,
        next: staged ? [`Merge only the function code, settings, and dependencies you need from ${target}.`] : ["Review the template files, then build and run the app locally."]
      };
    }
  }
];

// src/tools/app/cli.ts
async function runCli(argv, context) {
  let command = "help";
  try {
    const args = parseArgs(argv);
    const [name = "help", ...rest] = args.positionals;
    command = name;
    if (name === "help") {
      return {
        exitCode: EXIT.ok,
        output: successEnvelope(name, {
          summary: "templates: list and download official Azure Functions project templates. Output is JSON. Run `<command> --help` for options.",
          data: templatesCommands.map(({ usage, description }) => ({ usage, description }))
        })
      };
    }
    const spec = templatesCommands.find((candidate) => candidate.name === name);
    if (!spec) {
      throw new ToolError(EXIT.unsupported, `"${name}" is not a templates command. Run \`help\` for available commands.`);
    }
    if (args.flags.get("help") === true) {
      return {
        exitCode: EXIT.ok,
        output: successEnvelope(name, {
          summary: spec.description,
          data: { usage: spec.usage, details: spec.details, commonFlags: "[--lean] [--help]" }
        })
      };
    }
    const allowed = /* @__PURE__ */ new Set(["lean", "help", ...[...spec.usage.matchAll(/--([a-z][a-z0-9-]*)/g)].map((match) => match[1])]);
    const unknown = [...args.flags.keys()].filter((flag) => !allowed.has(flag));
    if (unknown.length) {
      throw new ToolError(EXIT.usage, `Unknown flag for ${name}: ${unknown.map((flag) => `--${flag}`).join(", ")}. Usage: ${spec.usage}`);
    }
    const result2 = await spec.handler({ ...args, positionals: rest }, context);
    return { exitCode: EXIT.ok, output: args.flags.get("lean") === true ? result2.data ?? null : successEnvelope(name, result2) };
  } catch (error) {
    if (error instanceof ToolError) {
      return { exitCode: error.exitCode, output: errorEnvelope(command, error.exitCode, error.message, error.options) };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { exitCode: EXIT.failed, output: errorEnvelope(command, EXIT.failed, `Unexpected failure: ${message}`) };
  }
}

// src/tools/app/main.ts
if (typeof fetch !== "function") {
  const envelope = errorEnvelope("startup", EXIT.unsupported, `Node.js ${process.version} has no fetch; run this script with Node.js 18 or later.`);
  process.stdout.write(`${JSON.stringify(envelope, null, 2)}
`);
  process.exit(EXIT.unsupported);
}
var result = await runCli(process.argv.slice(2), { fetch, now: () => /* @__PURE__ */ new Date() });
process.stdout.write(`${JSON.stringify(result.output, null, 2)}
`);
process.exitCode = result.exitCode;
