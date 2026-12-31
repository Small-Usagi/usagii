import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HandoffSourceRow } from '../src/acp/handoff';
import { createDirectStoreCacheBackend, LocalCache } from '../src/cache/local-cache';
import {
  AstWorkingSetLedger,
  extractFileOutline,
  extractOutlineFallback,
} from '../src/context/ast-ledger';
import { SemanticSnapshotBuilder } from '../src/context/semantic-snapshot';
import { TokenCounter } from '../src/context/tokenizer';
import { createContextStore } from '../src/db/context-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { fakeSwitchGit } from './helpers/fake-switch-git';

describe('Phase 2: AST Symbol Ledger & Semantic Snapshot Builder', () => {
  test('extractFileOutline parses TypeScript, Rust, Python, and Go symbols with exact line spans', async () => {
    const tsCode = [
      'export interface UserConfig {',
      '  readonly id: string;',
      '}',
      '',
      'export class SessionManager {',
      '  startTurn(prompt: string): void {',
      '    console.log(prompt);',
      '  }',
      '}',
      '',
      'export function compileSnapshot(): string {',
      '  return "ok";',
      '}',
    ].join('\n');

    const tsOutline = await extractFileOutline('src/session.ts', tsCode);
    expect(tsOutline.some((s) => s.name === 'UserConfig')).toBe(true);
    expect(tsOutline.some((s) => s.name === 'SessionManager')).toBe(true);
    expect(tsOutline.some((s) => s.name === 'compileSnapshot' && s.startLine === 11)).toBe(true);

    const rsOutline = await extractFileOutline(
      'src/lib.rs',
      'pub struct Engine {\n  id: u32,\n}\npub fn run_turn() -> bool {\n  true\n}\n',
    );
    expect(rsOutline.some((s) => s.name === 'Engine')).toBe(true);
    expect(rsOutline.some((s) => s.name === 'run_turn')).toBe(true);
  });

  test('AstWorkingSetLedger caches outlines in LocalCache and invalidates when mtimeMs changes', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const dir = mkdtempSync(join(tmpdir(), 'usagii-ast-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      const file = join(dir, 'src', 'adapter.ts');
      writeFileSync(
        file,
        'export class AcpAdapter {\n  sendTurn(): void {\n    // initial\n  }\n}\n',
        'utf8',
      );
      const store = createContextStore(db, () => 1_000);
      const cache = new LocalCache({ backend: createDirectStoreCacheBackend(store) });
      const counter = new TokenCounter();
      const ledger = new AstWorkingSetLedger({ cache, tokenCounter: counter });

      const first = await ledger.recordFileTouch({
        threadId: 'thread-1',
        filePath: 'src/adapter.ts',
        worktreeRoot: dir,
      });
      expect(first.some((s) => s.name === 'AcpAdapter')).toBe(true);
      expect(ledger.getFileCount('thread-1')).toBe(1);
      expect(ledger.formatWorkingSet('thread-1')).toContain('src/adapter.ts');

      // Touch file with updated content + newer mtime -> new cache entry, updated symbol
      writeFileSync(
        file,
        'export class AcpAdapter {\n  sendTurn(): void {\n    // updated\n  }\n}\nexport function helperFn(): number { return 1; }\n',
        'utf8',
      );
      const future = new Date(Date.now() + 5_000);
      utimesSync(file, future, future);

      const second = await ledger.recordFileTouch({
        threadId: 'thread-1',
        filePath: 'src/adapter.ts',
        worktreeRoot: dir,
      });
      expect(second.some((s) => s.name === 'helperFn')).toBe(true);

      // Traversal outside worktree must be ignored
      const escaped = await ledger.recordFileTouch({
        threadId: 'thread-1',
        filePath: '../outside.ts',
        worktreeRoot: dir,
      });
      expect(escaped).toEqual([]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('SemanticSnapshotBuilder compiles a 60-turn thread + 5 modified files in <15 ms and <2,500 tokens with 0 LLM calls', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const dir = mkdtempSync(join(tmpdir(), 'usagii-snap-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      for (let i = 1; i <= 5; i += 1) {
        writeFileSync(
          join(dir, 'src', `mod${i}.ts`),
          `export function handler${i}(x: number): number {\n  return x + ${i};\n}\n`,
          'utf8',
        );
      }

      const store = createContextStore(db, () => 5_000);
      const cache = new LocalCache({ backend: createDirectStoreCacheBackend(store) });
      const counter = new TokenCounter();
      const ledger = new AstWorkingSetLedger({ cache, tokenCounter: counter });
      const builder = new SemanticSnapshotBuilder();

      const rows: HandoffSourceRow[] = [];
      let seq = 1;
      for (let t = 1; t <= 60; t += 1) {
        const turnId = `turn-${t}`;
        const prompt =
          t === 1
            ? 'Implement zero-spike context caching across harness switches.'
            : t === 12
              ? 'Do not use summary-first LLM calls; instead compile deterministically.'
              : `Step ${t}: refine module ${((t - 1) % 5) + 1}`;
        rows.push({
          seq: String(seq++),
          turnId,
          kind: 'turn.started',
          presetId: 'builder',
          payloadJson: JSON.stringify({ prompt }),
        });
        if (t <= 5) {
          rows.push({
            seq: String(seq++),
            turnId,
            kind: 'tool.call',
            presetId: 'builder',
            payloadJson: JSON.stringify({
              toolCallId: `tc-${t}`,
              title: `Read src/mod${t}.ts`,
              status: 'completed',
            }),
          });
        }
        if (t === 60) {
          rows.push({
            seq: String(seq++),
            turnId,
            kind: 'tool.update',
            presetId: 'builder',
            payloadJson: JSON.stringify({
              toolCallId: 'tc-err',
              status: 'failed',
              exitCode: 1,
              summary: 'TypeError: expected Buffer, got undefined at src/mod1.ts:2',
            }),
          });
        }
        rows.push({
          seq: String(seq++),
          turnId,
          kind: 'text.range',
          presetId: 'builder',
          payloadJson: JSON.stringify({ startByte: 0, text: `Completed step ${t}. `.repeat(12) }),
        });
      }

      const mockDiff = [1, 2, 3, 4, 5]
        .map(
          (i) =>
            `diff --git a/src/mod${i}.ts b/src/mod${i}.ts\nindex 111..222 100644\n--- a/src/mod${i}.ts\n+++ b/src/mod${i}.ts\n@@ -1,3 +1,4 @@\n export function handler${i}(x: number): number {\n+  // cached\n   return x + ${i};\n }`,
        )
        .join('\n');

      // Warm AST outlines as files are touched during the 60-turn session.
      for (let i = 1; i <= 5; i += 1) {
        await ledger.recordFileTouch({
          threadId: 'thread-60',
          filePath: `src/mod${i}.ts`,
          worktreeRoot: dir,
        });
      }

      const t0 = performance.now();
      const snapshot = await builder.build({
        threadId: 'thread-60',
        rows,
        checklistItems: [
          { itemId: 'c1', label: 'Add migration 0014', checked: true, revision: 1 },
          { itemId: 'c2', label: 'Wire HandoffCompiler', checked: false, revision: 0 },
        ],
        worktreeRoot: dir,
        gitExec: fakeSwitchGit({ diff: { exitCode: 0, stdout: mockDiff, stderr: '' } }),
        astLedger: ledger,
        localCache: cache,
        tokenCounter: counter,
        targetFamily: 'anthropic',
      });
      const elapsedMs = performance.now() - t0;

      // 15 ms is the authored budget; shared CI runners are 2-4x slower, so there it only has to stay the same
      // order of magnitude (still catches a regression to an LLM call or a re-parse).
      expect(elapsedMs).toBeLessThan(process.env.CI ? 60 : 15);
      expect(snapshot.estimatedTokens).toBeLessThan(2_500);
      expect(snapshot.astFileCount).toBe(5);
      expect(snapshot.diffHash).toBeTruthy();
      expect(snapshot.markdown).toContain('zero-spike context caching');
      expect(snapshot.markdown).toContain('Do not use summary-first LLM calls');
      expect(snapshot.markdown).toContain('Last Non-Zero Execution Error');
      expect(snapshot.markdown).toContain('handler1 [L1-3]');
      expect(snapshot.markdown).toContain('[x] Add migration 0014');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('extractOutlineFallback span safety and language heuristics', () => {
  test('Python: offsets only when indentation provably bounds the symbol', () => {
    const src = [
      'def plain(a):',
      '    return a',
      '',
      '@decorated',
      'def deco(a):',
      '    return a',
      '',
      'def doc():',
      '    """Doc',
      'dedented docstring line',
      '    """',
      '    return 1',
      '',
      'def multi(',
      '    a,',
      '):',
      '    return a',
      '',
      'def commented():',
      '    x = 1',
      '# dedented comment inside the body',
      '    return x',
      '',
    ].join('\n');
    const byName = new Map(extractOutlineFallback('m.py', src).map((s) => [s.name, s]));
    const plain = byName.get('plain');
    expect(plain?.startIndex).toBe(0);
    expect(src.slice(plain?.startIndex, plain?.endIndex)).toBe('def plain(a):\n    return a');
    for (const name of ['deco', 'doc', 'multi', 'commented']) {
      const sym = byName.get(name);
      expect(sym).toBeDefined();
      // The line range still feeds the working set.
      expect(sym?.startLine).toBeGreaterThan(0);
      expect(sym?.startIndex).toBeUndefined();
      expect(sym?.endIndex).toBeUndefined();
    }
  });

  test('a class whose multi-line header ends the indent scan early has an unknown extent', () => {
    const src = 'class A(\n    Base,\n):\n    def f(self):\n        return 1\n';
    const outline = extractOutlineFallback('m.py', src);
    expect(outline.find((s) => s.name === 'A')?.extentUnknown).toBe(true);
  });

  test('a block that the scan left inside a triple-quoted string has an unknown extent', () => {
    const src = 'class A:\n    """Doc\nflush left\n    """\n    def f(self):\n        return 1\n';
    expect(extractOutlineFallback('m.py', src).find((s) => s.name === 'A')?.extentUnknown).toBe(
      true,
    );
  });

  test('ordinary Python blocks keep a known extent', () => {
    const src = [
      'class B:',
      '    """Doc."""',
      '    def g(self):',
      '        return 2',
      '',
      '@decorator',
      'def h():',
      '    return 3',
      '',
      'def one(): return 1',
      '',
    ].join('\n');
    for (const s of extractOutlineFallback('m.py', src)) {
      expect(s.extentUnknown).toBeUndefined();
    }
  });

  test('extractOutlineFallback ignores closing brace inside regex literal', () => {
    const src = 'function f(value: string) { return /[}]/.test(value); }\n';
    const symbols = extractOutlineFallback('regex.ts', src);
    const fn = symbols.find((s) => s.name === 'f');
    expect(fn).toBeDefined();
    expect(fn?.startIndex).toBe(0);
    expect(fn?.endIndex).toBe(src.trimEnd().length);
  });

  test('extractOutlineFallback does not treat identifier "of" or postfix "++" as a regex prefix spanning into next function', () => {
    for (const src of [
      'function f(of) { return of / 2; } function g() { return 4 / 2; }\n',
      'function f(x) { x++ / 2; } function g() { return 4 / 2; }\n',
      'function f(x) { x-- / 2; } function g() { return 4 / 2; }\n',
    ]) {
      const symbols = extractOutlineFallback('div.js', src);
      const fnF = symbols.find((s) => s.name === 'f');
      expect(fnF).toBeDefined();
      // Either omitted (fail closed -> unsupported_span) or bounded strictly to f, never g.
      if (fnF?.endIndex !== undefined) {
        expect(fnF.endIndex).toBeLessThanOrEqual(src.indexOf('function g'));
      }
    }
  });

  test('extractOutlineFallback distinguishes TypeScript postfix ! from prefix ! before /', () => {
    const postfix = 'function f(x?: number) { return x! / 2; } function g() { return 4 / 2; }';
    const postfixSymbols = extractOutlineFallback('postfix.ts', postfix);
    const fnPostfix = postfixSymbols.find((s) => s.name === 'f');
    expect(fnPostfix?.endIndex).toBe(postfix.indexOf('} function g') + 1);

    const prefix = 'function f(s: string) { return !/}/.test(s); } function g() { return 1; }';
    const prefixSymbols = extractOutlineFallback('prefix.ts', prefix);
    const fnPrefix = prefixSymbols.find((s) => s.name === 'f');
    expect(fnPrefix?.endIndex).toBe(prefix.indexOf('} function g') + 1);

    const ambiguous =
      'function f(x?: () => number) { return x()! / 2; } function g() { return 4 / 2; }';
    const ambiguousSymbols = extractOutlineFallback('ambiguous.ts', ambiguous);
    const fnAmbiguous = ambiguousSymbols.find((s) => s.name === 'f');
    expect(fnAmbiguous).toBeDefined();
    if (fnAmbiguous?.endIndex !== undefined) {
      expect(fnAmbiguous.endIndex).toBeLessThanOrEqual(ambiguous.indexOf('function g'));
    }

    // Division `/` must not be confused with a completed regex literal before prefix `!`.
    const divThenPrefixBang = "function f(x) { return x / !/}/.test('new'); }";
    const divSymbols = extractOutlineFallback('div-bang.js', divThenPrefixBang);
    expect(divSymbols.find((s) => s.name === 'f')?.endIndex).toBe(divThenPrefixBang.length);

    // Unicode line terminators (U+2028 / U+2029) separate statements, so `!` on the next line is prefix.
    const lsPrefixBang = "function f(x) { x\u2028 !/}/.test('new'); }";
    const lsSymbols = extractOutlineFallback('ls-bang.js', lsPrefixBang);
    expect(lsSymbols.find((s) => s.name === 'f')?.endIndex).toBe(lsPrefixBang.length);

    // Go line comments end only at LF, not U+2028/U+2029.
    const goComment = 'package main\nfunc f() { // note\u2028 }\n println("new")\n}\n';
    const goSymbols = extractOutlineFallback('a.go', goComment);
    expect(goSymbols.find((s) => s.name === 'f')?.endIndex).toBe(goComment.lastIndexOf('}') + 1);
  });

  test('a brace-less declaration never spans into the next declaration', () => {
    const src = 'const f = () => 1\nfunction g() { return 2; }\n';
    const f = extractOutlineFallback('x.ts', src).find((s) => s.name === 'f');
    expect(f).toBeDefined();
    expect(f?.endIndex).toBeUndefined();
  });

  test('a template interpolation omits offsets instead of publishing a partial span', () => {
    // Source text `function f() { return \`${`}`}\`; }` (an interpolation holding a template).
    const src = ['function f() { return `$', '{`}`}`; }\nfunction g() {}\n'].join('');
    const f = extractOutlineFallback('x.ts', src).find((s) => s.name === 'f');
    expect(f).toBeDefined();
    expect(f?.endIndex).toBeUndefined();
  });

  test('verified multiline braced declarations keep their offsets', () => {
    const allman = 'function f()\n{\n  return 1;\n}\n';
    expect(extractOutlineFallback('x.ts', allman)[0]).toMatchObject({
      startIndex: 0,
      endIndex: 28,
    });
    // Indentation or a blank line before the next-line brace is not the end of the declaration.
    for (const src of [
      'function f()\n  {\n  return 1;\n}\n',
      'function f()\n\n{\n  return 1;\n}\n',
    ]) {
      expect(extractOutlineFallback('x.ts', src)[0]).toMatchObject({
        startIndex: 0,
        endIndex: src.trimEnd().length,
      });
    }
    // A class header continued on the next line (`extends` / `implements`) keeps its span.
    const continued = 'class A\n  extends Base\n  implements I {\n  f() {}\n}\n';
    expect(extractOutlineFallback('x.ts', continued)[0]).toMatchObject({
      name: 'A',
      startIndex: 0,
      endIndex: continued.trimEnd().length,
    });
    // A body-bearing declaration whose header line is followed by something else is never
    // "ended": its extent is unknown.
    const odd = extractOutlineFallback('x.ts', 'class A\n  oops\n{\n}\n')[0];
    expect(odd?.endIndex).toBeUndefined();
    expect(odd?.extentUnknown).toBe(true);
    // An indented next declaration still ends a brace-less one.
    const braceless = 'const f = () => 1\n  function g() { return 2; }\n';
    expect(extractOutlineFallback('x.ts', braceless)[0]?.endIndex).toBeUndefined();
    const params = 'export function f(\n  a: string,\n): void {\n  return;\n}\n';
    expect(extractOutlineFallback('x.ts', params)[0]).toMatchObject({
      startIndex: 0,
      endIndex: params.trimEnd().length,
    });
    // An unfinished function or class expression header stays unknown (never "ended").
    for (const src of [
      'const f = () =>\n  function\n  (x) { return x; }\n',
      'const f = () =>\n  async function\n  (x) { return x; }\n',
      'const A = () =>\n  class\n  B {}\n',
    ]) {
      const first = extractOutlineFallback('x.ts', src)[0];
      expect(first?.extentUnknown).toBe(true);
      expect(first?.endIndex).toBeUndefined();
    }
    // A property named `function`/`class` after a dot is not an unfinished expression header.
    const prop = 'const f = () => handlers.function\nfunction g() { return 1; }\n';
    expect(extractOutlineFallback('x.ts', prop)[0]?.extentUnknown).toBeUndefined();
    // A next line that continues the expression keeps the extent unknown.
    for (const next of ['`tag`', '(1)', '[0]', 'in obj', 'instanceof C']) {
      const src = `const A = () => handlers.function\n${next}\nfunction g() { return 1; }\n`;
      expect(extractOutlineFallback('x.ts', src)[0]?.extentUnknown).toBe(true);
    }
    // A separate statement on the next line still ends it.
    for (const next of ['function g() { return 1; }', 'inner()', 'instance()']) {
      const src = `const A = () => handlers.function\n${next}\n`;
      expect(extractOutlineFallback('x.ts', src)[0]?.extentUnknown).toBeUndefined();
    }
  });

  test('a standalone next-line block never becomes the body of an expression-bodied arrow', () => {
    const src = 'const f = () => 1\n{\n  sideEffect();\n}\n';
    const f = extractOutlineFallback('x.ts', src).find((s) => s.name === 'f');
    expect(f).toBeDefined();
    expect(f?.endIndex).toBeUndefined();
  });

  test('a next-line `{` right after `=>` is still the arrow body', () => {
    const src = 'const f = () =>\n{\n  return 1;\n}\n';
    expect(extractOutlineFallback('x.ts', src)[0]).toMatchObject({
      name: 'f',
      startIndex: 0,
      endIndex: src.trimEnd().length,
    });
    const sameLine = 'const g = () => {\n  return 1;\n};\n';
    expect(extractOutlineFallback('x.ts', sameLine)[0]?.endIndex).toBeDefined();
  });

  test('a next line starting with a binary operator keeps the extent unknown', () => {
    for (const next of ['% function g() { return 1; }.length', '^ 1', '!== 2']) {
      const src = `const f = () => 10\n${next}\nfunction h() { return 1; }\n`;
      const f = extractOutlineFallback('x.ts', src).find((s) => s.name === 'f');
      expect(f?.extentUnknown).toBe(true);
      expect(f?.endIndex).toBeUndefined();
    }
    // A separate statement still ends it.
    const ended = 'const f = () => 10\n!flag && run()\n';
    expect(extractOutlineFallback('x.ts', ended)[0]?.extentUnknown).toBeUndefined();
  });
});

describe('AstWorkingSetLedger bare names with glob characters', () => {
  const rg = Bun.which('rg');

  test.skipIf(!rg)('locates [id].tsx literally instead of as a character class', async () => {
    // The first start of a program can take longer than the lookup waits.
    if (rg) Bun.spawnSync([rg, '--version']);
    const dir = mkdtempSync(join(tmpdir(), 'usagii-ast-glob-'));
    try {
      mkdirSync(join(dir, 'routes', 'users'), { recursive: true });
      mkdirSync(join(dir, 'other'));
      const source = 'export function Page(): null {\n  return null;\n}\n';
      for (const file of ['routes/users/[id].tsx', 'routes/{slug}.tsx', 'routes/!raw.tsx']) {
        writeFileSync(join(dir, file), source);
      }
      // What the unescaped class `[id].tsx` would match.
      writeFileSync(join(dir, 'other', 'i.tsx'), source);

      const ledger = new AstWorkingSetLedger({ tokenCounter: new TokenCounter() });
      await ledger.recordToolEvent({
        threadId: 't',
        worktreeRoot: dir,
        paths: ['[id].tsx', '{slug}.tsx', '!raw.tsx'],
      });
      const working = ledger.formatWorkingSet('t', 300, dir);
      expect(working).toContain('routes/users/[id].tsx');
      expect(working).toContain('routes/{slug}.tsx');
      expect(working).toContain('routes/!raw.tsx');
      expect(working).not.toContain('i.tsx:');

      await ledger.recordToolEvent({
        threadId: 'full-path',
        worktreeRoot: dir,
        paths: ['routes/users/[id].tsx'],
      });
      expect(ledger.formatWorkingSet('full-path', 300, dir)).toContain('routes/users/[id].tsx');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('in-flight recordFileTouch cannot restore symbols after clearThread', async () => {
    let releaseGet: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGet = resolve;
    });
    const fakeCache = {
      get: async () => {
        await gate;
        return null;
      },
      set: async () => {},
    };
    const ledger = new AstWorkingSetLedger({
      tokenCounter: new TokenCounter(),
      cache: fakeCache as never,
    });
    const staleTouch = ledger.recordFileTouch({
      threadId: 't-gen',
      filePath: 'src/stale.ts',
      content: 'export function staleFn(): void {}\n',
    });
    ledger.clearThread('t-gen');
    releaseGet?.();
    await staleTouch;
    expect(ledger.getFileCount('t-gen')).toBe(0);
    expect(ledger.listEntries('t-gen')).toEqual([]);

    await ledger.recordFileTouch({
      threadId: 't-gen',
      filePath: 'src/fresh.ts',
      content: 'export function freshFn(): void {}\n',
    });
    expect(ledger.getFileCount('t-gen')).toBe(1);
    expect(ledger.listEntries('t-gen').map((e) => e.symbolName)).toEqual(['freshFn']);
  });

  test('recordToolEvent and rehydrateFromRows stop restoring entries after clearThread', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-ast-outer-'));
    try {
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src/a.ts'), 'export function fnA(): void {}\n');
      writeFileSync(join(dir, 'src/b.ts'), 'export function fnB(): void {}\n');
      let clearOnGet = false;
      let gets = 0;
      const ledger = new AstWorkingSetLedger({
        tokenCounter: new TokenCounter(),
        cache: {
          get: async () => {
            gets += 1;
            if (clearOnGet && gets === 1) ledger.clearThread('t-outer');
            return null;
          },
          set: async () => {},
        } as never,
      });

      // Tool event: clear runs before child touch starts resolving; outer generation stops restoration.
      clearOnGet = true;
      await ledger.recordToolEvent({
        threadId: 't-outer',
        worktreeRoot: dir,
        paths: ['src/a.ts', 'src/b.ts'],
      });
      expect(ledger.getFileCount('t-outer', dir)).toBe(0);
      expect(gets).toBe(1);

      // Rehydration: clear runs during first file; second file never runs or restores state.
      gets = 0;
      await ledger.rehydrateFromRows({
        threadId: 't-outer',
        worktreeRoot: dir,
        rows: [
          {
            seq: '1',
            turnId: 'turn-1',
            kind: 'tool.call',
            presetId: 'builder',
            payloadJson: JSON.stringify({ paths: ['src/a.ts', 'src/b.ts'] }),
          },
        ],
      });
      expect(ledger.getFileCount('t-outer', dir)).toBe(0);
      expect(gets).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
