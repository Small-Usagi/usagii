import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The stylesheet entry: an ordered `@import` manifest. */
export const INDEX_CSS_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../src/styles/index.css',
);

const IMPORT_RE = /^@import\s+["']([^"']+)["']([^;\n]*);[ \t]*(?:\n|$)/gm;

/**
 * The text of a stylesheet with every relative `@import` replaced, in place and recursively, by the
 * imported file, so tests assert against the whole cascade in order. Package imports
 * (`tailwindcss/...`) stay as they are. A missing file throws, and so does a relative import with a
 * layer, `supports()` or media condition, because inlining it would drop that condition.
 */
export function readStyles(entryPath: string = INDEX_CSS_PATH): string {
  return readFileSync(entryPath, 'utf8').replace(
    IMPORT_RE,
    (statement: string, specifier: string, condition: string) => {
      if (!specifier.startsWith('.')) return statement;
      if (condition.trim() !== '') {
        throw new Error(`${entryPath}: cannot inline conditional ${statement.trim()}`);
      }
      return `${readStyles(resolve(dirname(entryPath), specifier))}\n`;
    },
  );
}
