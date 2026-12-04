import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SKIP = new Set(['.git', 'node_modules', 'bin', 'obj', '.venv', 'venv', '__pycache__', '.azure', '.azure-functions', 'dist', '.vs', '.vscode', 'target']);

interface WalkOptions {
  maxDepth?: number;
  maxFiles?: number;
  include?: (file: string) => boolean;
}

export function walkProjectFiles(root: string, { maxDepth = Infinity, maxFiles = Infinity, include }: WalkOptions = {}): string[] {
  const files: string[] = [];
  const visit = (directory: string, depth: number): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (files.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth && !SKIP.has(entry.name)) visit(full, depth + 1);
      } else if (entry.isFile() && (!include || include(entry.name))) {
        files.push(relative(root, full).split(sep).join('/'));
      }
    }
  };
  visit(root, 0);
  return files.sort();
}

export function readSmallProjectFile(file: string): string | null {
  try {
    if (statSync(file).size > 512 * 1024) return null;
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}
