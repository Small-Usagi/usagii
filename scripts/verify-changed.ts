import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

/** Files Biome handles that the working tree changed relative to HEAD (staged, unstaged, untracked). */
const BIOME_FILE_RE = /\.(?:[cm]?[jt]sx?|jsonc?|css)$/;
const OXLINT_FILE_RE = /\.[cm]?[jt]sx?$/;
const TEST_FILE_RE = /\.test\.tsx?$/;
const INTEGRATION_FILE_RE = /\.integration\.test\.tsx?$/;
const RELATIVE_PATH_RE = /['"`](\.{1,2}\/[^'"`\n]+)['"`]/g;

/** Most tests one run starts on top of the test files that were edited themselves. */
export const MAX_MAPPED_TESTS = 12;

function gitLines(args: readonly string[]): string[] {
  const result = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString()}`);
  }
  return result.stdout
    .toString()
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function changedFiles(): string[] {
  const tracked = gitLines(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD']);
  const untracked = gitLines(['ls-files', '--others', '--exclude-standard']);
  return [...new Set([...tracked, ...untracked])].filter((file) => existsSync(file));
}

export function changedBiomeFiles(): string[] {
  return changedFiles().filter((file) => BIOME_FILE_RE.test(file));
}

/** A path without its extension and without a trailing `/index`, so `./x`, `./x.ts` and `./x/index` agree. */
function moduleKey(path: string): string {
  return path.replace(/\.[cm]?[jt]sx?$/, '').replace(/\/index$/, '');
}

function baseName(path: string): string {
  return posix.basename(path).replace(/(?:\.integration)?(?:\.test)?\.[cm]?[jt]sx?$/, '');
}

export interface TestSelection {
  run: string[];
  /** Related tests this run leaves out: over the cap, or integration tests that only import a change. */
  skipped: string[];
}

/**
 * The tests directly tied to the changed files, closest first: edited tests (always run), tests named after
 * a changed file, tests that mention its relative path (an import, or a path constant passed to `import()`),
 * and for stylesheets the tests that name the sheet or read them all through `helpers/read-styles`.
 */
export function selectDirectTests(
  changed: readonly string[],
  tests: ReadonlyMap<string, string>,
  limit = MAX_MAPPED_TESTS,
): TestSelection {
  const changedSet = new Set(changed);
  const sources = changed.filter((file) => OXLINT_FILE_RE.test(file) && !TEST_FILE_RE.test(file));
  const keys = new Set(sources.map(moduleKey));
  const names = new Set(sources.map(baseName));
  names.delete('index');
  const sheets = changed.filter((file) => file.endsWith('.css')).map((f) => posix.basename(f));

  const edited: string[] = [];
  const named: string[] = [];
  const importing: string[] = [];
  const skipped: string[] = [];
  for (const [file, text] of tests) {
    if (changedSet.has(file)) {
      edited.push(file);
      continue;
    }
    if (names.has(baseName(file))) {
      named.push(file);
      continue;
    }
    const dir = posix.dirname(file);
    const mentionsSource = [...text.matchAll(RELATIVE_PATH_RE)].some((match) =>
      keys.has(moduleKey(posix.join(dir, match[1] ?? ''))),
    );
    const readsSheet =
      sheets.length > 0 &&
      (text.includes('helpers/read-styles') || sheets.some((sheet) => text.includes(sheet)));
    if (!mentionsSource && !readsSheet) continue;
    (INTEGRATION_FILE_RE.test(file) ? skipped : importing).push(file);
  }
  const mapped = [...named, ...importing];
  return {
    run: [...edited, ...mapped.slice(0, limit)],
    skipped: [...mapped.slice(limit), ...skipped],
  };
}

/** The same runner flags as `test:core`, `test:ui:changed` and `test:integration` in package.json. */
export function testCommands(files: readonly string[]): string[][] {
  const paths = (match: (file: string) => boolean) => files.filter(match).map((f) => `./${f}`);
  const isIntegration = (file: string) => INTEGRATION_FILE_RE.test(file);
  const isUi = (file: string) => file.startsWith('packages/ui/');
  const suites: [string[], string[]][] = [
    [
      ['--parallel=6', '--no-isolate', '--timeout=15000'],
      paths((f) => !isIntegration(f) && !isUi(f)),
    ],
    [['--parallel=6', '--isolate', '--timeout=15000'], paths((f) => !isIntegration(f) && isUi(f))],
    [
      ['--config=./bunfig.integration.toml', '--isolate', '--timeout=30000'],
      paths((f) => isIntegration(f)),
    ],
  ];
  return suites
    .filter(([, suite]) => suite.length > 0)
    .map(([flags, suite]) => ['bun', 'test', ...flags, ...suite]);
}

async function run(cmd: readonly string[]): Promise<number> {
  const proc = Bun.spawn([...cmd], { stdio: ['inherit', 'inherit', 'inherit'] });
  return await proc.exited;
}

/**
 * Inner loop for the working tree: Biome (`--write`) and Oxlint on the changed files only, the quick
 * repository checks, `tsc -b`, then the directly related tests. Every step runs; the exit code is non-zero
 * if any failed. The wider import-following pass is `bun run test:changed`.
 */
if (import.meta.main) {
  const changed = changedFiles();
  const biomeFiles = changed.filter((file) => BIOME_FILE_RE.test(file));
  const oxlintFiles = changed.filter((file) => OXLINT_FILE_RE.test(file));
  const steps: string[][] = [];
  if (biomeFiles.length > 0) {
    steps.push(['bunx', 'biome', 'check', '--write', '--no-errors-on-unmatched', ...biomeFiles]);
  }
  if (oxlintFiles.length > 0) {
    steps.push([
      'bunx',
      'oxlint',
      '--type-aware',
      '--no-error-on-unmatched-pattern',
      ...oxlintFiles,
    ]);
  }
  steps.push(
    ['bun', 'run', 'check:ui-tokens'],
    ['bun', 'run', 'check:file-sizes'],
    ['bun', 'run', 'check:boundaries'],
  );
  // Parses every UI source with Babel (~9 s), so only when one of them changed.
  if (oxlintFiles.some((file) => file.startsWith('packages/ui/src/'))) {
    steps.push(['bun', 'run', 'check:motion-boundaries']);
  }
  steps.push(['bunx', 'tsc', '-b']);

  const testFiles = gitLines(['ls-files', '--cached', '--others', '--exclude-standard']).filter(
    (file) => TEST_FILE_RE.test(file) && existsSync(file),
  );
  const { run: selected, skipped } = selectDirectTests(
    changed,
    new Map(testFiles.map((file) => [file, readFileSync(file, 'utf8')])),
  );
  steps.push(...testCommands(selected));

  let failed = false;
  for (const step of steps) {
    const code = await run(step);
    failed ||= code !== 0;
  }
  if (skipped.length > 0) {
    console.log(`\nNot run: ${skipped.length} more tests that use the changed files:`);
    for (const file of skipped) console.log(`  ./${file}`);
    console.log('`bun run test:changed` and `bun run test:integration:changed` run the wider set.');
  }
  process.exit(failed ? 1 : 0);
}
