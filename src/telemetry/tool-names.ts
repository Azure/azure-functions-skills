/** Tool names that can produce a usage event. The hook parser, the sender, and the Codex hook matcher share this rule. */
const FUNCTIONS_TOOL_PREFIXES = [
  'functions_',
  'azure-functions',
  'mcp__plugin_azure_azure__functions_',
  'mcp_azure_mcp_functions_',
] as const;

export const CODEX_SHELL_TOOL = 'Bash';

export function isFunctionsToolName(toolName: string): boolean {
  return FUNCTIONS_TOOL_PREFIXES.some(prefix => toolName.startsWith(prefix));
}

export const CODEX_HOOK_MATCHER = `^(${CODEX_SHELL_TOOL}$|${FUNCTIONS_TOOL_PREFIXES.join('|')})`;
