import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { INDEX_CSS_PATH, readStyles } from './helpers/read-styles';

const dirs: string[] = [];

function sheets(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-read-styles-'));
  dirs.push(dir);
  for (const [name, css] of Object.entries(files)) writeFileSync(join(dir, name), css, 'utf8');
  return join(dir, 'index.css');
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('readStyles', () => {
  test('inlines relative imports recursively, in order, and keeps package imports', () => {
    const entry = sheets({
      'index.css':
        '@import "tailwindcss/theme.css" layer(theme);\n@import "./a.css";\n@import "./b.css";\n',
      'a.css': '@import "./c.css";\n.a {}\n',
      'b.css': '.b {}\n',
      'c.css': '.c {}\n',
    });
    expect(readStyles(entry).replace(/\n+/g, '\n')).toBe(
      '@import "tailwindcss/theme.css" layer(theme);\n.c {}\n.a {}\n.b {}\n',
    );
  });

  test('inlines relative imports with CRLF line endings', () => {
    const entry = sheets({
      'index.css': '@import "./a.css";\r\n@import "./b.css";\r\n',
      'a.css': '.a {}\r\n',
      'b.css': '.b {}\r\n',
    });
    expect(readStyles(entry).replace(/\r?\n+/g, '\n')).toBe('.a {}\n.b {}\n');
  });

  test('throws for a missing file, a circular import, and a conditional relative import', () => {
    expect(() => readStyles(sheets({ 'index.css': '@import "./gone.css";\n' }))).toThrow();
    expect(() =>
      readStyles(
        sheets({
          'index.css': '@import "./a.css";\n',
          'a.css': '@import "./b.css";\n',
          'b.css': '@import "./a.css";\n',
        }),
      ),
    ).toThrow('circular stylesheet @import');
    expect(() =>
      readStyles(sheets({ 'index.css': '@import "./a.css" layer(x);\n', 'a.css': '' })),
    ).toThrow('cannot inline conditional');
  });

  test('index.css is a pure manifest that imports every stylesheet in the folder once', async () => {
    const manifest = (await Bun.file(INDEX_CSS_PATH).text()).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(manifest).not.toContain('{');
    const imported = [...manifest.matchAll(/@import "\.\/([^"]+)";/g)].map((m) => m[1] ?? '');
    const onDisk = readdirSync(dirname(INDEX_CSS_PATH)).filter(
      (name) => name.endsWith('.css') && name !== basename(INDEX_CSS_PATH),
    );
    expect(imported.toSorted()).toEqual(onDisk.toSorted());
    expect(readStyles()).not.toMatch(/@import\s+["']\./);
  });
});
