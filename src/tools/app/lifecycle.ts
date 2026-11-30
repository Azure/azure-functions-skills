import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from './output.js';
import { tryRead } from './commands/common.js';
import type { ToolContext } from './commands/types.js';

export const FUNCTION_APP_STACKS_API_VERSION = '2023-12-01';
export const LANGUAGES = ['dotnet', 'node', 'python', 'java', 'powershell'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Language versions get an eol-scheduled finding only this many days before the end date. */
export const LANGUAGE_WARNING_DAYS = 365;

const PUBLISHED_BASE = 'https://raw.githubusercontent.com/microsoft/azure-dev-tools/main/data/azure-functions';
const PUBLISHED_MAX_BYTES = 256 * 1024;

export interface VersionEntry {
  version: string;
  end: string | null;
  preview?: boolean;
}

export interface LifecycleData {
  schemaVersion: number;
  checkedOn: string;
  languageVersions: { source: string; versions: Partial<Record<Language, VersionEntry[]>> };
  programmingModels: Record<string, { title: string; end: string | null; source: string }>;
  hostVersions: Record<string, { end: string | null; source: string }>;
  extensionBundles: Record<string, { status: CheckStatus; source: string }>;
  hostingPlans: Record<string, { title: string; status?: 'legacy'; end: string | null; source: string; target: string; runtimeStop?: { hostVersion: string; end: string; source: string } }>;
}

export interface DeprecatedSetting {
  name: string;
  replacement: string | null;
  platformManaged?: boolean;
}

export interface RuleData {
  schemaVersion: number;
  checkedOn: string;
  extensionBundle: { source: string; id: string; range: string };
  deprecatedSettings: { source: string; settings: DeprecatedSetting[]; flexConsumption: DeprecatedSetting[] };
  applicationInsights: { source: string; connectionString: string; instrumentationKey: string };
  python: { source: string; functionsPackage: string; functionsPackageProviders?: string[]; deployExclusions: string[] };
  pythonWorkerPackage: { source: string; package: string; runtimePackage: string };
  go: { source: string; customHandlerSource?: string; workerModule: string; minimumVersion: string; workerRuntime: string };
  secretFiles: { source: string; files: string[] };
  deploymentMethod: { source: string; recommended: Record<string, string> };
}

/** Where each part of the data came from: the bundled snapshot date, the published copy, and the live API. */
export interface Provenance {
  snapshot: string;
  published: 'used' | 'older' | 'unavailable' | 'invalid' | 'skipped';
  rules: 'used' | 'older' | 'unavailable' | 'invalid' | 'skipped';
  live: 'used' | 'unavailable' | 'skipped';
}

export interface LoadedLifecycle {
  lifecycle: LifecycleData;
  rules: RuleData;
  provenance: Provenance;
}

export type CheckStatus = 'unsupported' | 'eol-scheduled' | 'deprecated' | 'problem' | 'recommended';

export interface Evidence {
  file?: string;
  line?: number;
  value?: string;
  property?: string;
}

/** A finding from a deterministic rule. `code` is a stable rule ID such as `language.python.3.9`. */
export interface CheckFinding extends Finding {
  status: CheckStatus;
  deadline: string | null;
  source: string | null;
  evidence: Evidence[];
}

const SEVERITY: Record<CheckStatus, Finding['severity']> = {
  unsupported: 'error',
  problem: 'error',
  'eol-scheduled': 'warning',
  deprecated: 'warning',
  recommended: 'info',
};

/** A rule ID: lowercase, at most 80 characters. */
export function ruleId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 80);
}

export function checkFinding(input: { code: string; status: CheckStatus; message: string; fix?: string; deadline?: string | null; source?: string | null; evidence?: Evidence[] }): CheckFinding {
  return {
    severity: SEVERITY[input.status],
    code: ruleId(input.code),
    status: input.status,
    message: input.message,
    fix: input.fix,
    deadline: input.deadline ?? null,
    source: input.source ?? null,
    evidence: input.evidence ?? [],
  };
}

const ORDER: Record<CheckStatus, number> = { unsupported: 0, problem: 1, 'eol-scheduled': 2, deprecated: 3, recommended: 4 };

/** Removes duplicate rule IDs (first wins) and sorts by status, then deadline, then ID. */
export function sortFindings(findings: readonly CheckFinding[]): CheckFinding[] {
  const unique = new Map<string, CheckFinding>();
  for (const finding of findings) if (!unique.has(finding.code)) unique.set(finding.code, finding);
  return [...unique.values()].sort((a, b) => ORDER[a.status] - ORDER[b.status] || (a.deadline ?? '9999').localeCompare(b.deadline ?? '9999') || a.code.localeCompare(b.code));
}

export function today(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** "unsupported" on or after the end date, "eol-scheduled" before it (within the window, when one is given), else null. */
export function deadlineStatus(end: string | null | undefined, day: string, warningDays?: number): 'unsupported' | 'eol-scheduled' | null {
  if (!end) return null;
  if (end <= day) return 'unsupported';
  if (warningDays !== undefined && end > addDays(day, warningDays)) return null;
  return 'eol-scheduled';
}

/**
 * Normalizes a runtime version to the key of the lifecycle table.
 * dotnet: net8.0 or netcoreapp3.1; node and java: the major version; python and powershell: major.minor.
 */
export function normalizeVersion(language: string, value: unknown): string | null {
  const raw = String(value ?? '').split('|').pop()?.trim().replace(/^[v~]/i, '') ?? '';
  if (!raw) return null;
  if (language === 'dotnet') {
    if (/^net(coreapp)?\d/i.test(raw)) return raw.toLowerCase();
    const [major, minor = '0'] = raw.split('.');
    const n = Number(major);
    if (!Number.isInteger(n)) return null;
    if (n >= 5) return `net${n}.${minor}`;
    return n >= 2 && n < 4 ? `netcoreapp${n}.${minor}` : null;
  }
  if (language === 'node') return /^\d+/.exec(raw)?.[0] ?? null;
  if (language === 'java') return raw.startsWith('1.') ? raw.split('.')[1] ?? null : /^\d+/.exec(raw)?.[0] ?? null;
  if (language === 'python' || language === 'powershell') return /^\d+(\.\d+)?/.exec(raw)?.[0] ?? null;
  return null;
}

interface StackSettings {
  runtimeVersion?: string;
  endOfLifeDate?: string;
  isPreview?: boolean;
}

interface StacksBody {
  value?: { name?: string; properties?: { majorVersions?: { minorVersions?: { stackSettings?: { linuxRuntimeSettings?: StackSettings; windowsRuntimeSettings?: StackSettings } }[] }[] } }[];
}

/** Converts a functionAppStacks response to versions per language. Keeps the earliest end date when operating systems differ. */
export function parseFunctionAppStacks(body: unknown): Partial<Record<Language, VersionEntry[]>> {
  const stacks = (body as StacksBody | undefined)?.value;
  if (!Array.isArray(stacks)) throw new TypeError('The functionAppStacks response has no value array.');
  const versions: Partial<Record<Language, VersionEntry[]>> = {};
  for (const stack of stacks) {
    const language = LANGUAGES.find(name => name === String(stack.name ?? '').toLowerCase());
    if (!language) continue;
    for (const major of stack.properties?.majorVersions ?? []) {
      for (const minor of major.minorVersions ?? []) {
        for (const settings of [minor.stackSettings?.linuxRuntimeSettings, minor.stackSettings?.windowsRuntimeSettings]) {
          const end = /^\d{4}-\d{2}-\d{2}/.exec(String(settings?.endOfLifeDate ?? ''))?.[0];
          const version = end ? normalizeVersion(language, settings?.runtimeVersion) : null;
          if (!end || !version) continue;
          const list = (versions[language] ??= []);
          const existing = list.find(entry => entry.version === version);
          if (!existing) list.push(settings?.isPreview ? { version, end, preview: true } : { version, end });
          else if (existing.end && end < existing.end) existing.end = end;
        }
      }
    }
  }
  if (!Object.keys(versions).length) throw new TypeError('The functionAppStacks response has no end-of-life dates.');
  return versions;
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Checks the fields the rules read by name, so a bad published copy falls back to the snapshot. */
function validLifecycle(data: unknown): data is LifecycleData {
  if (!isObject(data) || data.schemaVersion !== 1 || !isDate(data.checkedOn)) return false;
  const languages = data.languageVersions;
  if (!isObject(languages) || !isObject(languages.versions)) return false;
  for (const [language, list] of Object.entries(languages.versions)) {
    if (!LANGUAGES.includes(language as Language) || !Array.isArray(list)) return false;
    if (!list.every(item => isObject(item) && typeof item.version === 'string' && (item.end === null || isDate(item.end)))) return false;
  }
  const models = data.programmingModels;
  const hosts = data.hostVersions;
  const plans = data.hostingPlans;
  return isObject(models) && ['dotnet-in-process', 'node-v3', 'python-v1'].every(key => isObject(models[key]))
    && isObject(hosts) && isObject(hosts['~3'])
    && isObject(data.extensionBundles)
    && isObject(plans) && isObject(plans['linux-consumption']);
}

function validRules(data: unknown): data is RuleData {
  if (!isObject(data) || data.schemaVersion !== 1 || !isDate(data.checkedOn)) return false;
  return ['extensionBundle', 'deprecatedSettings', 'applicationInsights', 'python', 'pythonWorkerPackage', 'go', 'secretFiles', 'deploymentMethod'].every(key => isObject(data[key]));
}

function readSnapshot<T>(referencesDir: string, file: string): T {
  return JSON.parse(readFileSync(join(referencesDir, file), 'utf8').replace(/^\uFEFF/, '')) as T;
}

async function fetchPublished(context: ToolContext, file: string): Promise<unknown> {
  const url = process.env[file === 'lifecycle.json' ? 'AZURE_FUNCTIONS_LIFECYCLE_URL' : 'AZURE_FUNCTIONS_RULE_DATA_URL'] ?? `${PUBLISHED_BASE}/${file}`;
  if (!url.startsWith('https://')) return undefined;
  try {
    const response = await context.fetch(url, { method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (response.status !== 200) return undefined;
    const text = await response.text();
    return text.length > PUBLISHED_MAX_BYTES ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Picks the published copy over the snapshot only when it is valid and was checked later. */
function choose<T extends { checkedOn: string }>(snapshot: T, published: unknown, valid: (data: unknown) => data is T): { data: T; state: Provenance['published'] } {
  if (published === undefined) return { data: snapshot, state: 'unavailable' };
  if (!valid(published)) return { data: snapshot, state: 'invalid' };
  return published.checkedOn > snapshot.checkedOn ? { data: published, state: 'used' } : { data: snapshot, state: 'older' };
}

function mergeLive(lifecycle: LifecycleData, live: Partial<Record<Language, VersionEntry[]>>): LifecycleData {
  const versions: Partial<Record<Language, VersionEntry[]>> = {};
  for (const language of LANGUAGES) {
    const merged = new Map((lifecycle.languageVersions.versions[language] ?? []).map(entry => [entry.version, { ...entry }]));
    for (const entry of live[language] ?? []) merged.set(entry.version, { ...entry });
    if (merged.size) versions[language] = [...merged.values()];
  }
  return { ...lifecycle, languageVersions: { ...lifecycle.languageVersions, versions } };
}

/** Loads the snapshot, a newer published copy, and live language dates. `offline` uses only the snapshot. */
export async function loadLifecycle(context: ToolContext, offline: boolean): Promise<LoadedLifecycle> {
  const snapshotLifecycle = readSnapshot<LifecycleData>(context.referencesDir, 'lifecycle.json');
  const snapshotRules = readSnapshot<RuleData>(context.referencesDir, 'rule-data.json');
  if (offline) {
    return { lifecycle: snapshotLifecycle, rules: snapshotRules, provenance: { snapshot: snapshotLifecycle.checkedOn, published: 'skipped', rules: 'skipped', live: 'skipped' } };
  }
  const [publishedLifecycle, publishedRules, stacks] = await Promise.all([
    fetchPublished(context, 'lifecycle.json'),
    fetchPublished(context, 'rule-data.json'),
    tryRead(() => context.client.arm<unknown>('GET', '/providers/Microsoft.Web/functionAppStacks', FUNCTION_APP_STACKS_API_VERSION)),
  ]);
  const lifecycle = choose(snapshotLifecycle, publishedLifecycle, validLifecycle);
  const rules = choose(snapshotRules, publishedRules, validRules);
  let live: Partial<Record<Language, VersionEntry[]>> | undefined;
  try {
    live = stacks === undefined ? undefined : parseFunctionAppStacks(stacks);
  } catch {
    live = undefined;
  }
  return {
    lifecycle: live ? mergeLive(lifecycle.data, live) : lifecycle.data,
    rules: rules.data,
    provenance: { snapshot: snapshotLifecycle.checkedOn, published: lifecycle.state, rules: rules.state, live: live ? 'used' : 'unavailable' },
  };
}

export function languageEntry(lifecycle: LifecycleData, language: string, version: string): VersionEntry | undefined {
  return lifecycle.languageVersions.versions[language as Language]?.find(entry => entry.version === version);
}

const TITLES: Record<Language, (version: string) => string> = {
  dotnet: version => `.NET ${version.replace(/^net(coreapp)?/, '')}`,
  node: version => `Node.js ${version}`,
  python: version => `Python ${version}`,
  java: version => `Java ${version}`,
  powershell: version => `PowerShell ${version}`,
};

/** A finding when the language version is out of support or ends within the warning window. */
export function languageFinding(loaded: LoadedLifecycle, language: Language, version: string, day: string, evidence: Evidence[]): CheckFinding | undefined {
  const entry = languageEntry(loaded.lifecycle, language, version);
  const status = deadlineStatus(entry?.end, day, LANGUAGE_WARNING_DAYS);
  if (!entry || !status) return undefined;
  const title = TITLES[language](version);
  return checkFinding({
    code: `language.${language}.${version}`,
    status,
    message: status === 'unsupported' ? `${title} is out of support (ended ${entry.end}).` : `${title} support ends on ${entry.end}.`,
    fix: `Update to a supported ${TITLES[language]('').trim()} version; run \`lifecycle --lang ${language}\` for the list.`,
    deadline: entry.end,
    source: loaded.lifecycle.languageVersions.source,
    evidence,
  });
}

/** A finding for a programming model that has a retirement date or is not the current model. */
export function modelFinding(loaded: LoadedLifecycle, model: string, day: string, evidence: Evidence[]): CheckFinding | undefined {
  const entry = loaded.lifecycle.programmingModels[model];
  if (!entry) return undefined;
  return checkFinding({
    code: `model.${model}`,
    status: deadlineStatus(entry.end, day) ?? 'deprecated',
    message: entry.end ? `${entry.title} support ends on ${entry.end}.` : `${entry.title} is not the current programming model.`,
    fix: 'Plan the migration to the current programming model (see playbooks/migrate.md when available).',
    deadline: entry.end,
    source: entry.source,
    evidence,
  });
}
