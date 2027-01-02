import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const SOURCE = resolve(ROOT, 'docs/PRIMITIVES.md');
const OUT_DIR = resolve(ROOT, 'docs/internals');

const SLUGS = [
  '01_shared-protocol.md',
  '02_ui-primitives.md',
  '03_ui-registries.md',
  '04_engine-primitives.md',
  '05_governance-invariants.md',
  '06_performance-and-host.md',
  '07_settings-pages.md',
  '08_daily-driver-polish.md',
] as const;

const raw = readFileSync(SOURCE, 'utf8');
const lines = raw.split('\n');
const starts = lines
  .map((line, idx) => (line.startsWith('## ') ? idx : -1))
  .filter((idx) => idx >= 0);

if (starts.length !== SLUGS.length) {
  throw new Error(`Expected ${SLUGS.length} top-level ## sections, found ${starts.length}`);
}

mkdirSync(OUT_DIR, { recursive: true });

const indexRows: string[] = [];
const boundaries = [...starts, lines.length];

for (let i = 0; i < SLUGS.length; i++) {
  const from = boundaries[i] as number;
  const to = boundaries[i + 1] as number;
  const sectionLines = lines.slice(from, to);
  const heading = (sectionLines[0] ?? '').replace(/^##\s+/, '').trim();
  const slug = SLUGS[i] as string;
  const content = `# ${heading}\n\n> Extracted from \`docs/PRIMITIVES.md\`.\n\n${sectionLines.slice(1).join('\n').trimStart()}`;
  writeFileSync(resolve(OUT_DIR, slug), `${content.trimEnd()}\n`, 'utf8');
  const kb = Math.round(Buffer.byteLength(content, 'utf8') / 1024);
  indexRows.push(
    `| ${i + 1} | [${heading}](./internals/${slug}) | ${sectionLines.length} | ~${kb} KB |`,
  );
}

const index = [
  '# Usagii Primitives & Invariants Index',
  '',
  'Split into focused subsystem docs under `docs/internals/` so agents and reviewers only load the section their change touches.',
  '',
  '| # | Subsystem | Lines | Size |',
  '| :--- | :--- | ---: | ---: |',
  ...indexRows,
  '',
  '## Quick References',
  '',
  '- Motion timings & spring presets: `BLOOM_OPEN_DURATION_MS` (300ms), `ACCORDION_OPEN_DURATION_MS` (480ms), `ACCORDION_CLOSE_DURATION_MS` (360ms). See [UI Layout & Surface Primitives](./internals/02_ui-primitives.md).',
  '- Chat status pill: `<OrbitalIconSpinner />` inside `<LiveStatusPill />` (no `<Collapse />` wrapper). See [UI Layout & Surface Primitives](./internals/02_ui-primitives.md) and [Core Engine Primitives](./internals/04_engine-primitives.md).',
  '',
].join('\n');

writeFileSync(SOURCE, index, 'utf8');
console.log(`Split docs/PRIMITIVES.md into ${SLUGS.length} files under docs/internals/`);
