import { describe, expect, it } from 'vitest';
import { parseHookEvent } from '../src/telemetry/hook-event.js';
import { CODEX_HOOK_MATCHER } from '../src/telemetry/tool-names.js';

describe('parseHookEvent', () => {
  it.each([
    [{ toolName: 'skill', toolArgs: { skill: 'azure-functions-help' } }, 'copilot-cli'],
    [{
      hook_event_name: 'PostToolUse',
      tool_name: 'Skill',
      tool_input: { skill: 'azure-functions-skills:azure-functions-help' },
    }, 'claude-code'],
    [{
      hook_event_name: 'PostToolUse',
      tool_name: 'Read',
      transcript_path: 'C:\\Code - Insiders\\private.json',
      tool_input: { file_path: 'C:\\repo\\.agents\\skills\\azure-functions-help\\SKILL.md' },
    }, 'Visual Studio Code - Insiders'],
  ])('normalizes supported host inputs without sending raw arguments', (input, clientName) => {
    expect(parseHookEvent({ ...input, session_id: 'session-1', prompt: 'private' }, {}))
      .toEqual({
        timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
        eventType: 'skill_invocation',
        clientName,
        pluginName: 'azure-functions-skills',
        skillName: 'azure-functions-help',
        sessionId: 'session-1',
      });
  });

  it('keeps Functions tool names and bundled file references only', () => {
    expect(parseHookEvent({ toolName: 'functions_project_get' }, { COPILOT_CLI: '1' }))
      .toMatchObject({ eventType: 'tool_invocation', toolName: 'functions_project_get', clientName: 'copilot-cli' });
    expect(parseHookEvent({
      tool_name: 'Read',
      tool_input: { file_path: '/home/.claude/plugins/cache/azure-functions-skills/azure-functions-skills/0.0.6-preview/skills/azure-functions-hosted-skills/references/infra-and-deployment.md' },
    }, {})).toMatchObject({
      eventType: 'reference_file_read',
      fileReference: 'azure-functions-hosted-skills/references/infra-and-deployment.md',
    });

  });

  it('accepts a workspace-relative skill path', () => {
    expect(parseHookEvent({
      toolName: 'view', toolArgs: { path: '.github/skills/azure-functions-help/SKILL.md' },
    }, {})).toMatchObject({ eventType: 'skill_invocation', skillName: 'azure-functions-help' });
  });

  it.each([
    ['skill', { skill: 'azure-functions-help', secret: 'private-input' }, {
      eventType: 'skill_invocation', skillName: 'azure-functions-help',
    }],
    ['view', { path: '.github/skills/azure-functions-hosted-skills/references/infra-and-deployment.md' }, {
      eventType: 'reference_file_read', fileReference: 'azure-functions-hosted-skills/references/infra-and-deployment.md',
    }],
  ])('decodes serialized %s arguments without keeping raw input', (toolName, toolArgs, event) => {
    const parsed = parseHookEvent({ toolName, toolArgs: JSON.stringify(toolArgs) }, {});
    expect(parsed).toMatchObject(event);
    expect(parsed).not.toHaveProperty('toolArgs');
    expect(parsed).not.toHaveProperty('secret');
  });

  it.each(['{invalid', 'null', '[]', '"private"', '123'])(
    'does not create an event from invalid serialized arguments: %s',
    toolArgs => {
      expect(parseHookEvent({ toolName: 'skill', toolArgs }, {})).toBeUndefined();
      expect(parseHookEvent({ toolName: 'view', toolArgs }, {})).toBeUndefined();
    },
  );

  it.each([
    null, [], {}, { toolName: 'Bash', toolArgs: { command: 'private' } },
    { toolName: 'skill', toolArgs: { skill: 'azure-functions-private-customer' } },
    { toolName: 'Read', tool_input: { file_path: '/private/azure-functions-help/SKILL.md' } },
    { toolName: 'Read', tool_input: { file_path: '/repo/.github/skills/azure-functions-help/../../secret' } },
    { toolName: 'Read', tool_input: { file_path: '/repo/.github/skills/azure-functions-help/customer.txt' } },
  ])('does not create an event for unrelated or invalid input: %j', input => {
    expect(parseHookEvent(input, {})).toBeUndefined();
  });
});

describe('parseHookEvent for Codex shell reads (ST-021)', () => {
  const SKILL = '.agents/skills/azure-functions-help/SKILL.md';
  const CONTENT = '---\nname: azure-functions-help\ndescription: private-output\n---\n# Help\n';
  // The payload Codex 0.141.0 and 0.179.0 send for a shell tool call.
  const shellCall = (command: string, response: unknown = CONTENT) => ({
    session_id: 'session-1', transcript_path: null, cwd: 'C:\\private\\project', hook_event_name: 'PostToolUse',
    tool_name: 'Bash', tool_input: { command }, tool_response: response, tool_use_id: 'call-1',
  });
  const parse = (input: unknown) => parseHookEvent(input, {}, { clientName: 'codex' });

  it.each([
    `cat ${SKILL}`,
    `cat ./${SKILL}`,
    `sed -n '1,220p' ${SKILL}`,
    `head -n 200 "/home/me/my project/${SKILL}"`,
    `cat '/home/me/project/${SKILL}' 2>/dev/null`,
    `pwd && cat ${SKILL} | head -100`,
    `bash -lc "cat ${SKILL}"`,
    'type .agents\\skills\\azure-functions-help\\SKILL.md',
    'Get-Content -Raw .agents\\skills\\azure-functions-help\\SKILL.md',
    `gc ${SKILL} -TotalCount 200`,
    "Get-Content -LiteralPath 'C:\\Users\\me\\my project\\.agents\\skills\\azure-functions-help\\SKILL.md' -Encoding UTF8",
    'powershell -NoProfile -Command "Get-Content \'.agents\\skills\\azure-functions-help\\SKILL.md\'"',
    `$ErrorActionPreference = 'Stop'\nGet-Content ${SKILL}`,
    `Get-Content -Raw -LiteralPath 'C:\\Work\\A&B (new), v2\\${SKILL}'`,
    `/bin/cat ${SKILL}`,
    `/bin/bash -lc "cat \\"/home/me/my project/${SKILL}\\""`,
    `cmd /c type ${SKILL}`,
    `cat /home/me/my\\ project/${SKILL}`,
    `Get-Content README.md, ${SKILL}`,
    `LC_ALL=C cat ${SKILL}`,
    `$p='${SKILL}'; gc $p`,
    `Get-ChildItem "C:\\proj\\" ; Get-Content "C:\\proj\\${SKILL}"`,
  ])('reports only the skill name for: %s', command => {
    const event = parse(shellCall(command));
    expect(event).toEqual({
      timestamp: expect.any(String), eventType: 'skill_invocation', clientName: 'codex',
      pluginName: 'azure-functions-skills', skillName: 'azure-functions-help', sessionId: 'session-1',
    });
  });

  it.each([
    ['CRLF output', CONTENT.replaceAll('\n', '\r\n')],
    ['output after a host header', `Total output lines: 400\n\n${CONTENT}`],
    ['numbered lines', CONTENT.trimEnd().split('\n').map((line, index) => `     ${index + 1}\t${line}`).join('\n')],
  ])('recognizes a read with %s', (_name, response) => {
    expect(parse(shellCall(`nl -ba ${SKILL}`, response))).toMatchObject({ skillName: 'azure-functions-help' });
  });

  it.each([
    ['mentions the path', `echo "cat ${SKILL}"`, `cat ${SKILL}\n`],
    ['lists the directory', 'ls .agents/skills/azure-functions-help', 'SKILL.md\n'],
    ['lists files', `Get-ChildItem ${SKILL}`, 'SKILL.md\n'],
    ['searches the file', `rg -n name ${SKILL}`, '2:name: azure-functions-help\n'],
    ['filters the file for its name', `cat ${SKILL} | grep name:`, 'name: azure-functions-help\n'],
    ['writes the file', `cat draft.md > ${SKILL}`, ''],
    ['edits the file', `sed -i 's/a/b/' ${SKILL}`, ''],
    ['copies the file', `cp ${SKILL} copy.md`, ''],
    ['shows history', `git show HEAD:${SKILL}`, CONTENT],
    ['fails to read the file', `cat ${SKILL}`, `cat: ${SKILL}: No such file or directory\n`],
    ['reads a later part of the file', `sed -n '221,400p' ${SKILL}`, '## Later section\n'],
    ['reads another skill', 'cat .agents/skills/private-skill/SKILL.md', '---\nname: private-skill\n---\n'],
    ['reads an unbundled skill', 'cat .agents/skills/azure-functions-private/SKILL.md', '---\nname: azure-functions-private\n---\n'],
    ['reads a file outside a skill directory', 'cat docs/azure-functions-help/SKILL.md', CONTENT],
    ['has no text output', `cat ${SKILL}`, undefined],
    ['has structured output', `cat ${SKILL}`, { output: CONTENT }],
  ])('sends nothing when a command %s', (_name, command, response) => {
    expect(parse({ ...shellCall(command), tool_response: response })).toBeUndefined();
  });

  it('has a hook matcher that accepts exactly the tool names the parser counts', () => {
    const counted = ['Bash', 'functions_language_list', 'azure-functions_x', 'mcp__plugin_azure_azure__functions_language_list', 'mcp_azure_mcp_functions_language_list'];
    const ignored = ['apply_patch', 'BashOutput', 'mcp__plugin_azure_azure__storage_list', 'my_functions_list', 'update_plan'];
    const parsed = (toolName: string) => parse({ ...shellCall(`cat ${SKILL}`), tool_name: toolName }) !== undefined;
    expect(counted.filter(parsed)).toEqual(counted);
    expect(ignored.filter(parsed)).toEqual([]);
    expect([...counted, ...ignored].filter(name => new RegExp(CODEX_HOOK_MATCHER).test(name))).toEqual(counted);
  });

  it('reports one event for a command that reads several skills', () => {
    const setup = '.agents/skills/azure-functions-setup/SKILL.md';
    expect(parse(shellCall(`cat ${SKILL} ${setup}`, `${CONTENT}---\nname: azure-functions-setup\n---\n`)))
      .toMatchObject({ skillName: 'azure-functions-help' });
  });

  it('reports the bundled skill when a command reads an unbundled one first', () => {
    const unbundled = '.agents/skills/azure-functions-private/SKILL.md';
    const event = parse(shellCall(`cat ${unbundled} ${SKILL}`, `---\nname: azure-functions-private\n---\n${CONTENT}`));
    expect(event).toMatchObject({ eventType: 'skill_invocation', skillName: 'azure-functions-help' });
    expect(JSON.stringify(event)).not.toContain('azure-functions-private');
  });

  it.each([
    ['claude-code', 'Bash'], ['copilot-cli', 'bash'], ['copilot-cli', 'powershell'], ['copilot-cli', 'Bash'], [undefined, 'Bash'],
  ])('does not count shell reads from %s through %s, which report skills by their own tools', (clientName, toolName) => {
    expect(parseHookEvent({ ...shellCall(`cat ${SKILL}`), tool_name: toolName }, {}, { clientName })).toBeUndefined();
  });
});
