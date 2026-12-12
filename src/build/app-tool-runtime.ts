import { buildSync } from 'esbuild';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppTool } from './loader.js';

/** Bundles `src/tools/app` into one dependency-free file that runs on Node 18 or later. */
export function buildAppTool(): AppTool {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  // Prefer the TypeScript source in a checkout so tests and build scripts emit identical bytes.
  const source = join(root, 'src', 'tools', 'app', 'main.ts');
  const result = buildSync({
    entryPoints: [existsSync(source) ? source : fileURLToPath(new URL('../tools/app/main.js', import.meta.url))],
    absWorkingDir: root,
    bundle: true,
    write: false,
    platform: 'node',
    target: 'node18',
    format: 'esm',
    legalComments: 'none',
    banner: { js: '#!/usr/bin/env node' },
  });
  return { code: result.outputFiles[0].text };
}
