import type { AppTool } from './build/loader.js';
import type { TelemetryRuntime } from './build/telemetry-runtime.js';

export type BuildTargetName = 'ghcp' | 'claude' | 'codex';

export interface Skill {
  id: string;
  title: string;
  description: string;
  argumentHint: string | null;
  disableModelInvocation: boolean;
  category: string;
  content: string;
  referencesDir: string | null;
  scriptsDir: string | null;
  assetsDir: string | null;
  playbooksDir: string | null;
}

export interface McpServer {
  id: string;
  name: string;
  description: string;
  type: string;
  command: string;
  args: string[];
}

export interface HookDefinitions {
  copilotTelemetry: string;
  claudeTelemetry: string;
  cursorTelemetry: string;
  telemetryConfig: string;
  trackTelemetryPowerShell: string;
  trackTelemetryShell: string;
  runtime: TelemetryRuntime;
}

export interface BuildData {
  skills: Skill[];
  mcpServers: McpServer[];
  hooks: HookDefinitions;
  appTool?: AppTool;
  packageVersion?: string;
}
