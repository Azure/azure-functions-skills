import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const GO_MIGRATION_DIR = join(
  import.meta.dirname, '..', 'templates', 'skills', 'azure-functions', 'references', 'migrate', 'custom-handlers-to-go',
);

describe('Go custom-handler migration guidance', () => {
  it('separates the runnable baseline, migration candidate, and cutover', () => {
    const conversion = readFileSync(join(GO_MIGRATION_DIR, 'conversion.md'), 'utf-8');
    const validation = readFileSync(join(GO_MIGRATION_DIR, 'validation.md'), 'utf-8');

    expect(conversion).toContain('runnable baseline');
    expect(conversion).toContain('isolated migration candidate');
    expect(conversion).toContain('Do not permanently retire the baseline metadata');
    expect(validation).toContain('Validate the isolated migration candidate');
    expect(validation).toContain('Cutover is a separate approval');
    expect(conversion).toContain('until the approved rollback window is explicitly closed');
    expect(validation).toContain('until the approved rollback window closes');
  });
});