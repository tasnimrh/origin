import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');

describe('frozen evaluation set', () => {
  it('matches the hashes recorded when it was frozen', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'eval/MANIFEST.json'), 'utf8')) as { files: Record<string, string> };
    for (const [file, hash] of Object.entries(manifest.files)) {
      const actual = createHash('sha256').update(readFileSync(join(root, file), 'utf8')).digest('hex');
      expect(actual, file).toBe(hash);
    }
  });
});
