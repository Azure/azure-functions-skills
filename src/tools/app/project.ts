import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Language = 'python' | 'node' | 'dotnet' | 'java' | 'go' | 'powershell' | 'custom';

export interface ProjectInfo {
  dir: string;
  /** True when host.json exists. */
  functionsProject: boolean;
  language?: Language;
  /** FUNCTIONS_WORKER_RUNTIME from local.settings.json. */
  workerRuntime?: string;
  /** Files that decided the result. */
  evidence: string[];
}

const RUNTIME_LANGUAGE: Record<string, Language> = {
  python: 'python',
  node: 'node',
  dotnet: 'dotnet',
  'dotnet-isolated': 'dotnet',
  java: 'java',
  powershell: 'powershell',
  custom: 'custom',
};

const MARKERS: { language: Language; test: (files: string[]) => string | undefined }[] = [
  { language: 'go', test: files => files.find(file => file === 'go.mod') },
  { language: 'dotnet', test: files => files.find(file => /\.(cs|fs|vb)proj$/i.test(file)) },
  { language: 'java', test: files => files.find(file => /^(pom\.xml|build\.gradle(\.kts)?)$/.test(file)) },
  { language: 'node', test: files => files.find(file => file === 'package.json') },
  { language: 'python', test: files => files.find(file => /^(requirements\.txt|pyproject\.toml|function_app\.py)$/.test(file)) },
  { language: 'powershell', test: files => files.find(file => /^(profile\.ps1|requirements\.psd1)$/.test(file)) },
];

/** Normalizes user input such as `typescript` or `csharp` to a worker language. */
export function normalizeLanguage(value: string): Language | undefined {
  const key = value.toLowerCase();
  const aliases: Record<string, Language> = { typescript: 'node', ts: 'node', javascript: 'node', js: 'node', nodejs: 'node', csharp: 'dotnet', 'c#': 'dotnet', 'dotnet-isolated': 'dotnet', py: 'python', golang: 'go', pwsh: 'powershell' };
  if (aliases[key]) return aliases[key];
  return (['python', 'node', 'dotnet', 'java', 'go', 'powershell', 'custom'] as const).find(language => language === key);
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf-8').replace(/^\uFEFF/, ''));
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Reads host.json, local.settings.json, and marker files; never guesses a custom handler's language. */
export function detectProject(dir: string): ProjectInfo {
  const info: ProjectInfo = { dir, functionsProject: false, evidence: [] };
  if (!existsSync(dir)) return info;
  const host = existsSync(join(dir, 'host.json')) ? readJson(join(dir, 'host.json')) ?? {} : undefined;
  if (host) {
    info.functionsProject = true;
    info.evidence.push('host.json');
    if (host.customHandler) {
      info.language = 'custom';
      return info;
    }
  }
  const values = readJson(join(dir, 'local.settings.json'))?.Values as Record<string, unknown> | undefined;
  const runtime = typeof values?.FUNCTIONS_WORKER_RUNTIME === 'string' ? values.FUNCTIONS_WORKER_RUNTIME.toLowerCase() : undefined;
  if (runtime) {
    info.workerRuntime = runtime;
    const native = typeof values?.FUNCTIONS_CLI_NATIVE_LANGUAGE === 'string' ? values.FUNCTIONS_CLI_NATIVE_LANGUAGE.toLowerCase() : undefined;
    info.language = runtime === 'native' && native === 'go' ? 'go' : RUNTIME_LANGUAGE[runtime];
    if (info.language) {
      info.evidence.push('local.settings.json');
      return info;
    }
  }
  const files = readdirSync(dir);
  for (const marker of MARKERS) {
    const file = marker.test(files);
    if (file) {
      info.language = marker.language;
      info.evidence.push(file);
      break;
    }
  }
  return info;
}

/** Compares dotted numeric versions; missing parts count as zero. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map(part => Number.parseInt(part, 10) || 0);
  const right = b.split('.').map(part => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
