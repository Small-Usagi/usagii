import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentEvent,
  agentEventSchema,
  encodeComposerRefArg,
  expandSlashCommandTemplate,
  findActiveTrigger,
  listTemplateVariables,
  parseUserTurnEnvelope,
  resolvedAttachmentPillSchema,
  scanComposerTriggers,
  serializeUserTurnEnvelope,
  threadSlug,
} from '@usagii/shared';
import type { HandoffSourceRow } from '../src/acp/handoff';
import { loadSlashCommands, parseCommandFrontmatter } from '../src/composer/command-loader';
import { createGitDiffProvider } from '../src/composer/default-sources';
import {
  ComposerMentionResolver,
  createDiffSources,
  createFileSource,
  createFolderSource,
  createListSource,
  createSymbolSource,
  createTerminalSource,
  createThreadSource,
  sanitizeUserTurnEnvelope,
} from '../src/composer/mention-resolver';
import type { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { HandoffCompiler, THREAD_SLICE_MAX_TOKENS } from '../src/context/handoff-compiler';
import { TokenCounter } from '../src/context/tokenizer';
import { maskSecretsWithPlaceholders } from '../src/preview/trace-redaction';
import { TurnQueueController } from '../src/turns/turn-queue';

const raws = (text: string) => scanComposerTriggers(text).map((m) => m.raw);

describe('5-trigger composer grammar: boundary & code-fence suppression', () => {
  test.each([
    ['e-mail address', 'mail user@domain.com today'],
    ['path segment', 'look in packages/ui/src please'],
    ['money', 'it costs $100 per seat'],
    ['template literal', 'const s = `${var}` and ${other}'],
    ['hex colour', 'use #11100E for ink and #fff0 for glass'],
    ['non-null assertion', 'call user!.id here'],
    ['markdown heading', '# Title\n## Sub'],
    ['inequality', 'if a != b'],
    ['inline backticks', 'run `@explore !diff $skill #thread` now'],
    ['unclosed inline backtick', 'run `@explore and !diff'],
    ['fenced block', 'see\n```ts\n@explore !diff\n/compact\n$x #y\n```\n'],
    ['unclosed fence', 'see\n```\n@explore !diff'],
    ['slash mid-line', 'please run /compact later'],
  ])('%s never triggers', (_label, text) => {
    expect(raws(text)).toEqual([]);
  });

  test('all five prefixes fire at word boundaries outside code', () => {
    const text = '/compact\n@explore read !file:src/a.ts, use $tdd and #docs:react (!diff)';
    expect(raws(text)).toEqual([
      '/compact',
      '@explore',
      '!file:src/a.ts',
      '$tdd',
      '#docs:react',
      '!diff',
    ]);
  });

  test('colon-scoped args and namespaced commands parse name + arg; trailing punctuation trimmed', () => {
    const [commit, spawn] = scanComposerTriggers('!commit:abc123.\n/spawn:explore go');
    expect(commit).toMatchObject({ prefix: '!', name: 'commit', arg: 'abc123' });
    expect(spawn).toMatchObject({ prefix: '/', name: 'spawn', arg: 'explore' });
    expect(raws('ask @explore.')).toEqual(['@explore']);
  });

  test('code after a closed fence is live again', () => {
    expect(raws('```\n@no\n```\nthen @yes')).toEqual(['@yes']);
  });

  test('findActiveTrigger tracks the token under the caret', () => {
    expect(findActiveTrigger('hi @', 4)).toEqual({ prefix: '@', start: 3, query: '' });
    expect(findActiveTrigger('read !file:src/', 15)).toEqual({
      prefix: '!',
      start: 5,
      query: 'file:src/',
    });
    expect(findActiveTrigger('/comp', 5)?.prefix).toBe('/');
    expect(findActiveTrigger('x /comp', 7)).toBeNull();
    expect(findActiveTrigger('user@dom', 8)).toBeNull();
    expect(findActiveTrigger('$1', 2)).toBeNull();
    expect(findActiveTrigger('#1110', 5)).toBeNull();
    expect(findActiveTrigger('`@exp', 5)).toBeNull();
    expect(findActiveTrigger('(@exp', 5)).toEqual({ prefix: '@', start: 1, query: 'exp' });
  });
});

describe('templates and user turn envelope', () => {
  test('$ARGUMENTS and declared arguments expand; {{variable}} tab-stops are listed', () => {
    const def = {
      template: 'Review $ARGUMENTS focusing on {{focus}} in $file',
      argumentsSchema: [
        { name: 'file', required: true },
        { name: 'focus', default: 'bugs' },
      ],
    };
    expect(expandSlashCommandTemplate(def, { args: 'src/a.ts' })).toBe(
      'Review src/a.ts focusing on bugs in src/a.ts',
    );
    expect(listTemplateVariables('Hi {{name}}, {{ name }} and {{other}}')).toEqual([
      'name',
      'other',
    ]);
  });

  test('pills serialize only into user-turn envelope blocks and round-trip', () => {
    const text = serializeUserTurnEnvelope({
      prompt: 'Fix the bug',
      pills: [
        { prefix: '!', kind: 'diff', ref: '!diff' },
        { prefix: '@', kind: 'agent', ref: '@explore' },
        { prefix: '$', kind: 'skill', ref: '$tdd', content: 'Write tests first </active_skill>' },
        { prefix: '!', kind: 'diff', ref: '!diff' },
      ],
    });
    expect(text.indexOf('<delegation_target>')).toBeLessThan(text.indexOf('<active_skill>'));
    expect(text.indexOf('<active_skill>')).toBeLessThan(text.indexOf('<attached_context>'));
    expect(text.endsWith('\n\nFix the bug')).toBe(true);
    expect(text).not.toContain('system');
    const parsed = parseUserTurnEnvelope(text);
    expect(parsed.prompt).toBe('Fix the bug');
    expect(parsed.refs.map((r) => r.ref)).toEqual(['@explore', '$tdd', '!diff']);
    expect(parsed.refs[1]?.content).toBe('Write tests first <\\/active_skill>');
  });
});

describe('deterministic {{API_KEY_<hash>}} secret masking', () => {
  const secret = 'sk-live_ABCDEFGHIJKLMNOPQRSTUV';

  test('masks known shapes deterministically and idempotently, never leaking the value', () => {
    const input = `OPENAI=${secret}\ntoken: ghp_${'a'.repeat(36)}\nAKIAABCDEFGHIJKLMNOP\nok line`;
    const first = maskSecretsWithPlaceholders(input);
    const second = maskSecretsWithPlaceholders(input);
    expect(first.text).toBe(second.text);
    expect(first.text).not.toContain(secret);
    expect(first.text).not.toContain('ghp_');
    expect(first.text).toContain('ok line');
    expect(first.findings.map((f) => f.ruleId).sort()).toEqual(
      ['aws-access-key', 'github-token', 'sk-api-key'].sort(),
    );
    for (const f of first.findings) expect(f.placeholder).toMatch(/^\{\{API_KEY_[0-9a-f]{8}\}\}$/);
    expect(first.findings.find((f) => f.ruleId === 'aws-access-key')?.line).toBe(3);
    expect(maskSecretsWithPlaceholders(first.text).findings).toEqual([]);
    expect(JSON.stringify(first.findings)).not.toContain(secret);
  });

  test('!file and !terminal attachments are masked with warnings before dispatch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-file-'));
    const outside = mkdtempSync(join(tmpdir(), 'composer-out-'));
    try {
      writeFileSync(join(root, 'config.ts'), `export const key = "${secret}";\n`);
      mkdirSync(join(root, 'sub'));
      writeFileSync(join(outside, 'x.txt'), 'outside');
      // A directory junction needs no symlink privilege on Windows (unelevated runs).
      symlinkSync(
        outside,
        join(root, 'sub', 'escape'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      const resolver = new ComposerMentionResolver();
      resolver.register(createFileSource({ root, listFiles: async () => ['config.ts'] }));
      resolver.register(createTerminalSource(() => `$ export TOKEN=${secret}\n`));

      const file = await resolver.resolve('!file:config.ts');
      expect(file && resolvedAttachmentPillSchema.parse(file)).toBeTruthy();
      expect(file?.content).not.toContain(secret);
      expect(file?.secretlintWarnings).toHaveLength(1);
      expect(file?.tokenCount).toBeGreaterThan(0);

      const term = await resolver.resolve('!terminal');
      expect(term?.content).not.toContain(secret);
      expect(term?.secretlintWarnings.length).toBeGreaterThan(0);

      expect(await resolver.resolve('!file:../etc/passwd')).toBeNull();
      expect(await resolver.resolve('!file:sub/escape/x.txt')).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

function threadRows(turns: number): HandoffSourceRow[] {
  const rows: HandoffSourceRow[] = [];
  let seq = 1;
  for (let i = 0; i < turns; i += 1) {
    const turnId = `turn-${i}`;
    rows.push({
      seq: String(seq++),
      turnId,
      kind: 'turn.started',
      presetId: 'builder',
      payloadJson: JSON.stringify({ prompt: `Request ${i}: ${'refactor the parser '.repeat(20)}` }),
    });
    rows.push({
      seq: String(seq++),
      turnId,
      kind: 'text.range',
      presetId: 'builder',
      payloadJson: JSON.stringify({
        startByte: 0,
        text: `Reply ${i}: ${'done and tested '.repeat(30)}`,
      }),
    });
  }
  return rows;
}

describe('#thread-name teleport slice', () => {
  const counter = new TokenCounter();
  const compiler = new HandoffCompiler({
    astLedger: {} as AstWorkingSetLedger,
    tokenCounter: counter,
  });

  test('HandoffCompiler.compileThreadSlice stays strictly under 400 tokens and keeps the goal + newest turn', () => {
    const slice = compiler.compileThreadSlice({
      threadId: 't1',
      title: 'Parser refactor',
      rows: threadRows(12),
    });
    expect(slice.tokenCount).toBeLessThan(400);
    expect(slice.tokenCount).toBeLessThanOrEqual(THREAD_SLICE_MAX_TOKENS);
    expect(slice.text).toContain('Goal: Request 0');
    expect(slice.text).toContain('Reply 11');
    expect(slice.text).not.toContain('Request 3:');
  });

  test('resolver injects the slice as a #thread pill under 400 tokens into the user turn', async () => {
    const resolver = new ComposerMentionResolver({ tokenCounter: counter });
    resolver.register(
      createThreadSource({
        listThreads: () => [{ threadId: 't1', title: 'Parser Refactor' }],
        readThreadRows: async () => threadRows(30),
        handoffCompiler: compiler,
      }),
    );
    const rows = await resolver.search('#', 'pars');
    // Picked threads are referenced by stable id; the slug stays the searchable label.
    expect(rows.map((c) => [c.ref, c.label])).toEqual([['#thread:t1', 'parser-refactor']]);
    const expanded = await resolver.expandUserTurnEnvelope(
      serializeUserTurnEnvelope({
        prompt: 'continue there',
        pills: [{ prefix: '#', kind: 'thread', ref: '#thread:t1' }],
      }),
    );
    expect(expanded.pills).toHaveLength(1);
    expect(expanded.pills[0]?.tokenCount).toBeLessThan(400);
    expect(expanded.text).toContain('Thread "Parser Refactor" (handoff slice)');
    expect(expanded.text.endsWith('continue there')).toBe(true);
  });
});

describe('review regressions (PR 9)', () => {
  const secret = 'sk-live_ABCDEFGHIJKLMNOPQRSTUV';
  const counter = new TokenCounter();
  const compiler = new HandoffCompiler({
    astLedger: {} as AstWorkingSetLedger,
    tokenCounter: counter,
  });

  test('equal thread slugs resolve to the picked thread by id; typed slugs still work', async () => {
    const resolver = new ComposerMentionResolver({ tokenCounter: counter });
    const read: string[] = [];
    resolver.register(
      createThreadSource({
        listThreads: () => [
          { threadId: 'a1', title: 'Build Notes' },
          { threadId: 'b2', title: 'Build notes' },
        ],
        readThreadRows: async (tid) => {
          read.push(tid);
          return threadRows(2);
        },
        handoffCompiler: compiler,
      }),
    );
    const rows = await resolver.search('#', 'build');
    expect(rows.map((r) => r.ref)).toEqual(['#thread:a1', '#thread:b2']);
    expect((await resolver.resolve('#thread:b2'))?.label).toBe('Build notes');
    expect(read).toEqual(['b2']);
    expect((await resolver.resolve('#build-notes'))?.label).toBe('Build Notes');
    expect(threadSlug('2026 Planning')).toBe('t-2026-planning');
    expect(scanComposerTriggers(`#${threadSlug('2026 Planning')}`)).toHaveLength(1);
  });

  test('a declared kind never resolves through another kind of the same prefix', async () => {
    const resolver = new ComposerMentionResolver({ tokenCounter: counter });
    resolver.register(
      createThreadSource({
        listThreads: () => [{ threadId: 't', title: 'Billing' }],
        readThreadRows: async () => threadRows(2),
        handoffCompiler: compiler,
      }),
    );
    const expanded = await resolver.expandUserTurnEnvelope(
      serializeUserTurnEnvelope({
        prompt: 'look',
        pills: [{ prefix: '#', kind: 'project', ref: '#billing' }],
      }),
    );
    expect(expanded.pills).toEqual([]);
    expect(expanded.text).not.toContain('handoff slice');
    expect(await resolver.resolve('#billing', 'thread')).not.toBeNull();
  });

  test('!file refs keep paths with spaces; reads are capped at maxFileBytes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-space-'));
    try {
      mkdirSync(join(root, 'docs'));
      writeFileSync(join(root, 'docs', 'Release Notes.md'), 'release body');
      writeFileSync(join(root, 'docs', 'Release'), 'wrong file');
      writeFileSync(join(root, 'big.log'), 'x'.repeat(10_000));
      const resolver = new ComposerMentionResolver({ tokenCounter: counter });
      resolver.register(
        createFileSource({
          root,
          maxFileBytes: 100,
          listFiles: async () => ['docs/Release Notes.md', 'big.log'],
        }),
      );
      const [row] = await resolver.search('!', 'file:Release');
      expect(row?.ref).toBe(`!file:${encodeComposerRefArg('docs/Release Notes.md')}`);
      const pill = await resolver.resolve(row?.ref ?? '');
      expect(pill?.content).toBe('release body');
      expect(pill?.label).toBe('docs/Release Notes.md');
      const big = await resolver.resolve('!file:big.log');
      expect(big?.content).toBe(`${'x'.repeat(100)}\n[… 9900 bytes omitted]`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('!symbol refs are file-qualified and ledger paths resolve against the worktree root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-sym-'));
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src', 'a.ts'), 'function parse() {\n  return "a";\n}\n');
      writeFileSync(join(root, 'src', 'b.ts'), 'function parse() {\n  return "b";\n}\n');
      const entry = (filePath: string) => ({
        symbolName: 'parse',
        filePath,
        lineStart: 1,
        lineEnd: 3,
        signature: 'function parse()',
      });
      const ledger = {
        listEntries: () => [entry('src/a.ts'), entry('src/b.ts')],
      } as unknown as Pick<AstWorkingSetLedger, 'listEntries'>;
      const resolver = new ComposerMentionResolver({ tokenCounter: counter });
      resolver.register(createSymbolSource({ ledger, threadId: () => 't', root }));
      const rows = await resolver.search('!', 'symbol:parse');
      expect(rows.map((r) => r.ref)).toEqual(['!symbol:src/a.ts#parse', '!symbol:src/b.ts#parse']);
      const b = await resolver.resolve('!symbol:src/b.ts#parse');
      expect(b?.content).toContain('return "b"');
      expect(b?.content).toContain('// src/b.ts:1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a !symbol excerpt is secret-masked like !file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-sym-mask-'));
    try {
      writeFileSync(
        join(root, 'cfg.ts'),
        'function config() {\n  const password = "hunter2-secret";\n}\n',
      );
      const ledger = {
        listEntries: () => [
          {
            symbolName: 'config',
            filePath: 'cfg.ts',
            lineStart: 1,
            lineEnd: 3,
            signature: 'function config()',
          },
        ],
      } as unknown as Pick<AstWorkingSetLedger, 'listEntries'>;
      const resolver = new ComposerMentionResolver({ tokenCounter: counter });
      resolver.register(createSymbolSource({ ledger, threadId: () => 't', root }));
      const pill = await resolver.resolve('!symbol:cfg.ts#config');
      expect(pill?.content).toContain('function config()');
      expect(pill?.content).not.toContain('hunter2-secret');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('pre-filled #thread content is capped; a throwing source leaves its ref bare', async () => {
    const resolver = new ComposerMentionResolver({ tokenCounter: counter });
    resolver.register(
      createThreadSource({
        listThreads: () => [{ threadId: 't', title: 'T' }],
        readThreadRows: async () => {
          throw new Error('db down');
        },
        handoffCompiler: compiler,
      }),
    );
    resolver.register(createTerminalSource(() => ''));
    const text = serializeUserTurnEnvelope({
      prompt: 'go',
      pills: [
        { prefix: '#', kind: 'thread', ref: '#thread:t' },
        { prefix: '#', kind: 'thread', ref: '#other', content: 'word '.repeat(2_000) },
        { prefix: '!', kind: 'terminal', ref: '!terminal', content: `TOKEN=${secret}` },
      ],
    });
    const expanded = await resolver.expandUserTurnEnvelope(text);
    const refs = parseUserTurnEnvelope(expanded.text).refs;
    expect(refs.find((r) => r.ref === '#thread:t')?.content).toBeUndefined();
    const other = refs.find((r) => r.ref === '#other')?.content ?? '';
    // The capped excerpt is still there; an empty or bare ref can't pass the size check.
    expect(other.length).toBeGreaterThan(0);
    expect(counter.countTokens(other)).toBeLessThanOrEqual(399);
    expect(expanded.text).not.toContain(secret);
  });

  test('expansion fits a byte budget; sanitizing masks client content without resolving', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-budget-'));
    try {
      writeFileSync(join(root, 'large.txt'), 'a'.repeat(20_000));
      const resolver = new ComposerMentionResolver({ tokenCounter: counter });
      resolver.register(createFileSource({ root, listFiles: async () => ['large.txt'] }));
      const text = serializeUserTurnEnvelope({
        prompt: 'summarize',
        pills: [{ prefix: '!', kind: 'file', ref: '!file:large.txt' }],
      });
      const expanded = await resolver.expandUserTurnEnvelope(text, { maxBytes: 16_384 });
      expect(Buffer.byteLength(expanded.text)).toBeLessThanOrEqual(16_384);
      expect(expanded.text).toContain('[… trimmed to fit the prompt limit]');
      expect(parseUserTurnEnvelope(expanded.text).prompt).toBe('summarize');

      const sanitized = sanitizeUserTurnEnvelope(
        serializeUserTurnEnvelope({
          prompt: 'p',
          pills: [{ prefix: '!', kind: 'terminal', ref: '!terminal', content: `k=${secret}` }],
        }),
      );
      expect(sanitized).not.toContain(secret);
      expect(sanitized).toContain('{{API_KEY_');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('placeholder masker covers cookie/session assignments and credential query params', () => {
    const masked = maskSecretsWithPlaceholders(
      'session=abcdef123456\ncookie: zyxwvu987654\nGET /cb?key=qwerty123456&x=1',
    );
    expect(masked.findings.map((f) => [f.ruleId, f.line])).toEqual([
      ['credential-assignment', 1],
      ['credential-assignment', 2],
      ['credential-query-param', 3],
    ]);
    expect(masked.text).not.toContain('abcdef123456');
    expect(masked.text).not.toContain('zyxwvu987654');
    expect(masked.text).not.toContain('qwerty123456');
  });

  test('thread slice redacts the title and keeps the visible goal behind an envelope', () => {
    const goal = serializeUserTurnEnvelope({
      prompt: 'Fix the parser',
      pills: [{ prefix: '!', kind: 'file', ref: '!file:a.ts', content: 'z '.repeat(500) }],
    });
    const rows = threadRows(1).map((r) =>
      r.kind === 'turn.started' ? { ...r, payloadJson: JSON.stringify({ prompt: goal }) } : r,
    );
    const slice = compiler.compileThreadSlice({
      threadId: 't',
      title: `deploy token=${secret}`,
      rows,
    });
    expect(slice.text).not.toContain(secret);
    expect(slice.text).toContain('Goal: Fix the parser');
  });

  test('grammar: closing fences match the opener; envelopes stop at the prompt separator', () => {
    expect(raws('````\n```\n@explore\n````\nask @plan')).toEqual(['@plan']);
    expect(raws('```\na ``` b !diff\n```\n!staged')).toEqual(['!staged']);
    const literal =
      '<attached_context>\n<context ref="!x" kind="file"/>\n</attached_context>\nexample';
    const env = serializeUserTurnEnvelope({
      prompt: literal,
      pills: [{ prefix: '!', kind: 'diff', ref: '!diff' }],
    });
    const parsed = parseUserTurnEnvelope(env);
    expect(parsed.refs.map((r) => r.ref)).toEqual(['!diff']);
    expect(parsed.prompt).toBe(literal);
  });

  test('templates: exact names, literal values, single pass, blank values take the default', () => {
    const def = {
      template: '$file|$file-name|{{pattern}}|$unknown|{{dir}}',
      argumentsSchema: [
        { name: 'file' },
        { name: 'file-name' },
        { name: 'pattern' },
        { name: 'dir', default: 'src' },
      ],
    };
    expect(
      expandSlashCommandTemplate(def, {
        values: { file: 'a.ts', 'file-name': '$file', pattern: '$&', dir: '' },
      }),
    ).toBe('a.ts|$file|$&|$unknown|src');
  });

  test('command loader: empty frontmatter, full closing delimiter, case-insensitive repo precedence', () => {
    expect(parseCommandFrontmatter('---\n---\nRun checks').body).toBe('Run checks');
    expect(parseCommandFrontmatter('---\ndescription: x\n---notes\nbody').body).toBe(
      '---\ndescription: x\n---notes\nbody',
    );
    const root = mkdtempSync(join(tmpdir(), 'composer-case-'));
    try {
      mkdirSync(join(root, 'repo', '.usagii', 'commands'), { recursive: true });
      mkdirSync(join(root, 'home', '.usagii', 'commands'), { recursive: true });
      writeFileSync(join(root, 'repo', '.usagii', 'commands', 'Review.md'), 'repo');
      writeFileSync(join(root, 'home', '.usagii', 'commands', 'review.md'), 'home');
      const cmds = loadSlashCommands({
        worktreeRoot: join(root, 'repo'),
        userHomeDir: join(root, 'home'),
      });
      expect(cmds.map((c) => [c.name, c.template])).toEqual([['Review', 'repo']]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('composer git reads disable external diff helpers and textconv', async () => {
    const calls: string[][] = [];
    const provider = createGitDiffProvider({
      root: tmpdir(),
      gitExec: async (argv) => {
        calls.push([...argv]);
        return { exitCode: 0, stdout: '', stderr: '', truncated: false } as never;
      },
    });
    await provider.workingDiff();
    await provider.stagedDiff();
    await provider.commit?.('abcdef1');
    await provider.branchDiff?.('main');
    expect(calls).toHaveLength(4);
    for (const argv of calls) {
      expect(argv).toContain('--no-ext-diff');
      expect(argv).toContain('--no-textconv');
    }
  });
});

describe('ComposerMentionResolver indexing', () => {
  test('`!` lists two-step scopes and single items; unbound kinds are disabled hints', async () => {
    const resolver = new ComposerMentionResolver();
    resolver.register(createFileSource({ root: tmpdir(), listFiles: async () => ['a.ts'] }));
    for (const s of createDiffSources({
      workingDiff: async () => 'diff --git a b',
      stagedDiff: async () => '',
    })) {
      resolver.register(s);
    }
    const rows = await resolver.search('!', '');
    const file = rows.find((r) => r.kind === 'file');
    expect(file).toMatchObject({ ref: '!file:', scope: true });
    expect(rows.find((r) => r.kind === 'diff')).toMatchObject({ ref: '!diff' });
    expect(rows.find((r) => r.kind === 'browser')).toMatchObject({ disabled: true });
    expect((await resolver.search('!', 'file:a')).map((r) => r.ref)).toEqual(['!file:a.ts']);
    expect((await resolver.resolve('!diff'))?.content).toBe('diff --git a b');
  });

  test('git diff sources mask secrets like `!file` does', async () => {
    const resolver = new ComposerMentionResolver();
    const leaked = '+DATABASE_URL=postgres://app:violet-river-42@db.example/app';
    for (const s of createDiffSources({
      workingDiff: async () => leaked,
      stagedDiff: async () => leaked,
      commit: async () => leaked,
      branchDiff: async () => leaked,
    })) {
      resolver.register(s);
    }
    for (const ref of ['!diff', '!staged', '!commit:abcd1234', '!branch:main']) {
      const pill = await resolver.resolve(ref);
      expect(pill?.content).toBeDefined();
      expect(pill?.content).not.toContain('violet-river-42');
    }
  });

  test('`@` holds agents & execution targets only; workspace kinds are refused there', () => {
    const resolver = new ComposerMentionResolver();
    expect(() =>
      resolver.register({
        prefix: '@',
        kind: 'file',
        mode: 'scoped',
        label: 'x',
        search: () => [],
        resolve: () => null,
      }),
    ).toThrow();
    resolver.register(
      createListSource({
        prefix: '@',
        kind: 'agent',
        label: 'Agents',
        items: () => ['explore', 'implement', 'review', 'verify'],
        nameOf: (n) => n,
      }),
    );
    expect(resolver.listKinds('@').map((k) => k.kind)).toEqual(['agent', 'harness']);
  });

  test('custom /commands load from .usagii/commands with argument schemas', () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-cmd-'));
    try {
      mkdirSync(join(root, '.usagii', 'commands', 'review'), { recursive: true });
      writeFileSync(
        join(root, '.usagii', 'commands', 'review', 'pr.md'),
        '---\ndescription: Review a PR\narguments:\n  - name: number\n    required: true\n---\nReview PR #$number: $ARGUMENTS\n',
      );
      writeFileSync(join(root, '.usagii', 'commands', 'ship.md'), 'Ship it');
      const cmds = loadSlashCommands({ worktreeRoot: root, userHomeDir: join(root, 'nohome') });
      const pr = cmds.find((c) => c.name === 'review:pr');
      expect(pr).toMatchObject({ source: 'custom', description: 'Review a PR' });
      expect(pr?.argumentsSchema).toEqual([{ name: 'number', required: true }]);
      expect(cmds.find((c) => c.name === 'ship')?.template).toBe('Ship it');
      expect(parseCommandFrontmatter('---\narguments: [a, b]\n---\nx').arguments).toEqual([
        { name: 'a' },
        { name: 'b' },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('TurnQueueController: Steer at next tool boundary vs. Queue after turn', () => {
  function setup() {
    // Raw events only: the controller swallows exceptions from `emit`, so validating inside the
    // callback would silently drop an invalid event. `events()` validates outside it.
    const raw: unknown[] = [];
    const dispatched: string[] = [];
    let active = true;
    const controller = new TurnQueueController({
      isTurnActive: () => active,
      emit: (e) => raw.push(e),
      dispatch: (item) => dispatched.push(item.prompt),
      now: () => 1,
    });
    const events = (): AgentEvent[] => raw.map((e) => agentEventSchema.parse(e));
    return {
      controller,
      events,
      dispatched,
      setActive: (v: boolean) => {
        active = v;
      },
    };
  }

  test('steer notes inject at the next tool boundary in FIFO order without ending the turn', () => {
    const { controller, events, dispatched } = setup();
    controller.enqueue({ id: 's1', threadId: 't', prompt: 'use bun', mode: 'steer' });
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'then docs', mode: 'queue' });
    controller.enqueue({ id: 's2', threadId: 't', prompt: 'no lodash', mode: 'steer' });
    const injected = controller.atToolBoundary('t', { turnId: 'turn-1', toolCallId: 'call-9' });
    expect(injected).toBe('[Mid-stream steer 1]: use bun\n[Mid-stream steer 2]: no lodash');
    expect(controller.atToolBoundary('t', { turnId: 'turn-1' })).toBeNull();
    const steered = events().find((e) => e.kind === 'turn_steered');
    expect(steered).toMatchObject({
      itemIds: ['s1', 's2'],
      toolCallId: 'call-9',
      turnId: 'turn-1',
    });
    // The queued follow-up is untouched until the turn settles.
    expect(controller.items('t').map((i) => i.id)).toEqual(['q1']);
    expect(dispatched).toEqual([]);
  });

  test('a settling turn leaves follow-ups buffered while the owner holds the thread', () => {
    const dispatched: string[] = [];
    let held = true;
    const controller = new TurnQueueController({
      isTurnActive: () => true,
      dispatch: (item) => dispatched.push(item.prompt),
      canDispatch: () => !held,
      now: () => 1,
    });
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'after the repair', mode: 'queue' });
    expect(controller.onTurnSettled('t', { turnId: 'turn-1', stopped: false })).toBeUndefined();
    expect(dispatched).toEqual([]);
    expect(controller.items('t').map((i) => i.id)).toEqual(['q1']);
    held = false;
    controller.dispatchNext('t');
    expect(dispatched).toEqual(['after the repair']);
  });

  test('queued follow-ups dispatch FIFO, one per settled turn', () => {
    const { controller, dispatched } = setup();
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'first', mode: 'queue' });
    controller.enqueue({ id: 'q2', threadId: 't', prompt: 'second', mode: 'queue' });
    controller.onTurnSettled('t', { turnId: 'turn-1', stopped: false });
    expect(dispatched).toEqual(['first']);
    controller.onTurnSettled('t', { turnId: 'turn-2', stopped: false });
    expect(dispatched).toEqual(['first', 'second']);
    expect(controller.onTurnSettled('t', { stopped: false })).toBeUndefined();
  });

  test('promote-to-steer moves a queued item to the boundary; cancel removes; idle promote refused', () => {
    const { controller, events, setActive } = setup();
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'a', mode: 'queue' });
    controller.enqueue({ id: 'q2', threadId: 't', prompt: 'b', mode: 'queue' });
    expect(controller.promoteToSteer('t', 'q2')).toBe(true);
    expect(controller.items('t')).toMatchObject([
      { id: 'q2', mode: 'steer', status: 'steer_queued' },
      { id: 'q1', mode: 'queue', status: 'queued' },
    ]);
    expect(controller.cancel('t', 'q1')).toBe(true);
    expect(controller.cancel('t', 'q1')).toBe(false);
    expect(controller.atToolBoundary('t', { turnId: 'x' })).toBe('[Mid-stream steer 1]: b');
    setActive(false);
    controller.enqueue({ id: 'q3', threadId: 't', prompt: 'c', mode: 'queue' });
    expect(controller.promoteToSteer('t', 'q3')).toBe(false);
    expect(
      events()
        .filter((e) => e.kind === 'turn_queued_updated')
        .map((e) => e.reason),
    ).toEqual(['enqueued', 'enqueued', 'promoted', 'cancelled', 'steered', 'enqueued']);
  });

  test('un-injected steer notes requeue to the front at turn end; explicit stop clears all', () => {
    const { controller, dispatched, events, setActive } = setup();
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'later', mode: 'queue' });
    controller.enqueue({ id: 's1', threadId: 't', prompt: 'steer late', mode: 'steer' });
    controller.onTurnSettled('t', { turnId: 'turn-1', stopped: false });
    expect(dispatched).toEqual(['steer late']);
    expect(controller.items('t').map((i) => i.id)).toEqual(['q1']);
    controller.onTurnSettled('t', { stopped: true });
    expect(controller.items('t')).toEqual([]);
    // Settlement events are schema-valid and carry the expected reasons (an invalid `requeued`
    // event would throw here instead of being dropped inside the callback).
    expect(
      events()
        .filter((e) => e.kind === 'turn_queued_updated')
        .map((e) => e.reason)
        .slice(2),
    ).toEqual(['requeued', 'dispatched', 'cleared']);
    // Steer on an idle thread is buffered as a queued follow-up instead.
    setActive(false);
    expect(controller.enqueue({ id: 's2', threadId: 't', prompt: 'x', mode: 'steer' }).mode).toBe(
      'queue',
    );
  });
});

describe('review regressions (PR 9, round 3)', () => {
  test('short assignment, bearer and query credentials are masked', () => {
    const masked = maskSecretsWithPlaceholders(
      'password=abcde\nAuthorization: Bearer abcdefg\nGET /x?auth=abcde',
    );
    expect(masked.text).not.toContain('abcde\n');
    expect(masked.text).not.toContain('abcdefg');
    expect(masked.text).not.toContain('auth=abcde');
    expect(masked.findings.map((f) => f.ruleId).sort()).toEqual(
      ['bearer-token', 'credential-assignment', 'credential-query-param'].sort(),
    );
  });

  test('query-param placeholders survive a second masking pass unchanged', () => {
    const once = maskSecretsWithPlaceholders('GET /cb?key=abcdef123456&x=1').text;
    expect(once).toMatch(/\?key=\{\{API_KEY_[0-9a-f]{8}\}\}&x=1$/);
    const twice = maskSecretsWithPlaceholders(once);
    expect(twice.text).toBe(once);
    expect(twice.findings).toEqual([]);
  });

  test('CRLF closing fences close; inline triple-backtick spans do not open a fence', () => {
    expect(raws('```\r\nexample\r\n```\r\n@explore')).toEqual(['@explore']);
    expect(raws('Example ```code``` then @explore')).toEqual(['@explore']);
    // A backtick in the info string means it is not a fence: later lines stay live.
    expect(raws('```js `x`\n@yes\n')).toEqual(['@yes']);
  });

  test('envelope parsing stays linear on adversarial input', () => {
    const evil = `<active_skill>\n${'<active_skill>\na'.repeat(20_000)}`;
    const started = performance.now();
    const parsed = parseUserTurnEnvelope(evil);
    expect(parsed.refs).toEqual([]);
    expect(parsed.prompt).toBe(evil);
    const attrs = `<attached_context>\n<context ${'a'.repeat(50_000)}/>\n</attached_context>\n\np`;
    expect(parseUserTurnEnvelope(attrs).refs).toEqual([]);
    expect(raws(`${'!'.repeat(50_000)}x`)).toEqual([]);
    expect(threadSlug(`${'-'.repeat(50_000)}x`)).toBe('x');
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test('a near-limit prompt keeps fitting after attachment expansion', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-fit-'));
    try {
      writeFileSync(join(root, 'a.txt'), 'small file body');
      const resolver = new ComposerMentionResolver();
      resolver.register(createFileSource({ root, listFiles: async () => ['a.txt'] }));
      const max = 16_384;
      const bare = (prompt: string) =>
        serializeUserTurnEnvelope({
          prompt,
          pills: [{ prefix: '!', kind: 'file', ref: '!file:a.txt' }],
        });
      const pad = max - Buffer.byteLength(bare(''));
      const text = bare('p'.repeat(pad));
      expect(Buffer.byteLength(text)).toBe(max);
      const expanded = await resolver.expandUserTurnEnvelope(text, { maxBytes: max });
      expect(Buffer.byteLength(expanded.text)).toBeLessThanOrEqual(max);
      expect(parseUserTurnEnvelope(expanded.text).prompt).toBe('p'.repeat(pad));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('slash command discovery limits', () => {
  test('loads namespaced workflows and skips oversized files and invalid names', () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-command-limits-'));
    try {
      const workflows = join(root, '.usagii', 'workflows', 'review', 'frontend');
      mkdirSync(workflows, { recursive: true });
      // Two UTF-8 bytes per é: these files land exactly at and just over the byte cap.
      const template = 'é'.repeat(16);
      writeFileSync(join(workflows, 'check.md'), template);
      writeFileSync(join(workflows, 'oversized.md'), `${template}x`);
      writeFileSync(join(workflows, 'invalid name.md'), 'Review it');
      writeFileSync(join(workflows, 'notes.txt'), 'not a command');

      expect(
        loadSlashCommands({ worktreeRoot: root, userHomeDir: root, maxFileBytes: 32 }),
      ).toEqual([{ name: 'review-frontend:check', source: 'workflow', template }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('CRLF frontmatter preserves valid inline arguments in declaration order', () => {
    const raw = [
      '---',
      'args: ["file", "focus", "not valid"]',
      'description: "Review: selected file"',
      '  - ignored',
      '---',
      'Review $file for $focus',
    ].join('\r\n');

    expect(parseCommandFrontmatter(raw)).toEqual({
      description: 'Review: selected file',
      arguments: [{ name: 'file' }, { name: 'focus' }],
      body: 'Review $file for $focus',
    });
  });
});

describe('turn queue event snapshots', () => {
  test('the combined steer and queue limit rejects only the full thread without emitting an update', () => {
    const events: AgentEvent[] = [];
    const controller = new TurnQueueController({
      isTurnActive: () => true,
      now: () => 1,
      emit: (event) => events.push(event),
    });
    for (let i = 0; i < 32; i++) {
      expect(
        controller.enqueue({
          id: `item-${i}`,
          threadId: 'full',
          prompt: `follow-up ${i}`,
          mode: i % 2 === 0 ? 'steer' : 'queue',
        }).accepted,
      ).toBe(true);
    }
    expect(controller.items('full')).toHaveLength(32);
    expect(
      controller.enqueue({ id: 'overflow', threadId: 'full', prompt: 'extra', mode: 'steer' })
        .accepted,
    ).toBe(false);
    expect(events).toHaveLength(32);
    expect(agentEventSchema.parse(events.at(-1))).toMatchObject({
      kind: 'turn_queued_updated',
      reason: 'enqueued',
      threadId: 'full',
      items: controller.items('full'),
    });

    expect(
      controller.enqueue({ id: 'other', threadId: 'other', prompt: 'extra', mode: 'steer' })
        .accepted,
    ).toBe(true);
    controller.onTurnSettled('full', { stopped: true });
    expect(controller.items('full')).toEqual([]);
    expect(controller.items('other').map((item) => item.id)).toEqual(['other']);
  });

  test('queue snapshots expose the submitted prompt while the adapter receives the expanded steer', () => {
    const events: AgentEvent[] = [];
    const controller = new TurnQueueController({
      isTurnActive: () => true,
      now: () => 1,
      emit: (event) => events.push(event),
    });
    controller.enqueue({
      id: 's1',
      threadId: 'thread',
      prompt: 'Review it\n\nInternal hook context',
      mode: 'steer',
      metadata: { payload: { prompt: 'Review it' } },
    });

    expect(events[0]).toEqual({
      v: 1,
      kind: 'turn_queued_updated',
      threadId: 'thread',
      reason: 'enqueued',
      items: [
        {
          id: 's1',
          threadId: 'thread',
          prompt: 'Review it',
          mode: 'steer',
          status: 'steer_queued',
          createdAt: 1,
        },
      ],
    });
    expect(controller.atToolBoundary('thread', { turnId: 'turn' })).toContain(
      'Review it\n\nInternal hook context',
    );
    expect(events.slice(1)).toEqual([
      { v: 1, kind: 'turn_steered', threadId: 'thread', turnId: 'turn', itemIds: ['s1'] },
      {
        v: 1,
        kind: 'turn_queued_updated',
        threadId: 'thread',
        turnId: 'turn',
        reason: 'steered',
        items: [],
      },
    ]);
  });
});

describe('review regressions (PR 9, round 4)', () => {
  const counter = new TokenCounter();
  test('a quoted passphrase with spaces is masked through its closing quote', () => {
    const masked = maskSecretsWithPlaceholders(
      'password = "correct horse \\"battery\\" staple"\nsecret: \'two words\'\nok=1',
    );
    for (const word of ['correct', 'horse', 'battery', 'staple', 'two', 'words']) {
      expect(masked.text).not.toContain(word);
    }
    expect(masked.text).toContain('ok=1');
    expect(maskSecretsWithPlaceholders(masked.text).findings).toEqual([]);
  });

  test('an unclosed quoted value is masked to the end of its line only', () => {
    const masked = maskSecretsWithPlaceholders('token="first part second\nnext line');
    expect(masked.text).not.toContain('second');
    expect(masked.text).toContain('\nnext line');
  });

  test('a basic-auth password containing @ is masked whole', () => {
    const masked = maskSecretsWithPlaceholders('db=postgres://u:p@ss@word@db.local:5432/app');
    expect(masked.text).not.toContain('ss@word');
    expect(masked.text).not.toContain('word@');
    expect(masked.text).toMatch(/:\/\/u:\{\{API_KEY_[0-9a-f]{8}\}\}@db\.local:5432\/app$/);
    expect(maskSecretsWithPlaceholders('see https://example.com:8080/a@b').text).toBe(
      'see https://example.com:8080/a@b',
    );
  });

  test('a basic-auth URL whose user name holds an @ still has its password masked', () => {
    const masked = maskSecretsWithPlaceholders(
      'see https://alice@example.com:violet-river@db.example/app',
    );
    expect(masked.text).not.toContain('violet-river');
    expect(masked.text).toMatch(
      /https:\/\/alice@example\.com:\{\{API_KEY_[0-9a-f]{8}\}\}@db\.example\/app$/,
    );
  });

  test('a URL password longer than 512 characters is masked whole', () => {
    const password = 'p'.repeat(2_000);
    const masked = maskSecretsWithPlaceholders(`postgres://app:${password}@db.example/main`);
    expect(masked.text).not.toContain('pppp');
    expect(masked.text).toMatch(/^postgres:\/\/app:\{\{API_KEY_[0-9a-f]{8}\}\}@db\.example\/main$/);
  });

  test('an unquoted value that starts with a brace is masked; a placeholder is kept', () => {
    const masked = maskSecretsWithPlaceholders('password={brace-start-secret}');
    expect(masked.text).not.toContain('brace-start-secret');
    expect(masked.findings).toHaveLength(1);
    // A second pass leaves the placeholder exactly as it was.
    expect(maskSecretsWithPlaceholders(masked.text).text).toBe(masked.text);
  });

  test('a bearer value on the next line is reported on its own line', () => {
    const masked = maskSecretsWithPlaceholders('header\nAuthorization: Bearer\nabcdefghijk');
    expect(masked.text).not.toContain('abcdefghijk');
    expect(masked.findings.find((f) => f.ruleId === 'bearer-token')?.line).toBe(3);
  });

  test('!folder lists the same entries for `src` and `src/.`, and refuses a file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-folder-'));
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'src', 'a.ts'), 'a');
      writeFileSync(join(root, 'top.ts'), 't');
      const listFiles = async () => ['src/a.ts', 'top.ts'];
      const resolver = new ComposerMentionResolver({ tokenCounter: counter });
      resolver.register(createFolderSource({ root, listFiles }));
      expect((await resolver.resolve('!folder:src'))?.content).toBe('src/a.ts');
      expect((await resolver.resolve('!folder:src/.'))?.content).toBe('src/a.ts');
      expect(await resolver.resolve('!folder:top.ts')).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a long run of scheme-like text is masked in bounded time', () => {
    const text = `${'a://b'.repeat(20_000)}${'x'.repeat(100_000)}`;
    const started = performance.now();
    maskSecretsWithPlaceholders(text);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test('a private key cut off before its END line is masked to the end of the excerpt', () => {
    const cut = 'head\n-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\nabcdef';
    const masked = maskSecretsWithPlaceholders(cut);
    expect(masked.text).toMatch(/^head\n\{\{API_KEY_[0-9a-f]{8}\}\}$/);
    const whole = '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\nafter';
    expect(maskSecretsWithPlaceholders(whole).text).toMatch(/\}\}\nafter$/);
  });

  test.skipIf(process.platform === 'win32')(
    'a named pipe in the worktree is refused without blocking',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'composer-fifo-'));
      try {
        const made = Bun.spawnSync(['mkfifo', join(root, 'pipe')]);
        expect(made.exitCode).toBe(0);
        const resolver = new ComposerMentionResolver({ tokenCounter: counter });
        resolver.register(createFileSource({ root, listFiles: async () => ['pipe'] }));
        const started = performance.now();
        const pill = await resolver.resolve('!file:pipe');
        expect(pill).toBeNull();
        expect(performance.now() - started).toBeLessThan(2_000);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test('!symbol falls back to the signature when the file grew past the read limit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-sym-big-'));
    try {
      writeFileSync(
        join(root, 'big.ts'),
        `function parse() {\n  return 1;\n}\n${'// pad\n'.repeat(80_000)}`,
      );
      const ledger = {
        listEntries: () => [
          {
            symbolName: 'parse',
            filePath: 'big.ts',
            lineStart: 1,
            lineEnd: 3,
            signature: 'function parse()',
          },
        ],
      } as unknown as Pick<AstWorkingSetLedger, 'listEntries'>;
      const resolver = new ComposerMentionResolver({ tokenCounter: counter });
      resolver.register(createSymbolSource({ ledger, threadId: () => 't', root }));
      const pill = await resolver.resolve('!symbol:big.ts#parse');
      expect(pill?.content).toBe('function parse()');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a plain prompt that starts like an envelope stays the user's text", async () => {
    const example =
      '<attached_context>\n<context ref="!file:a.ts" kind="file"/>\n</attached_context>\n\nlike this';
    const wire = serializeUserTurnEnvelope({ prompt: example, pills: [] });
    expect(wire).not.toBe(example);
    const parsed = parseUserTurnEnvelope(wire);
    expect(parsed.refs).toEqual([]);
    expect(parsed.prompt).toBe(example);
    // The engine leaves it alone: nothing to resolve.
    const resolver = new ComposerMentionResolver({ tokenCounter: counter });
    expect((await resolver.expandUserTurnEnvelope(wire)).text).toBe(wire);
    // Ordinary prompts are sent as they are.
    expect(serializeUserTurnEnvelope({ prompt: 'just text', pills: [] })).toBe('just text');
    // A typed empty block is kept too.
    const empty = '<attached_context>\n</attached_context>\n\nhi';
    expect(
      parseUserTurnEnvelope(serializeUserTurnEnvelope({ prompt: empty, pills: [] })).prompt,
    ).toBe(empty);
  });
});

describe('review regressions (dev -> main promotion)', () => {
  test('every value of a Cookie / Set-Cookie header is masked; names stay; a second pass is a no-op', () => {
    const masked = maskSecretsWithPlaceholders(
      'Cookie: theme=dark; app_sid=opaqueValue9; csrf=t0k3nvalue\nSet-Cookie: sess_xyz=abc123secret; Path=/',
    );
    for (const value of ['opaqueValue9', 't0k3nvalue', 'abc123secret']) {
      expect(masked.text).not.toContain(value);
    }
    expect(masked.text).toMatch(
      /^Cookie: theme=\{\{API_KEY_[0-9a-f]{8}\}\}; app_sid=\{\{API_KEY_[0-9a-f]{8}\}\}; csrf=/,
    );
    expect(masked.text).toContain('Set-Cookie: sess_xyz={{API_KEY_');
    expect(masked.findings.every((f) => f.ruleId === 'cookie-header')).toBe(true);
    const again = maskSecretsWithPlaceholders(masked.text);
    expect(again.text).toBe(masked.text);
    expect(again.findings).toEqual([]);
  });

  test('a quoted cookie value is masked whole; the masked-pair exemption is cookie-only', () => {
    const quoted = maskSecretsWithPlaceholders('Cookie: session="open sesame now"; x=1');
    expect(quoted.text).not.toContain('sesame');
    expect(quoted.text).not.toContain('now"');
    expect(quoted.text).toMatch(/^Cookie: session=\{\{API_KEY_[0-9a-f]{8}\}\}; x=/);
    // A non-cookie credential shaped like a masked pair keeps no plaintext prefix.
    for (const input of ['password=abc={{API_KEY_12345678}}', 'token: abc={{API_KEY_12345678}}']) {
      const masked = maskSecretsWithPlaceholders(input);
      expect(masked.text).not.toContain('abc');
      expect(masked.findings).toHaveLength(1);
    }
  });

  test('a private-key body whose BEGIN line was cut off is masked through its END line', () => {
    const body = [
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj',
      'MzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNbvJZHtCSuYEvu',
      'Zw==',
    ];
    const tail = `$ cat key.pem\n${body.join('\n')}\n-----END PRIVATE KEY-----\n$ ls`;
    const masked = maskSecretsWithPlaceholders(tail);
    for (const line of body) expect(masked.text).not.toContain(line);
    expect(masked.text).not.toContain('END PRIVATE KEY');
    expect(masked.text).toContain('$ cat key.pem');
    expect(masked.text).toContain('$ ls');
    expect(masked.findings).toMatchObject([{ ruleId: 'private-key', line: 2 }]);
    // The control keeps its header and is masked as one block, as before.
    const whole = maskSecretsWithPlaceholders(
      `-----BEGIN PRIVATE KEY-----\n${tail.split('\n').slice(1).join('\n')}`,
    );
    for (const line of body) expect(whole.text).not.toContain(line);
    expect(whole.findings).toHaveLength(1);
  });

  test('a thread slice masks a quoted passphrase in the title and in the transcript', () => {
    const compiler = new HandoffCompiler({
      astLedger: {} as AstWorkingSetLedger,
      tokenCounter: new TokenCounter(),
    });
    const rows = threadRows(2).map((r, i) =>
      i === 0
        ? { ...r, payloadJson: JSON.stringify({ prompt: 'Log in with password="hunter two"' }) }
        : r,
    );
    const slice = compiler.compileThreadSlice({
      threadId: 't',
      title: "deploy with secret: 'sesame open'",
      rows,
    });
    expect(slice.text).not.toContain('hunter two');
    expect(slice.text).not.toContain('sesame open');
    expect(slice.text).toContain('Goal: Log in with password=');
  });

  test('a dispatcher that throws puts the follow-up back and never leaks its queue slot', () => {
    let fail = true;
    const dispatched: string[] = [];
    const controller = new TurnQueueController({
      isTurnActive: () => true,
      dispatch: (item) => {
        if (fail) throw new Error('boom');
        dispatched.push(item.prompt);
      },
      now: () => 1,
    });
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'first', mode: 'queue' });
    // Far more failed attempts than the 32-slot cap: each one releases its in-flight slot.
    for (let i = 0; i < 40; i += 1) {
      expect(controller.onTurnSettled('t', { stopped: false })).toBeUndefined();
    }
    expect(controller.items('t').map((i) => i.id)).toEqual(['q1']);
    for (let i = 2; i <= 32; i += 1) {
      expect(
        controller.enqueue({ id: `q${i}`, threadId: 't', prompt: `p${i}`, mode: 'queue' }).accepted,
      ).toBe(true);
    }
    fail = false;
    expect(controller.dispatchNext('t')?.id).toBe('q1');
    expect(dispatched).toEqual(['first']);
  });

  test('without a dispatcher a follow-up stays buffered instead of being shifted', () => {
    const controller = new TurnQueueController({ isTurnActive: () => true, now: () => 1 });
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'first', mode: 'queue' });
    expect(controller.dispatchNext('t')).toBeUndefined();
    expect(controller.onTurnSettled('t', { stopped: false })).toBeUndefined();
    expect(controller.items('t').map((i) => i.id)).toEqual(['q1']);
  });
});

describe('createFileSource ranking', () => {
  test('file names come first; long paths that only contain the letters are left out', async () => {
    const source = createFileSource({
      root: '.',
      listFiles: async () => [
        'composer/readme.md',
        'conductor/other/maps/old-server.ts',
        'packages/ui/Composer.tsx',
      ],
    });
    const found = await source.search('composer');
    expect(found.map((item) => item.label)).toEqual([
      'packages/ui/Composer.tsx',
      'composer/readme.md',
    ]);
  });
});
