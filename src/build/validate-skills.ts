#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findLearn, LEARN_INDEX_FILE, loadLearnIndex, type LearnIndex } from '../tools/app/learn.js';
import { parseMarkdownFrontmatter } from './loader.js';

export interface SkillValidationError {
  skillId?: string;
  file?: string;
  message: string;
}

export interface SkillValidationResult {
  valid: boolean;
  errors: SkillValidationError[];
}

const REQUIRED_SKILL_FILES = ['SKILL.md'] as const;
const MAX_SKILL_DESCRIPTION_LENGTH = 1024;
const LEARN_REFERENCE = /\blearn:[a-z0-9_-]+(?:\/[a-z0-9_-]+)*(?:\.md)?(?:#[a-z0-9_-]*)?/gi;

function* markdownPaths(root: string, dir = ''): Generator<string> {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const file = posix.join(dir, entry.name);
    if (entry.isDirectory()) yield* markdownPaths(root, file);
    else if (entry.isFile() && /\.md$/i.test(entry.name)) yield file;
  }
}

function validateLearnReferences(skillDir: string, skillId: string): SkillValidationError[] {
  const cacheFile = `assets/${LEARN_INDEX_FILE}`;
  let index: LearnIndex | undefined;
  try {
    index = loadLearnIndex(join(skillDir, 'assets'));
  } catch (error) {
    return [{ skillId, file: cacheFile, message: `Cannot read Learn cache: ${String(error)}. Run npm run generate:docs-index.` }];
  }
  if (!index) return [{ skillId, file: cacheFile, message: 'Missing Learn cache. Run npm run generate:docs-index.' }];

  const errors: SkillValidationError[] = [];
  for (const file of markdownPaths(skillDir)) {
    const lines = readFileSync(join(skillDir, file), 'utf-8').split('\n');
    for (const [line, text] of lines.entries()) {
      for (const [id] of text.matchAll(LEARN_REFERENCE)) {
        if (!findLearn(index, id)) {
          errors.push({ skillId, file, message: `Unresolved Learn reference on line ${line + 1}: ${id}` });
        }
      }
    }
  }
  return errors;
}

export function validateSkills(skillsDir: string): SkillValidationResult {
  const errors: SkillValidationError[] = [];

  if (!existsSync(skillsDir) || !statSync(skillsDir).isDirectory()) {
    return {
      valid: false,
      errors: [{ message: `Skills directory does not exist: ${skillsDir}` }],
    };
  }

  const skillDirs = readdirSync(skillsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();

  for (const dirName of skillDirs) {
    const skillDir = join(skillsDir, dirName);
    if (dirName === 'azure-functions') errors.push(...validateLearnReferences(skillDir, dirName));
    for (const file of REQUIRED_SKILL_FILES) {
      const filePath = join(skillDir, file);
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        errors.push({
          skillId: dirName,
          file,
          message: `Missing required file: ${file}`,
        });
      }
    }

    const skillMarkdownPath = join(skillDir, 'SKILL.md');
    if (existsSync(skillMarkdownPath)) {
      const { frontmatter } = parseMarkdownFrontmatter(readFileSync(skillMarkdownPath, 'utf-8'));
      const declaredName = frontmatter.name || '';
      if (!declaredName) {
        errors.push({
          skillId: dirName,
          file: 'SKILL.md',
          message: 'Missing required skill name in SKILL.md frontmatter',
        });
      } else if (declaredName !== dirName) {
        errors.push({
          skillId: declaredName,
          file: 'SKILL.md',
          message: `Skill name '${declaredName}' does not match directory '${dirName}'`,
        });
      }

      const descriptionLength = frontmatter.description?.length ?? 0;
      if (descriptionLength > MAX_SKILL_DESCRIPTION_LENGTH) {
        errors.push({
          skillId: declaredName || dirName,
          file: 'SKILL.md',
          message: `Skill description must be at most ${MAX_SKILL_DESCRIPTION_LENGTH} characters (found ${descriptionLength})`,
        });
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

function runCli(): void {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const root = join(__dirname, '..', '..');
  const skillsDir = process.argv[2] || join(root, 'templates', 'skills');
  const result = validateSkills(skillsDir);

  if (result.valid) {
    console.log(`✅ Skill templates are valid: ${skillsDir}`);
    return;
  }

  console.error(`❌ Skill template validation failed: ${skillsDir}`);
  for (const error of result.errors) {
    const prefix = [error.skillId, error.file].filter(Boolean).join(' / ');
    console.error(`- ${prefix ? `${prefix}: ` : ''}${error.message}`);
  }
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
