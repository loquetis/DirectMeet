import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');

function read(relativePath: string): string {
  return readFileSync(path.join(root, relativePath), 'utf8');
}

describe('spotlight removal', () => {
  it('removes spotlight UI, layout state, and styles', () => {
    const files = [
      'src/App.tsx',
      'src/components/VideoTile.tsx',
      'src/styles/app.css',
      'README.md',
    ];
    for (const file of files) {
      expect(read(file).toLowerCase()).not.toMatch(/spotlight/);
    }
  });
});
