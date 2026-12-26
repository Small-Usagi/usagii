import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Drift audit item 1: the UI has one primitives layer, `src/primitives/`.
 * The old `src/components/primitives/` folder is gone, and nothing may bring it back.
 */
const UI_ROOT = join(import.meta.dir, '..');
const LEGACY = /components\/primitives/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

describe('one primitives layer', () => {
  test('the old components/primitives folder does not exist', () => {
    expect(existsSync(join(UI_ROOT, 'src/components/primitives'))).toBe(false);
  });

  test('no source or test file imports from components/primitives', () => {
    const offenders: string[] = [];
    const spec = /(?:from|import|import\(|module\()\s*['"]([^'"]+)['"]/g;
    for (const file of [
      ...sourceFiles(join(UI_ROOT, 'src')),
      ...sourceFiles(join(UI_ROOT, 'test')),
    ]) {
      for (const match of readFileSync(file, 'utf8').matchAll(spec)) {
        if (LEGACY.test(match[1] ?? '')) offenders.push(`${relative(UI_ROOT, file)}: ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // Drift audit item 11: `@primitive` marks primitives, registries and lib services only, so a primitive audit
  // can trust it; feature modules use `@feature`, and inline chat blocks `@block`.
  test('feature, component and page modules are not tagged @primitive', () => {
    const tagged: string[] = [];
    for (const dir of ['features', 'components', 'pages']) {
      for (const file of sourceFiles(join(UI_ROOT, 'src', dir))) {
        if (/^\s*(?:\/\*\*|\*)\s*@primitive\b/m.test(readFileSync(file, 'utf8'))) {
          tagged.push(relative(UI_ROOT, file));
        }
      }
    }
    expect(tagged).toEqual([]);
  });
});
