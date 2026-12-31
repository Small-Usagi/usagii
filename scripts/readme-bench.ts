#!/usr/bin/env bun
/**
 * Measures the numbers in `README.md` and `docs/assets/bench-*.svg` that `perf-check.ts` and the abort spike do not:
 * what a coding CLI gets when a chat is handed to it, and how long local search takes.
 *
 * The chat is made up and always the same. The table has no Git folder; the switches after it run in a temporary copy
 * of this repository with ten changed files. The time a coding CLI needs to start is not included.
 */
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HandoffSourceRow } from '../packages/engine/src/acp/handoff';
import { AstWorkingSetLedger } from '../packages/engine/src/context/ast-ledger';
import { HandoffCompiler } from '../packages/engine/src/context/handoff-compiler';
import { HarnessPool } from '../packages/engine/src/context/harness-pool';
import { TokenCounter } from '../packages/engine/src/context/tokenizer';
import { runQualificationBenchmark } from '../packages/engine/src/m10/benchmark';

const RUNS = 7;
const AREAS = ['login', 'billing', 'search', 'uploads', 'settings', 'sessions', 'exports'];

const median = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** One prompt, one file read, one test run and one reply per turn. */
function chat(turns: number): HandoffSourceRow[] {
  const rows: HandoffSourceRow[] = [];
  const add = (turnId: string, kind: string, payload: unknown): void => {
    rows.push({
      seq: String(rows.length + 1),
      turnId,
      kind,
      presetId: 'builder',
      payloadJson: JSON.stringify(payload),
    });
  };
  for (let i = 0; i < turns; i += 1) {
    const area = AREAS[i % AREAS.length];
    const turnId = `turn-${i + 1}`;
    add(turnId, 'turn.started', {
      prompt: `Step ${i + 1}: the ${area} page still loads slowly after the last change. Find out why, fix it and add a test for the case with ${i + 3} items.`,
    });
    for (const [name, title, summary] of [
      [
        'read',
        `fs_read src/${area}/page-${i}.ts`,
        `export function load${i}(items: string[]) {\n  return items.filter(Boolean).map((item) => item.trim());\n}\n`.repeat(
          3,
        ),
      ],
      [
        'test',
        `bun test ./test/${area}-${i}.test.ts`,
        `${i + 3} pass, 0 fail, ran in ${40 + i} ms`,
      ],
    ] as const) {
      const toolCallId = `${name}-${i}`;
      add(turnId, 'tool.call', { toolCallId, title, status: 'pending' });
      add(turnId, 'tool.update', { toolCallId, status: 'completed', summary });
    }
    add(turnId, 'text.range', {
      startByte: 0,
      text: `The ${area} page asked for its list once per row. It now asks once and shares the answer, which takes ${i + 2} requests down to one. I added a test with ${i + 3} items and one for an empty list, and both pass. The loading state is unchanged, so nothing else on the page moves.`,
    });
  }
  return rows;
}

async function handoff(turns: number, mode: 'lean' | 'full') {
  const rows = chat(turns);
  const times: number[] = [];
  let sent = 0;
  let whole = 0;
  for (let run = 0; run <= RUNS; run += 1) {
    const tokenCounter = new TokenCounter();
    const compiler = new HandoffCompiler({
      tokenCounter,
      astLedger: new AstWorkingSetLedger({ tokenCounter }),
    });
    const start = performance.now();
    const result = await compiler.compile({
      packetId: 'bench',
      threadId: 'bench',
      rows,
      mode,
      source: { route: 'acp', harnessId: 'claude-code' },
      target: { route: 'acp', harnessId: 'codex' },
    });
    // The first run only warms up.
    if (run > 0) times.push(performance.now() - start);
    sent = result.estimatedTokens;
    whole = result.rawHistoryTokens;
  }
  return { sent, whole, ms: median(times) };
}

/** Claude Code to Codex and back, in a copy of this repository with ten changed files. */
async function switches(turns: number) {
  const folder = mkdtempSync(join(tmpdir(), 'usagii-bench-'));
  try {
    const repo = join(import.meta.dir, '..');
    const clone = Bun.spawnSync(['git', 'clone', '--quiet', '--shared', repo, folder]);
    if (clone.exitCode !== 0) throw new Error(clone.stderr.toString());
    const listed = Bun.spawnSync(['git', '-C', folder, 'ls-files', 'packages/engine/src/context']);
    const files = listed.stdout.toString().trim().split('\n').slice(0, 10);
    const change = (run: number): void => {
      for (const file of files) appendFileSync(join(folder, file), `// change ${run}\n`);
    };
    const rows = chat(turns);
    const there: number[] = [];
    const back: number[] = [];
    const sent = { there: 0, back: 0 };
    for (let run = 0; run <= RUNS; run += 1) {
      const tokenCounter = new TokenCounter();
      const compiler = new HandoffCompiler({
        tokenCounter,
        astLedger: new AstWorkingSetLedger({ tokenCounter }),
        harnessPool: new HarnessPool(),
      });
      const claude = { route: 'acp', harnessId: 'claude-code' } as const;
      const codex = { route: 'acp', harnessId: 'codex' } as const;
      const common = { packetId: 'bench', threadId: 'bench', rows, worktreeRoot: folder };
      change(run);
      let start = performance.now();
      const first = await compiler.compile({
        ...common,
        source: claude,
        target: codex,
        sourceSessionId: 'claude-session',
      });
      const thereMs = performance.now() - start;
      change(run);
      start = performance.now();
      const second = await compiler.compile({
        ...common,
        source: codex,
        target: claude,
        sourceSessionId: 'codex-session',
      });
      const backMs = performance.now() - start;
      if (!second.warmSessionReused) throw new Error('Switching back did not reuse the session.');
      sent.there = first.estimatedTokens;
      sent.back = second.estimatedTokens;
      if (run === 0) continue;
      there.push(thereMs);
      back.push(backMs);
    }
    return { there: median(there), back: median(back), sent };
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

console.log(`Bun ${Bun.version}, ${process.platform} ${process.arch}, median of ${RUNS} runs\n`);
console.log('Turns | Whole chat | Full history | Summary (tokens) | Summary made in');
for (const turns of [10, 25, 50, 100, 200]) {
  const summary = await handoff(turns, 'lean');
  const full = await handoff(turns, 'full');
  console.log(
    `${turns} | ${summary.whole} | ${full.sent} | ${summary.sent} | ${summary.ms.toFixed(1)} ms`,
  );
}

const real = await switches(200);
console.log(
  `\nSwitch in a Git folder, 200 turns: ${real.there.toFixed(0)} ms (${real.sent.there} tokens), and ${real.back.toFixed(0)} ms (${real.sent.back} tokens) to switch back`,
);

const search = Array.from({ length: RUNS }, () =>
  runQualificationBenchmark({
    benchmarkId: 'readme',
    corpusDocs: 25_000,
    streamCount: 4,
    tokensPerStream: 1_000,
  }),
);
console.log(
  `\nOne rare word in 25,000 entries: ${median(search.map((run) => run.coldFtsMs))} ms the first time, ${median(search.map((run) => run.warmFtsMs))} ms after that`,
);
