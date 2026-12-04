import { appOs, knownPlanKind, runtimeOf, type IpRestriction, type Plan, type PlanKind, type Site, type SiteConfig } from '../inspect.js';
import {
  checkFinding,
  deadlineStatus,
  languageFinding,
  languageOf,
  modelFinding,
  normalizeVersion,
  type CheckFinding,
  type LoadedLifecycle,
} from '../lifecycle.js';
import { deprecatedSettingFindings, KNOWN_WORKERS } from './project.js';

export interface AccessFacts {
  publicNetworkAccess: string;
  /** Rules other than the implicit "allow all". */
  ipRestrictions: number;
  scmIpRestrictions: number;
  defaultAction: string;
  /** Null when the setting could not be read. */
  easyAuth: boolean | null;
  basicAuth: { scm: boolean | null; ftp: boolean | null };
}

export interface AppFacts {
  hostingPlan: PlanKind;
  runtime: { language?: string; version?: string | null };
  workerRuntime?: 'dotnet' | 'dotnet-isolated';
  linuxFxVersion?: string;
  netFrameworkVersion?: string;
  extensionVersion?: string;
  programmingModel?: string;
  state?: string;
  functionCount?: number;
  access?: AccessFacts;
  /** Metric and log alert rules scoped to the app, its resource group, or the subscription. Absent when they could not be read. */
  alertRules?: number;
}

export interface AppDocuments {
  site: Site;
  config: SiteConfig;
  plan?: Plan;
  settings: Record<string, string>;
  /** Undefined when the functions list could not be read. */
  functions?: unknown[];
  /** Whether basic auth publishing credentials are allowed; undefined when unreadable. */
  basicAuth?: { scm?: boolean; ftp?: boolean };
  /** Whether App Service authentication (EasyAuth) is on; undefined when unreadable. */
  easyAuth?: boolean;
  /** Scopes of each alert rule in the subscription; undefined when no rule list could be read. */
  alertScopes?: string[][];
}

export function planKind(site: Site, plan?: Plan): PlanKind {
  return knownPlanKind(site, plan) ?? 'dedicated';
}

/** Classifies WEBSITE_RUN_FROM_PACKAGE without returning its value (a URL can hold a SAS token). */
function runFromPackage(value: string | undefined): 'unset' | 'zero' | 'one' | 'url' | 'other' {
  const text = value?.trim();
  if (!text) return 'unset';
  if (text === '0') return 'zero';
  if (text === '1') return 'one';
  return /^https:\/\//i.test(text) ? 'url' : 'other';
}

function customRules(rules: readonly IpRestriction[] | null | undefined): number {
  return (rules ?? []).filter(rule => !(rule.ipAddress?.toLowerCase() === 'any' && rule.action?.toLowerCase() === 'allow')).length;
}

const MONITORING_TYPES = /\/providers\/microsoft\.(insights\/components|operationalinsights\/workspaces)\/[^/]+$/;

function alertCount(site: Site, scopes: readonly string[][]): number {
  const id = site.id.toLowerCase();
  const group = id.replace(/\/providers\/.*$/, '');
  const subscription = group.replace(/\/resourcegroups\/.*$/, '');
  return scopes.filter(list => list.some(scope => {
    const value = scope.toLowerCase();
    return value === id || value.startsWith(`${id}/`) || value === group || value === subscription
      || (value.startsWith(`${group}/`) && MONITORING_TYPES.test(value));
  })).length;
}

/** Security and monitoring rules that need more than the site, config, and settings documents. */
function accessFindings(documents: AppDocuments, kind: PlanKind, facts: AppFacts): CheckFinding[] {
  const { site, config, settings } = documents;
  const c = config.properties;
  const findings: CheckFinding[] = [];
  facts.access = {
    publicNetworkAccess: site.properties.publicNetworkAccess ?? 'Enabled',
    ipRestrictions: customRules(c.ipSecurityRestrictions),
    scmIpRestrictions: customRules(c.scmIpSecurityRestrictions),
    defaultAction: c.ipSecurityRestrictionsDefaultAction ?? 'Allow',
    easyAuth: documents.easyAuth ?? null,
    basicAuth: { scm: documents.basicAuth?.scm ?? null, ftp: documents.basicAuth?.ftp ?? null },
  };
  if (documents.basicAuth?.scm) {
    findings.push(checkFinding({ code: 'security.basic-auth.scm', status: 'recommended', message: 'Basic auth publishing credentials are allowed for the SCM (Kudu) site, so a leaked publish profile can deploy code.', fix: 'Set basicPublishingCredentialsPolicies/scm allow=false (`rest PUT`, R1); `deploy code` uses Microsoft Entra ID tokens.', evidence: [{ property: 'basicPublishingCredentialsPolicies/scm.allow', value: 'true' }] }));
  }
  if (documents.basicAuth?.ftp) {
    findings.push(checkFinding({ code: 'security.basic-auth.ftp', status: 'recommended', message: 'Basic auth publishing credentials are allowed for FTP.', fix: 'Set basicPublishingCredentialsPolicies/ftp allow=false (`rest PUT`, R1).', evidence: [{ property: 'basicPublishingCredentialsPolicies/ftp.allow', value: 'true' }] }));
  }
  if (c.ftpsState === 'AllAllowed') {
    findings.push(checkFinding({ code: 'security.ftp', status: 'recommended', message: 'Plain FTP is allowed (ftpsState AllAllowed), so credentials and files can travel unencrypted.', fix: 'Set ftpsState to Disabled, or FtpsOnly if FTP is needed (`rest PATCH` on config/web, R1).', evidence: [{ property: 'siteConfig.ftpsState', value: c.ftpsState }] }));
  }
  if (c.minTlsVersion === '1.0' || c.minTlsVersion === '1.1') {
    findings.push(checkFinding({ code: 'security.min-tls', status: 'deprecated', message: `The minimum inbound TLS version is ${c.minTlsVersion}; TLS 1.0 and 1.1 are deprecated.`, fix: 'Set minTlsVersion to 1.2 or later (`rest PATCH` on config/web, R1) after checking old clients.', evidence: [{ property: 'siteConfig.minTlsVersion', value: c.minTlsVersion }] }));
  }
  if (c.remoteDebuggingEnabled) {
    findings.push(checkFinding({ code: 'security.remote-debugging', status: 'recommended', message: 'Remote debugging is on, which opens extra ports.', fix: 'Turn it off when you are not debugging (remoteDebuggingEnabled=false, R1).', evidence: [{ property: 'siteConfig.remoteDebuggingEnabled', value: 'true' }] }));
  }
  if (!settings.APPLICATIONINSIGHTS_CONNECTION_STRING && !settings.APPINSIGHTS_INSTRUMENTATIONKEY && kind !== 'container-apps') {
    findings.push(checkFinding({ code: 'monitoring.no-application-insights', status: 'recommended', message: 'No Application Insights connection is set, so there are no execution logs, failures, or traces.', fix: 'Create or pick an Application Insights resource and set APPLICATIONINSIGHTS_CONNECTION_STRING (`settings set`, R1).', evidence: [{ property: 'APPLICATIONINSIGHTS_CONNECTION_STRING' }] }));
  }
  if (documents.alertScopes) {
    facts.alertRules = alertCount(site, documents.alertScopes);
    if (facts.alertRules === 0) {
      findings.push(checkFinding({ code: 'monitoring.no-alerts', status: 'recommended', message: 'No metric or log alert rule targets the app, its resource group, or the subscription, so failures go unnoticed.', fix: 'Add an alert on failed requests or exceptions (for example a log alert on the Application Insights resource) with an action group.', evidence: [{ property: 'Microsoft.Insights/metricAlerts, scheduledQueryRules' }] }));
    }
  }
  return findings;
}

/** Checks a deployed Function App with deterministic rules. Reads only setting names and well-known non-secret values. */
export function checkApp(documents: AppDocuments, loaded: LoadedLifecycle, day: string): { facts: AppFacts; findings: CheckFinding[] } {
  const { site, config, plan, settings } = documents;
  const { lifecycle, rules } = loaded;
  const kind = planKind(site, plan);
  const runtime = runtimeOf(site, config, settings);
  const language = languageOf(runtime.stack);
  const version = language ? normalizeVersion(language, runtime.version) : null;
  const extension = settings.FUNCTIONS_EXTENSION_VERSION?.trim();
  const worker = settings.FUNCTIONS_WORKER_RUNTIME?.trim().toLowerCase();
  const facts: AppFacts = { hostingPlan: kind, runtime: { language: language ?? runtime.stack, version }, extensionVersion: extension, state: site.properties.state, functionCount: documents.functions?.length };
  const findings: CheckFinding[] = [];
  const { linuxFxVersion, netFrameworkVersion } = config.properties;
  const container = /^DOCKER\|/i.test(linuxFxVersion ?? '') || /container/i.test(site.kind ?? '');

  if (worker === 'dotnet' || worker === 'dotnet-isolated') facts.workerRuntime = worker;
  if (language === 'dotnet' || facts.workerRuntime) {
    if (linuxFxVersion && /^dotnet(?:-isolated)?\|\d+(?:\.\d+)*$/i.test(linuxFxVersion)) facts.linuxFxVersion = linuxFxVersion;
    if (netFrameworkVersion && /^v?\d+(?:\.\d+)*$/i.test(netFrameworkVersion)) facts.netFrameworkVersion = netFrameworkVersion;
  }

  if (site.properties.state && site.properties.state !== 'Running') {
    findings.push(checkFinding({ code: 'health.not-running', status: 'problem', message: `The app state is ${site.properties.state}.`, fix: 'Start the app if it should serve traffic (`app start`).', evidence: [{ property: 'properties.state', value: site.properties.state }] }));
  }
  if (documents.functions && documents.functions.length === 0) {
    findings.push(checkFinding({ code: 'health.no-functions', status: 'problem', message: 'The host reports no functions.', fix: 'Check the latest deployment (`deployments list`) and startup errors (`logs query --preset errors`).', evidence: [{ property: 'functions' }] }));
  }

  if (extension && kind !== 'flex-consumption') {
    const major = /^~([123])$/.exec(extension)?.[0];
    if (major) {
      const host = lifecycle.hostVersions[major];
      findings.push(checkFinding({
        code: 'runtime.extension-version',
        status: deadlineStatus(host?.end, day) ?? 'deprecated',
        message: `FUNCTIONS_EXTENSION_VERSION is ${extension}; Functions runtime ${extension.slice(1)}.x is out of support${host?.end ? ` (ended ${host.end})` : ''}.`,
        fix: 'Migrate to runtime 4.x (FUNCTIONS_EXTENSION_VERSION=~4) after you test the app.',
        deadline: host?.end ?? null,
        source: host?.source ?? null,
        evidence: [{ property: 'FUNCTIONS_EXTENSION_VERSION', value: extension }],
      }));
    } else if (extension !== '~4') {
      findings.push(checkFinding({ code: 'runtime.extension-pinned', status: 'recommended', message: `FUNCTIONS_EXTENSION_VERSION is pinned to ${extension}, so the app misses runtime fixes.`, fix: 'Set FUNCTIONS_EXTENSION_VERSION to ~4 unless a pin is needed for a known regression.', source: lifecycle.hostVersions['~3']?.source ?? null, evidence: [{ property: 'FUNCTIONS_EXTENSION_VERSION', value: extension }] }));
    }
  }

  const explicitStack = runtimeOf(site, config, {}).stack?.toLowerCase();
  if (explicitStack === 'dotnet-isolated' && worker && worker !== explicitStack && KNOWN_WORKERS.test(worker)) {
    facts.programmingModel = 'dotnet-isolated';
    const stackEvidence = site.properties.functionAppConfig?.runtime?.name
      ? { property: 'functionAppConfig.runtime.name', value: 'dotnet-isolated' }
      : linuxFxVersion
        ? { property: 'siteConfig.linuxFxVersion', value: linuxFxVersion }
        : { property: 'siteConfig.windowsFxVersion', value: config.properties.windowsFxVersion };
    findings.push(checkFinding({
      code: 'dotnet.isolated-worker-runtime', status: kind === 'flex-consumption' ? 'recommended' : 'problem',
      message: `The Azure stack says .NET isolated, but the FUNCTIONS_WORKER_RUNTIME app setting is ${worker}.`,
      fix: kind === 'flex-consumption'
        ? 'Verify the deployed code matches functionAppConfig.runtime; Flex Consumption uses that stack rather than FUNCTIONS_WORKER_RUNTIME.'
        : 'Verify the deployed code is isolated, then follow the migration guide to coordinate the app setting change with the isolated deployment.',
      source: kind === 'flex-consumption'
        ? 'https://learn.microsoft.com/azure/azure-functions/functions-app-settings#flex-consumption-plan-deprecations'
        : 'https://learn.microsoft.com/azure/azure-functions/migrate-dotnet-to-isolated-model#before-you-publish-your-migrated-project',
      evidence: [{ property: 'FUNCTIONS_WORKER_RUNTIME', value: worker }, stackEvidence],
    }));
  } else if (worker === 'dotnet') {
    facts.programmingModel = 'dotnet-in-process';
    const finding = modelFinding(loaded, 'dotnet-in-process', day, [{ property: 'FUNCTIONS_WORKER_RUNTIME', value: 'dotnet' }]);
    if (finding) findings.push(finding);
  } else if (worker === 'dotnet-isolated') {
    facts.programmingModel = 'dotnet-isolated';
  }

  if (language && version) {
    const finding = languageFinding(loaded, language, version, day, [{ property: 'runtime', value: `${runtime.stack}|${runtime.version ?? ''}` }], {
      os: appOs(site), plan: knownPlanKind(site, plan),
    });
    if (finding) findings.push(finding);
  }

  if (kind === 'linux-consumption') {
    const entry = lifecycle.hostingPlans['linux-consumption'];
    findings.push(checkFinding({ code: 'hosting.linux-consumption', status: deadlineStatus(entry.end, day) ?? 'eol-scheduled', message: `${entry.title} retires on ${entry.end ?? 'a future date'}.`, fix: `Move the app to the ${entry.target}.`, deadline: entry.end, source: entry.source, evidence: [{ property: 'serverFarm.sku', value: plan?.sku?.name ?? 'Dynamic' }] }));
    const stop = entry.runtimeStop;
    if (stop && extension === stop.hostVersion) {
      findings.push(checkFinding({ code: 'hosting.linux-consumption.runtime-stop', status: deadlineStatus(stop.end, day) ?? 'eol-scheduled', message: `Apps on runtime ${stop.hostVersion} in the ${entry.title} stop running on ${stop.end}.`, fix: `Migrate to runtime ~4 and the ${entry.target}.`, deadline: stop.end, source: stop.source, evidence: [{ property: 'FUNCTIONS_EXTENSION_VERSION', value: extension }] }));
    }
  }
  if (kind === 'windows-consumption') {
    const entry = lifecycle.hostingPlans['windows-consumption'];
    if (entry?.status === 'legacy') {
      findings.push(checkFinding({ code: 'hosting.windows-consumption.legacy', status: 'recommended', message: `The ${entry.title} is a legacy plan.`, fix: `Consider the ${entry.target} for new work.`, source: entry.source, evidence: [{ property: 'serverFarm.sku', value: plan?.sku?.name ?? 'Dynamic' }] }));
    }
  }

  findings.push(...deprecatedSettingFindings(rules, Object.keys(settings), name => [{ property: name }], kind === 'flex-consumption'));

  const insights = rules.applicationInsights;
  if (settings[insights.instrumentationKey] && !settings[insights.connectionString]) {
    findings.push(checkFinding({ code: 'monitoring.instrumentation-key', status: 'deprecated', message: `${insights.instrumentationKey} is set without ${insights.connectionString}; instrumentation key ingestion is retired.`, fix: `Set ${insights.connectionString} and remove ${insights.instrumentationKey}.`, source: insights.source, evidence: [{ property: insights.instrumentationKey }] }));
  }
  if (site.properties.httpsOnly === false) {
    findings.push(checkFinding({ code: 'config.https-only', status: 'recommended', message: 'HTTPS Only is off, so HTTP endpoints accept plain HTTP.', fix: 'Set httpsOnly to true (`rest PATCH` on the site, R1).', evidence: [{ property: 'properties.httpsOnly', value: 'false' }] }));
  }

  const recommended = rules.deploymentMethod.recommended[kind];
  const runFrom = runFromPackage(settings.WEBSITE_RUN_FROM_PACKAGE);
  if (recommended && !container) {
    if (kind === 'linux-consumption' && runFrom === 'one') {
      findings.push(checkFinding({ code: 'config.run-from-package.wrong-on-linux-consumption', status: 'problem', message: 'WEBSITE_RUN_FROM_PACKAGE=1 is not supported on the Linux Consumption plan; deployments can fail or not load.', fix: 'Deploy with a package URL (WEBSITE_RUN_FROM_PACKAGE=<blob URL>) or move to Flex Consumption.', source: rules.deploymentMethod.source, evidence: [{ property: 'WEBSITE_RUN_FROM_PACKAGE', value: runFrom }] }));
    } else if (kind !== 'linux-consumption' && runFrom === 'unset') {
      findings.push(checkFinding({ code: 'config.run-from-package.missing', status: 'recommended', message: 'WEBSITE_RUN_FROM_PACKAGE is not set, so the app runs from extracted files.', fix: 'Deploy with `deploy code`, which runs from the package (WEBSITE_RUN_FROM_PACKAGE=1).', source: rules.deploymentMethod.source, evidence: [{ property: 'WEBSITE_RUN_FROM_PACKAGE', value: runFrom }] }));
    }
  }

  findings.push(...accessFindings(documents, kind, facts));

  return { facts, findings };
}
