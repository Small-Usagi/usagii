/**
 * Runs one interleaved slice of the integration suite (`*.integration.test.ts`), so CI can spread it over
 * several jobs. Usage: `bun run scripts/test-integration.ts i/n` (for example `1/2`). Every file lands in
 * exactly one slice. Same flags as `bun run test:integration`.
 */
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const m = /^(\d+)\/(\d+)$/.exec(process.argv[2] ?? '');
const index = m ? Number(m[1]) : 0;
const count = m ? Number(m[2]) : 0;
if (!m || count < 1 || index < 1 || index > count) {
  console.error('usage: bun run scripts/test-integration.ts <i/n>  (1 <= i <= n)');
  process.exit(2);
}

const root = join(import.meta.dir, '..');
const skip = new Set(['node_modules', '.git', 'target']);
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return skip.has(e.name) ? [] : walk(p);
    return [p];
  });
}
const files = walk(root)
  .filter((f) => f.includes('.integration.test'))
  .sort()
  .filter((_, i) => i % count === index - 1)
  .map((f) => `./${relative(root, f).split('\\').join('/')}`);

if (files.length === 0) {
  console.log(`no integration tests in slice ${index}/${count}`);
  process.exit(0);
}
const proc = Bun.spawn(
  [
    process.execPath,
    'test',
    '--config=./bunfig.integration.toml',
    '--isolate',
    '--timeout=30000',
    ...files,
  ],
  { cwd: root, stdout: 'inherit', stderr: 'inherit', stdin: 'inherit' },
);
process.exit(await proc.exited);
