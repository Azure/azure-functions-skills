import { createHash } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { boolFlag, stringFlag, type ParsedArgs } from '../args.js';
import { checkApp } from '../checks/app.js';
import { scanProject } from '../checks/project.js';
import { findDoc, loadDocs } from '../docs.js';
import type { Plan, Site, SiteConfig } from '../inspect.js';
import { deadlineStatus, LANGUAGE_WARNING_DAYS, LANGUAGES, loadLifecycle, sortFindings, today, type CheckFinding, type Language } from '../lifecycle.js';
import { EXIT, ToolError } from '../output.js';
import { WEB_API_VERSION } from '../target.js';
import { appTarget, armList, tryRead } from './common.js';
import type { CommandSpec, ToolContext } from './types.js';

const OFFLINE_NOTE = '--offline uses only the bundled snapshot; otherwise a newer published copy and live functionAppStacks dates are used (data.provenance says which).';
const METRIC_ALERTS_API_VERSION = '2018-03-01';
const LOG_ALERTS_API_VERSION = '2023-12-01';
const LANGUAGE_SECTIONS: Readonly<Record<string, string | undefined>> = {
  dotnet: 'c-net', node: 'node-js-typescript', python: 'python', java: 'java', powershell: 'powershell', go: 'go',
};

interface AllowPolicy {
  properties?: { allow?: boolean };
}

interface AlertRule {
  properties?: { scopes?: string[] };
}

function counts(findings: readonly CheckFinding[]): string {
  const by = (status: string): number => findings.filter(finding => finding.status === status).length;
  const parts = [['unsupported', by('unsupported')], ['problem', by('problem')], ['eol-scheduled', by('eol-scheduled')], ['deprecated', by('deprecated')], ['recommended', by('recommended')]]
    .filter(([, count]) => count)
    .map(([status, count]) => `${count} ${status}`);
  return `${findings.length} finding(s)${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

function nextSteps(findings: readonly CheckFinding[], recheck: string): string[] {
  if (!findings.length) return ['No rule found a problem. For a deeper review, follow playbooks/review.md.'];
  const next = ['Fix "unsupported" and "problem" findings first; each finding has a fix and evidence.'];
  if (findings.some(finding => /^(?:language|model|runtime|hosting|bundle)\./.test(finding.code) && finding.status !== 'recommended')) {
    next.push('Lifecycle findings mean a migration (runtime, language, model, or plan); plan it with the user before changing code.');
  }
  next.push(`After a fix, run \`${recheck}\` again.`);
  return next;
}

function writeReviewChecklist(referencesDir: string, scan: ReturnType<typeof scanProject>): { file: string; recipes: string[]; chars: number } {
  const recipes = ['review/source-only-checks', 'review/ai-semantic-checks'];
  const section = LANGUAGE_SECTIONS[scan.facts.language ?? ''];
  if (section) recipes.push(`review/language-checks/${section}`);
  if (scan.reviewInputs.hasDependencies) recipes.push('review/supply-chain-checks');
  if (scan.reviewInputs.hasIaC) recipes.push('review/iac-azure-resource-checks');
  const docs = loadDocs(referencesDir);
  const content = '# Azure Functions review checklist\n\n' + recipes.map(id => {
    const doc = findDoc(docs, id);
    if (!doc) throw new ToolError(EXIT.failed, `Review recipe ${id} is missing. Reinstall the azure-functions-skills plugin.`);
    return doc.content;
  }).join('\n\n---\n\n') + '\n';
  const hash = createHash('sha256').update(scan.facts.projectPath).digest('hex').slice(0, 24);
  const file = join(tmpdir(), `azure-functions-review-${hash}.md`);
  const staging = mkdtempSync(join(tmpdir(), 'azure-functions-review-'));
  try {
    const pending = join(staging, 'checklist.md');
    writeFileSync(pending, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(pending, file);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return { file, recipes, chars: content.length };
}

async function languages(args: ParsedArgs, context: ToolContext) {
  const loaded = await loadLifecycle(context, boolFlag(args, 'offline'));
  const filter = stringFlag(args, 'lang')?.toLowerCase();
  if (filter && !LANGUAGES.includes(filter as Language)) {
    throw new ToolError(EXIT.usage, `Unknown language: ${filter}.`, { next: [`Use one of: ${LANGUAGES.join(', ')}.`] });
  }
  const day = today(context.now());
  const result: Partial<Record<Language, { version: string; end: string | null; status: string; preview?: boolean }[]>> = {};
  for (const language of filter ? [filter as Language] : LANGUAGES) {
    result[language] = (loaded.lifecycle.languageVersions.versions[language] ?? []).map(entry => ({
      version: entry.version,
      end: entry.end,
      status: deadlineStatus(entry.end, day, LANGUAGE_WARNING_DAYS) ?? 'supported',
      ...(entry.preview ? { preview: true } : {}),
    }));
  }
  return { loaded, result, day };
}

export const checkCommands: CommandSpec[] = [
  {
    name: 'lifecycle',
    usage: 'lifecycle [--lang <dotnet|node|python|java|powershell>] [--offline]',
    description: 'Support dates and status for languages, programming models, host versions, extension bundles, and hosting plans.',
    details: [
      'Status is "unsupported" after the end date, "eol-scheduled" within 365 days of it, else "supported". A null end means no confirmed date.',
      OFFLINE_NOTE,
    ],
    async handler(args, context) {
      const { loaded, result, day } = await languages(args, context);
      const { lifecycle } = loaded;
      return {
        summary: `Lifecycle data as of ${day} (snapshot ${loaded.provenance.snapshot}, live ${loaded.provenance.live}).`,
        data: {
          provenance: loaded.provenance,
          languages: result,
          programmingModels: lifecycle.programmingModels,
          hostVersions: lifecycle.hostVersions,
          extensionBundles: lifecycle.extensionBundles,
          hostingPlans: lifecycle.hostingPlans,
        },
        next: ['Compare these versions with `check project` or `check app` findings; plan upgrades before the end date.'],
      };
    },
  },
  {
    name: 'check project',
    usage: 'check project [--dir <path>] [--offline]',
    description: 'Scan a local Functions project with deterministic rules: lifecycle, configuration, packaging, and secret files.',
    details: [
      'Does not modify the project; scans up to 4 folders deep and 2000 files. Writes the matching review checklist to a temporary file.',
      'Each finding has code (rule ID), status, severity, deadline, source, and evidence (file, line, property).',
      OFFLINE_NOTE,
    ],
    async handler(args, context) {
      const dir = resolve(stringFlag(args, 'dir') ?? process.cwd());
      const loaded = await loadLifecycle(context, boolFlag(args, 'offline'));
      let scan: ReturnType<typeof scanProject>;
      try {
        scan = scanProject(dir, loaded, today(context.now()));
      } catch (error) {
        throw new ToolError(EXIT.usage, (error as Error).message, { next: ['Pass --dir with the Function App folder.'] });
      }
      const findings = sortFindings(scan.findings);
      const reviewChecklist = writeReviewChecklist(context.referencesDir, scan);
      return {
        summary: `${counts(findings)} in ${dir}.`,
        data: { provenance: loaded.provenance, facts: scan.facts, reviewChecklist },
        findings,
        next: nextSteps(findings, 'check project'),
      };
    },
  },
  {
    name: 'check app',
    usage: 'check app --app <name|id> [--offline]',
    description: 'Check a deployed Function App with deterministic rules: lifecycle, health, deprecated settings, security exposure, monitoring and alerts, and deployment.',
    details: [
      'Read-only. Reads the site, its config, setting names, the plan, the functions list, basic auth policies, authentication (EasyAuth) state, and alert rules; never returns setting values.',
      'data.facts.access summarizes exposure (public network access, IP restriction counts, EasyAuth, basic auth); null means it could not be read.',
      OFFLINE_NOTE,
    ],
    async handler(args, context) {
      const { client } = context;
      const app = await appTarget(client, args);
      const [loaded, site, config, settings, functions, scm, ftp, auth, metricAlerts, logAlerts] = await Promise.all([
        loadLifecycle(context, boolFlag(args, 'offline')),
        client.arm<Site>('GET', app.id, WEB_API_VERSION),
        client.arm<SiteConfig>('GET', `${app.id}/config/web`, WEB_API_VERSION),
        client.arm<{ properties: Record<string, string> }>('POST', `${app.id}/config/appsettings/list`, WEB_API_VERSION, { idempotent: true }),
        tryRead(() => client.arm<{ value: unknown[] }>('GET', `${app.id}/functions`, WEB_API_VERSION)),
        tryRead(() => client.arm<AllowPolicy>('GET', `${app.id}/basicPublishingCredentialsPolicies/scm`, WEB_API_VERSION)),
        tryRead(() => client.arm<AllowPolicy>('GET', `${app.id}/basicPublishingCredentialsPolicies/ftp`, WEB_API_VERSION)),
        tryRead(() => client.arm<{ properties?: { platform?: { enabled?: boolean } } }>('GET', `${app.id}/config/authsettingsV2`, WEB_API_VERSION)),
        tryRead(() => armList<AlertRule>(client, `/subscriptions/${app.subscriptionId}/providers/Microsoft.Insights/metricAlerts`, METRIC_ALERTS_API_VERSION)),
        tryRead(() => armList<AlertRule>(client, `/subscriptions/${app.subscriptionId}/providers/Microsoft.Insights/scheduledQueryRules`, LOG_ALERTS_API_VERSION)),
      ]);
      const plan = site.properties.serverFarmId ? await tryRead(() => client.arm<Plan>('GET', site.properties.serverFarmId as string, WEB_API_VERSION)) : undefined;
      const alertScopes = metricAlerts && logAlerts ? [...metricAlerts, ...logAlerts].map(rule => rule.properties?.scopes ?? []) : undefined;
      const result = checkApp({
        site, config, plan, settings: settings.properties ?? {}, functions: functions?.value,
        basicAuth: { scm: scm?.properties?.allow, ftp: ftp?.properties?.allow },
        easyAuth: auth?.properties?.platform?.enabled,
        alertScopes,
      }, loaded, today(context.now()));
      const findings = sortFindings(result.findings);
      return {
        summary: `${counts(findings)} on ${app.name}.`,
        data: { provenance: loaded.provenance, facts: result.facts },
        findings,
        next: nextSteps(findings, `check app --app ${app.name}`),
      };
    },
  },
];
