import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { validateSkills } from '../src/build/validate-skills.js';
import type { LearnIndex } from '../src/tools/app/learn.js';
import { createTempDir, removeDir } from './helpers/fs.js';

let fixtureDir = '';

function createFixture(): string {
  fixtureDir = createTempDir('af-skills-validation-');
  const skillsDir = join(fixtureDir, 'skills');
  mkdirSync(skillsDir, { recursive: true });
  return skillsDir;
}

function writeSkill(
  skillsDir: string,
  dirName: string,
  options: { frontmatterName?: string; includeFrontmatter?: boolean; description?: string } = {},
): void {
  const skillDir = join(skillsDir, dirName);
  mkdirSync(skillDir, { recursive: true });
  const includeFrontmatter = options.includeFrontmatter ?? true;
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    includeFrontmatter
      ? `---\nname: ${options.frontmatterName || dirName}\ntitle: ${dirName}\ndescription: "${options.description ?? dirName}"\ncategory: test\n---\n\n# ${dirName}\n`
      : `# ${dirName}\n`,
  );
}

afterEach(() => {
  removeDir(fixtureDir);
  fixtureDir = '';
});

describe('validateSkills', () => {
  it('checks nested Markdown for Learn article and section references, accepting aliases', () => {
    const skillsDir = createFixture();
    writeSkill(skillsDir, 'azure-functions');
    const skillDir = join(skillsDir, 'azure-functions');
    const index: LearnIndex = {
      schemaVersion: 1,
      source: { repository: 'test', commit: 'test', generatedAt: 'test', license: 'test', attribution: 'test' },
      articles: [{
        id: 'service/guide', title: 'Guide', url: 'https://example.test/guide',
        sections: [{ id: 'example_section', aliases: ['example-section'], title: 'Example', text: 'Text' }],
      }],
    };
    mkdirSync(join(skillDir, 'assets'));
    writeFileSync(join(skillDir, 'assets', 'learn-index.json.gz'), gzipSync(JSON.stringify(index)));
    const referenceDir = join(skillDir, 'references', 'migrate');
    mkdirSync(referenceDir, { recursive: true });
    writeFileSync(join(referenceDir, 'guide.md'), [
      'Get `learn:service/guide` or `learn:service/guide#example_section` (`learn:service/guide#example-section`).',
      'Missing: `learn:absent` and `learn:service/guide#absent`.',
      'Syntax: `learn:<article>#<section>`.',
    ].join('\n'));

    const result = validateSkills(skillsDir);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      { skillId: 'azure-functions', file: 'references/migrate/guide.md', message: 'Unresolved Learn reference on line 2: learn:absent' },
      { skillId: 'azure-functions', file: 'references/migrate/guide.md', message: 'Unresolved Learn reference on line 2: learn:service/guide#absent' },
    ]);
  });

  it('reports a missing Learn cache when validating the Azure Functions skill', () => {
    const skillsDir = createFixture();
    writeSkill(skillsDir, 'azure-functions');
    expect(validateSkills(skillsDir)).toEqual({
      valid: false,
      errors: [{ skillId: 'azure-functions', file: 'assets/learn-index.json.gz', message: 'Missing Learn cache. Run npm run generate:docs-index.' }],
    });
  });

  it('accepts valid skill templates', () => {
    const skillsDir = createFixture();
    writeSkill(skillsDir, 'first-skill');
    writeSkill(skillsDir, 'second-skill');

    const result = validateSkills(skillsDir);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('accepts skill templates without skill.yaml or graph.yaml', () => {
    const skillsDir = createFixture();
    writeSkill(skillsDir, 'metadata-in-skill-md');

    const result = validateSkills(skillsDir);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('accepts a description with exactly 1024 characters', () => {
    const skillsDir = createFixture();
    writeSkill(skillsDir, 'at-limit', { description: 'a'.repeat(1024) });

    expect(validateSkills(skillsDir)).toEqual({ valid: true, errors: [] });
  });

  it('reports a description with more than 1024 characters', () => {
    const skillsDir = createFixture();
    writeSkill(skillsDir, 'over-limit', { description: 'a'.repeat(1025) });

    expect(validateSkills(skillsDir)).toEqual({
      valid: false,
      errors: [{
        skillId: 'over-limit',
        file: 'SKILL.md',
        message: 'Skill description must be at most 1024 characters (found 1025)',
      }],
    });
  });

  it('reports skill IDs that do not match directory names', () => {
    const skillsDir = createFixture();
    writeSkill(skillsDir, 'directory-name', { frontmatterName: 'different-id' });

    const result = validateSkills(skillsDir);

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        skillId: 'different-id',
        file: 'SKILL.md',
        message: expect.stringContaining('does not match directory'),
      }),
    ]));
  });

  it('reports missing SKILL.md frontmatter name', () => {
    const skillsDir = createFixture();
    writeSkill(skillsDir, 'missing-frontmatter', { includeFrontmatter: false });

    const result = validateSkills(skillsDir);

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({
        skillId: 'missing-frontmatter',
        file: 'SKILL.md',
        message: expect.stringContaining('Missing required skill name'),
      }),
    ]));
  });
});
