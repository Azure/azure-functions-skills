import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { loadStarterConfig } from '../src/starter/config.js';
import { ROOT, TOOLS } from './helpers/starter.js';

describe('starter tool-install table (ST-004)', () => {
  it('has no command where the setup skill gives no single command', () => {
    expect(TOOLS.tools.func.commands.windows).toBeNull();
    for (const tool of Object.values(TOOLS.tools)) expect(tool.commands.linux).toBeNull();
  });

  it('covers every tool that a bundle lists, with Node.js first for the functions bundle', () => {
    const config = loadStarterConfig(join(ROOT, 'starter.config.json'));
    for (const bundle of Object.values(config.bundles)) {
      for (const tool of bundle.tools) expect(TOOLS.tools[tool], tool).toBeDefined();
    }
    expect(config.bundles.functions.tools[0]).toBe('node');
  });

  it('never adds agreement-acceptance or elevation flags', () => {
    for (const tool of Object.values(TOOLS.tools)) {
      for (const command of Object.values(tool.commands)) {
        if (command !== null) expect(command).not.toMatch(/--accept-|--silent|sudo|-Verb RunAs/i);
      }
    }
  });
});
