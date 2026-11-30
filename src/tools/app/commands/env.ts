import { resolve } from 'node:path';
import { stringFlag } from '../args.js';
import type { CommandRunner } from '../auth.js';
import { EXIT, ToolError, type Finding } from '../output.js';
import { compareVersions, detectProject, normalizeLanguage, type Language } from '../project.js';
import type { CommandSpec } from './types.js';

type Platform = 'win32' | 'darwin' | 'linux';
type Probe = readonly [command: string, args: readonly string[]];

interface ToolSpec {
  name: string;
  probes: readonly Probe[];
  /** First capture group is the version. Matched against stdout, then stderr. */
  version: RegExp;
  install: Partial<Record<Platform, string>>;
  docs: string;
}

interface LanguageSpec extends ToolSpec {
  min: string;
  /** Newest generally available version; newer ones are preview on Azure Functions. */
  gaMax?: string;
  isGa?: (version: string) => boolean;
}

export interface ToolStatus {
  name: string;
  command?: string;
  version?: string;
  status: 'ok' | 'missing' | 'outdated' | 'not-ga';
  required: boolean;
  min?: string;
}

const PLANS = ['flex', 'premium', 'dedicated'] as const;
const SEMVER = /(\d+\.\d+(?:\.\d+)?)/;

const CORE_TOOLS: ToolSpec = {
  name: 'Core Tools',
  probes: [['func', ['--version']]],
  version: SEMVER,
  install: { win32: 'winget install --exact --id Microsoft.Azure.FunctionsCoreTools', darwin: 'brew tap azure/functions && brew install azure-functions-core-tools@4' },
  docs: 'https://learn.microsoft.com/azure/azure-functions/functions-run-local',
};
const AZURE_CLI: ToolSpec = {
  name: 'Azure CLI',
  probes: [['az', ['version', '--output', 'json']]],
  version: /"azure-cli"\s*:\s*"(\d+\.\d+\.\d+)"/,
  install: { win32: 'winget install --exact --id Microsoft.AzureCLI', darwin: 'brew update && brew install azure-cli' },
  docs: 'https://learn.microsoft.com/cli/azure/install-azure-cli',
};
const AZD: ToolSpec = {
  name: 'Azure Developer CLI',
  probes: [['azd', ['version', '--output', 'json']]],
  version: SEMVER,
  install: { win32: 'winget install --exact --id Microsoft.Azd', darwin: 'brew install azure/azd/azd' },
  docs: 'https://learn.microsoft.com/azure/developer/azure-developer-cli/install-azd',
};

/** Floors follow the Azure Functions supported-languages table; confirm edge cases with `docs search "supported languages"`. */
const LANGUAGES: Record<Exclude<Language, 'custom'>, LanguageSpec> = {
  python: {
    name: 'Python',
    probes: [['python', ['--version']], ['python3', ['--version']], ['py', ['-3', '--version']]],
    version: /Python (\d+\.\d+(?:\.\d+)?)/,
    min: '3.10',
    gaMax: '3.13',
    install: { win32: 'winget install --exact --id Python.Python.3.13', darwin: 'brew install python@3.13' },
    docs: 'https://learn.microsoft.com/azure/azure-functions/supported-languages',
  },
  node: {
    name: 'Node.js',
    probes: [['node', ['--version']]],
    version: /v(\d+\.\d+\.\d+)/,
    min: '22',
    gaMax: '24',
    isGa: version => Number.parseInt(version, 10) % 2 === 0,
    install: { win32: 'winget install --exact --id OpenJS.NodeJS.LTS', darwin: 'brew install node@24' },
    docs: 'https://learn.microsoft.com/azure/azure-functions/supported-languages',
  },
  dotnet: {
    name: '.NET SDK',
    probes: [['dotnet', ['--version']]],
    version: SEMVER,
    min: '8.0',
    install: { win32: 'winget install --exact --id Microsoft.DotNet.SDK.8', darwin: 'brew install --cask dotnet-sdk' },
    docs: 'https://learn.microsoft.com/dotnet/core/install/',
  },
  java: {
    name: 'Java',
    probes: [['java', ['-version']]],
    version: /version "(\d+(?:\.\d+)*)/,
    min: '11',
    install: { win32: 'winget install --exact --id Microsoft.OpenJDK.21', darwin: 'brew install --cask microsoft-openjdk@21' },
    docs: 'https://learn.microsoft.com/azure/azure-functions/functions-reference-java',
  },
  go: {
    name: 'Go',
    probes: [['go', ['version']]],
    version: /go(\d+\.\d+(?:\.\d+)?)/,
    min: '1.24',
    install: { win32: 'winget install --exact --id GoLang.Go', darwin: 'brew install go' },
    docs: 'https://learn.microsoft.com/azure/azure-functions/functions-reference-go',
  },
  powershell: {
    name: 'PowerShell',
    probes: [['pwsh', ['--version']]],
    version: /PowerShell (\d+\.\d+\.\d+)/,
    min: '7.4',
    install: { win32: 'winget install --exact --id Microsoft.PowerShell', darwin: 'brew install --cask powershell' },
    docs: 'https://learn.microsoft.com/powershell/scripting/install/installing-powershell',
  },
};

interface Found {
  command?: string;
  version?: string;
}

async function probe(run: CommandRunner, spec: ToolSpec): Promise<Found> {
  for (const [command, args] of spec.probes) {
    const result = await run(command, args);
    if (!result.ok) continue;
    const version = spec.version.exec(result.stdout)?.[1] ?? spec.version.exec(result.stderr ?? '')?.[1];
    if (version) return { command, version };
  }
  return {};
}

function installFix(spec: ToolSpec, platform: Platform): string {
  const command = spec.install[platform];
  return command ? `Run \`${command}\` (see ${spec.docs}).` : `Install it by following ${spec.docs}.`;
}

function asPlatform(value: string): Platform {
  return value === 'win32' || value === 'darwin' ? value : 'linux';
}

/** Go needs newer Core Tools: 4.12 on Flex Consumption, 4.16.0 on Elastic Premium and Dedicated. */
function coreToolsFloor(language: Language | undefined, plan: string | undefined): string {
  if (language !== 'go') return '4.0';
  return plan === 'premium' || plan === 'dedicated' ? '4.16.0' : '4.12';
}

async function signIn(run: CommandRunner, az: Found, azd: Found): Promise<{ signedIn: boolean; via?: string; subscriptionId?: string; subscription?: string; tenantId?: string }> {
  if (az.command) {
    const result = await run('az', ['account', 'show', '--output', 'json']);
    if (result.ok) {
      try {
        const account = JSON.parse(result.stdout) as { id?: string; name?: string; tenantId?: string };
        return { signedIn: true, via: 'az', subscriptionId: account.id, subscription: account.name, tenantId: account.tenantId };
      } catch {
        // Fall through to azd.
      }
    }
  }
  if (azd.command && (await run('azd', ['auth', 'login', '--check-status'])).ok) return { signedIn: true, via: 'azd' };
  return { signedIn: false };
}

export const envCommands: CommandSpec[] = [
  {
    name: 'env check',
    usage: 'env check [--dir .] [--lang python|node|dotnet|java|go|powershell] [--plan flex|premium|dedicated]',
    description: 'Check local tools (Core Tools, language toolchain, az/azd) and Azure sign-in for the project in --dir.',
    details: [
      'Detects the language from host.json, local.settings.json, and marker files; --lang overrides it for a new project.',
      'Only the matching language toolchain is checked. Go needs Core Tools 4.12+ on Flex and 4.16.0+ on Premium/Dedicated.',
      'Exit 6 when a required tool is missing or too old; findings carry an install command for this OS.',
      'data: { ready, project, tools[{ name, version, status, required, min }], account{ signedIn, via, subscriptionId } }.',
    ],
    handler: async (args, context) => {
      const dir = resolve(stringFlag(args, 'dir') ?? process.cwd());
      const plan = stringFlag(args, 'plan')?.toLowerCase();
      if (plan && !(PLANS as readonly string[]).includes(plan)) throw new ToolError(EXIT.usage, `Unknown --plan "${plan}". Use flex, premium, or dedicated.`);
      const langFlag = stringFlag(args, 'lang');
      const override = langFlag ? normalizeLanguage(langFlag) : undefined;
      if (langFlag && !override) throw new ToolError(EXIT.usage, `Unknown --lang "${langFlag}". Use python, node, dotnet, java, go, or powershell.`);

      const project = detectProject(dir);
      const language = override ?? project.language;
      const developing = project.functionsProject || Boolean(override);
      const platform = asPlatform(context.platform);
      const run = context.run;
      const languageSpec = language && language !== 'custom' ? LANGUAGES[language] : undefined;

      const [func, az, azd, lang] = await Promise.all([probe(run, CORE_TOOLS), probe(run, AZURE_CLI), probe(run, AZD), languageSpec ? probe(run, languageSpec) : Promise.resolve(undefined)]);
      const account = await signIn(run, az, azd);

      const findings: Finding[] = [];
      const tools: ToolStatus[] = [];

      const funcMin = coreToolsFloor(language, plan);
      if (!func.version) {
        tools.push({ name: CORE_TOOLS.name, status: 'missing', required: developing, min: funcMin });
        findings.push({ severity: developing ? 'error' : 'warning', code: 'CoreToolsMissing', message: 'Azure Functions Core Tools (`func`) is not on PATH; it is needed to create, run, and package functions locally.', fix: installFix(CORE_TOOLS, platform) });
      } else if (compareVersions(func.version, funcMin) < 0) {
        tools.push({ name: CORE_TOOLS.name, command: func.command, version: func.version, status: 'outdated', required: true, min: funcMin });
        findings.push({ severity: 'error', code: 'CoreToolsTooOld', message: `Core Tools ${func.version} is older than ${funcMin}${language === 'go' ? ` required for Go${plan ? ` on ${plan}` : ''}` : ''}.`, fix: installFix(CORE_TOOLS, platform) });
      } else {
        tools.push({ name: CORE_TOOLS.name, command: func.command, version: func.version, status: 'ok', required: developing, min: funcMin });
        if (language === 'go' && !plan && compareVersions(func.version, '4.16.0') < 0) {
          findings.push({ severity: 'info', code: 'GoPremiumNeedsNewerCoreTools', message: `Core Tools ${func.version} supports Go on Flex Consumption only; Elastic Premium and Dedicated need 4.16.0+.` });
        }
      }

      if (languageSpec) {
        const base = { name: languageSpec.name, command: lang?.command, version: lang?.version, required: true, min: languageSpec.min };
        if (!lang?.version) {
          tools.push({ ...base, status: 'missing' });
          findings.push({ severity: 'error', code: 'LanguageMissing', message: `${languageSpec.name} is not on PATH.`, fix: installFix(languageSpec, platform) });
        } else if (compareVersions(lang.version, languageSpec.min) < 0) {
          tools.push({ ...base, status: 'outdated' });
          findings.push({ severity: 'error', code: 'LanguageVersionUnsupported', message: `${languageSpec.name} ${lang.version} is older than ${languageSpec.min}, the oldest version Azure Functions supports.`, fix: installFix(languageSpec, platform) });
        } else if ((languageSpec.gaMax && compareVersions(lang.version.split('.').slice(0, languageSpec.gaMax.split('.').length).join('.'), languageSpec.gaMax) > 0) || (languageSpec.isGa && !languageSpec.isGa(lang.version))) {
          tools.push({ ...base, status: 'not-ga' });
          findings.push({ severity: 'warning', code: 'LanguageVersionNotGa', message: `${languageSpec.name} ${lang.version} is not generally available on Azure Functions; it may be preview or unsupported.`, fix: `Use ${languageSpec.gaMax ?? 'a supported version'} unless the user opts into preview. Confirm with \`docs search "supported languages"\`.` });
        } else {
          tools.push({ ...base, status: 'ok' });
        }
      }

      tools.push(az.version ? { name: AZURE_CLI.name, command: az.command, version: az.version, status: 'ok', required: false } : { name: AZURE_CLI.name, status: 'missing', required: false });
      tools.push(azd.version ? { name: AZD.name, command: azd.command, version: azd.version, status: 'ok', required: false } : { name: AZD.name, status: 'missing', required: false });
      if (!az.version && !azd.version) {
        findings.push({ severity: 'warning', code: 'NoAzureSignInTool', message: 'Neither `az` nor `azd` is installed; Azure commands need one of them for sign-in.', fix: installFix(AZURE_CLI, platform) });
      } else if (!azd.version) {
        findings.push({ severity: 'info', code: 'AzdMissing', message: '`azd` is needed only to provision infrastructure from a template (`azd provision`).', fix: installFix(AZD, platform) });
      }
      if (!account.signedIn) {
        findings.push({ severity: 'warning', code: 'NotSignedIn', message: 'Not signed in to Azure; local development works, but Azure commands will fail.', fix: az.version ? 'Run `az login`.' : azd.version ? 'Run `azd auth login`.' : 'Install the Azure CLI, then run `az login`.' });
      }

      if (!project.functionsProject) {
        findings.push({ severity: 'info', code: 'NotAFunctionsProject', message: `No host.json in ${dir}.`, fix: 'To start a project, follow playbooks/create.md. Pass --lang to check a language toolchain now.' });
      } else if (!language) {
        findings.push({ severity: 'warning', code: 'LanguageUnknown', message: 'Could not tell the project language from local.settings.json or marker files.', fix: 'Rerun with --lang <language>.' });
      } else if (language === 'custom') {
        findings.push({ severity: 'info', code: 'CustomHandler', message: 'Custom handler project; check its build toolchain yourself (see host.json customHandler).' });
      }

      const ready = !findings.some(finding => finding.severity === 'error');
      const data = { ready, project: { ...project, language }, plan, tools, account };
      const missing = tools.filter(tool => tool.required && tool.status !== 'ok' && tool.status !== 'not-ga').map(tool => tool.name);
      if (!ready) {
        throw new ToolError(EXIT.precheck, `Environment is not ready: ${missing.join(', ') || 'see findings'}.`, {
          data,
          findings,
          next: ['Show the user each failing tool and its install command; do not install software without approval. Rerun `env check` afterwards.'],
        });
      }
      return {
        summary: `Environment ready${language ? ` for ${language}` : ''}; ${account.signedIn ? `signed in via ${account.via}` : 'not signed in to Azure'}.`,
        data,
        findings,
      };
    },
  },
];
