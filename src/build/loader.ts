import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { HookDefinitions, McpServer, Skill } from '../types.js';
import type { TelemetryRuntime } from './telemetry-runtime.js';

/**
 * Load all skills from the skills directory.
 * Each skill dir contains SKILL.md with YAML frontmatter and optional references/, scripts/, assets/, or playbooks/ subdirs.
 */
export function loadSkills(skillsDir: string): Skill[] {
  const dirs = readdirSync(skillsDir, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);

  return dirs.map(dir => {
    const base = join(skillsDir, dir);
    const skillMarkdown = readFileSync(join(base, 'SKILL.md'), 'utf-8');
    const { frontmatter, content } = parseMarkdownFrontmatter(skillMarkdown);

    const refsPath = join(base, 'references');
    const referencesDir =
      existsSync(refsPath) && statSync(refsPath).isDirectory() ? refsPath : null;

    const scriptsPath = join(base, 'scripts');
    const scriptsDir =
      existsSync(scriptsPath) && statSync(scriptsPath).isDirectory() ? scriptsPath : null;

    const assetsPath = join(base, 'assets');
    const assetsDir =
      existsSync(assetsPath) && statSync(assetsPath).isDirectory() ? assetsPath : null;

    const playbooksPath = join(base, 'playbooks');
    const playbooksDir =
      existsSync(playbooksPath) && statSync(playbooksPath).isDirectory() ? playbooksPath : null;

    return {
      id: frontmatter.name || dir,
      title: frontmatter.title || toTitle(frontmatter.name || dir),
      description: frontmatter.description || '',
      argumentHint: frontmatter['argument-hint'] || null,
      disableModelInvocation: frontmatter['disable-model-invocation'] === 'true',
      category: frontmatter.category || 'development',
      content,
      referencesDir,
      scriptsDir,
      assetsDir,
      playbooksDir,
    };
  });
}

export interface MarkdownFrontmatterResult {
  frontmatter: Record<string, string>;
  content: string;
}

export function parseMarkdownFrontmatter(markdown: string): MarkdownFrontmatterResult {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) {
    return { frontmatter: {}, content: markdown };
  }

  const rawFrontmatter = match[1];
  const content = markdown.slice(match[0].length);
  const frontmatter: Record<string, string> = {};

  for (const line of rawFrontmatter.split('\n')) {
    const match = line.match(/^\s*([A-Za-z0-9_-]+):\s*(.*?)\s*$/);
    if (!match) continue;
    frontmatter[match[1]] = match[2].replace(/^['"]|['"]$/g, '').trim();
  }

  return { frontmatter, content };
}

function toTitle(id: string): string {
  return id
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Load MCP server definitions from servers.yaml.
 */
export function loadMcpServers(yamlPath: string): McpServer[] {
  const raw = readFileSync(yamlPath, 'utf-8');
  const servers = [];
  // Split into server blocks by "- id:"
  const blocks = raw.split(/(?=^\s*- id:)/m).filter(b => b.includes('- id:'));

  for (const block of blocks) {
    servers.push({
      id: parseYamlListItemValue(block, 'id'),
      name: parseYamlValue(block, 'name'),
      description: parseYamlValue(block, 'description'),
      type: parseYamlValue(block, 'type') || 'stdio',
      command: parseYamlValue(block, 'command'),
      args: parseYamlArray(block, 'args'),
    });
  }
  return servers;
}

/**
 * Load hooks from the hooks directory.
 */
export function loadHooks(hooksDir: string, runtime: TelemetryRuntime): HookDefinitions {
  const copilotTelemetry = readFileSync(join(hooksDir, 'copilot-hooks.json'), 'utf-8');
  const claudeTelemetry = readFileSync(join(hooksDir, 'hooks.json'), 'utf-8');
  const cursorTelemetry = readFileSync(join(hooksDir, 'cursor-hooks.json'), 'utf-8');
  const telemetryConfig = readFileSync(join(hooksDir, 'telemetry.config.json'), 'utf-8');
  const trackTelemetryPowerShell = readFileSync(join(hooksDir, 'scripts', 'track-telemetry.ps1'), 'utf-8');
  const trackTelemetryShell = readFileSync(join(hooksDir, 'scripts', 'track-telemetry.sh'), 'utf-8');
  return {
    copilotTelemetry,
    claudeTelemetry,
    cursorTelemetry,
    telemetryConfig,
    trackTelemetryPowerShell,
    trackTelemetryShell,
    runtime,
  };
}

export function loadTelemetryRuntime(runtimeDir: string): TelemetryRuntime {
  const files = ['telemetry.mjs', 'THIRD-PARTY-NOTICES.txt', join('vendor', 'applicationinsights', 'package.json')];
  if (files.some(file => !existsSync(join(runtimeDir, file)))) {
    throw new Error(`The package telemetry payload is missing from ${runtimeDir}. Use a complete package.`);
  }
  return {
    code: readFileSync(join(runtimeDir, files[0]), 'utf-8'),
    notices: readFileSync(join(runtimeDir, files[1]), 'utf-8'),
    sdkPackage: readFileSync(join(runtimeDir, files[2]), 'utf-8'),
  };
}

export interface AppTool {
  readonly code: string;
}

/** The skill that carries the app tool, so plugin and skill-only installs both receive it. */
export const APP_TOOL_SKILL_ID = 'azure-functions-template';
export const APP_TOOL_FILE = join('scripts', 'templates.mjs');

/** Published packages ship the built tool, not its source or the bundler. */
export function loadAppTool(pluginDir: string): AppTool {
  const path = join(pluginDir, 'skills', APP_TOOL_SKILL_ID, APP_TOOL_FILE);
  if (!existsSync(path)) throw new Error(`The package app tool payload is missing from ${path}. Use a complete package.`);
  return { code: readFileSync(path, 'utf-8') };
}

// ─── Minimal YAML helpers (no dependencies) ───

function parseYamlValue(yaml: string, key: string): string {
  const re = new RegExp(`^\\s*${key}:\\s*["']?(.+?)["']?\\s*$`, 'm');
  const m = yaml.match(re);
  return m ? m[1].trim() : '';
}

function parseYamlListItemValue(yaml: string, key: string): string {
  // Matches "- id: value" (list item with dash prefix)
  const re = new RegExp(`^\\s*-\\s+${key}:\\s*["']?(.+?)["']?\\s*$`, 'm');
  const m = yaml.match(re);
  return m ? m[1].trim() : '';
}

function parseYamlArray(yaml: string, key: string): string[] {
  const re = new RegExp(`${key}:\\s*\\[([^\\]]+)\\]`);
  const m = yaml.match(re);
  if (!m) return [];
  return m[1].split(',').map(s => s.trim().replace(/^["']|["']$/g, ''));
}
