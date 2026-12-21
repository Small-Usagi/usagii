/**
 * Runs the UI test files in one of two lanes:
 *  - `logic`: pure `*.test.ts` files (no JSX, no per-file DOM state). They share
 *    one process (`--no-isolate`), like `test:core`, which is much faster.
 *  - `dom`: `*.test.tsx` files. They share one happy-dom `document`, so each
 *    file keeps its own isolated global (`--isolate`).
 * A `*.test.ts` file that needs DOM isolation must be renamed to `*.test.tsx`.
 */
import { readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const lane = process.argv[2];
if (lane !== 'logic' && lane !== 'dom') {
  console.error('usage: bun run scripts/test-ui.ts <logic|dom>');
  process.exit(2);
}

const root = join(import.meta.dir, '..', 'packages', 'ui');
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(p);
    return [p];
  });
}
const files = walk(root)
  .filter((f) => /\.(test|spec)\.tsx?$/.test(f))
  .filter((f) => !f.endsWith('.integration.test.ts'))
  .filter((f) => (lane === 'dom' ? f.endsWith('.tsx') : f.endsWith('.ts')))
  .map((f) => (isAbsolute(f) ? f : `./${f}`));

if (files.length === 0) {
  console.log(`no ${lane} UI tests found`);
  process.exit(0);
}
// Spawn the running bun binary, not `bun` from PATH: on Windows that resolves
// to the npm `bun.cmd` shim, and cmd.exe's 8191-character command line can't
// hold every DOM test path ("The command line is too long").
const proc = Bun.spawn(
  [
    process.execPath,
    'test',
    '--parallel=6',
    lane === 'dom' ? '--isolate' : '--no-isolate',
    '--timeout=15000',
    ...files,
  ],
  { stdout: 'inherit', stderr: 'inherit', stdin: 'inherit' },
);
process.exit(await proc.exited);
