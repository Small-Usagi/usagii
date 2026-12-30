import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Message, serializeUserTurnEnvelope } from '@usagii/shared';
import { AcpAdapter, type AcpAdapterOptions } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry } from '../src/acp/registry';
import { WorktreeBroker } from '../src/acp/worktree-broker';
import type { AdapterContract } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { dedupeAttachedFiles } from '../src/composer/attachment-read-dedupe';
import { TokenCounter } from '../src/context/tokenizer';
import { createAcpStore } from '../src/db/acp-store';
import { createCheckpointStore } from '../src/db/checkpoint-store';
import { createContextStore } from '../src/db/context-store';
import { createExtensibilityStore } from '../src/db/extensibility-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProjectSettingsStore } from '../src/db/project-settings-store';
import { createProjectStore } from '../src/db/project-store';
import { createProviderStore } from '../src/db/provider-store';
import { callStoreMethod } from '../src/db/store-dispatch';
import { createSubagentStore } from '../src/db/subagent-store';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { createTurnStore } from '../src/db/turn-store';
import { createUsageRailStore } from '../src/db/usage-rail-store';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { createRunScriptTool } from '../src/script/run-script-tool';
import { InlineShellRunner } from '../src/shell/inline-shell-runner';
import { buildUnifiedLineDiff } from '../src/tools/line-diff';
import { SessionReadHashTracker } from '../src/tools/read-hashes';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';
import { waitIdle } from './helpers/timing';

const T = 'thread-1';
const UNCHANGED = '[Unchanged since Turn 1 — content already in context]';
const lines = (n: number, tag = 'v'): string[] =>
  Array.from({ length: n }, (_, i) => `export const ${tag}_${i} = ${i};`);
const text = (n: number, tag?: string): string => `${lines(n, tag).join('\n')}\n`;
const edited = (n: number, at: number): string => {
  const out = lines(n);
  out[at] = 'export const changed = true;';
  return `${out.join('\n')}\n`;
};

const dirs: string[] = [];
const dbs: Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-read-hashes-'));
  dirs.push(dir);
  return dir;
}

describe('SessionReadHashTracker', () => {
  test('first read is full, an identical repeat is a receipt naming the original turn', () => {
    const tracker = new SessionReadHashTracker();
    const content = text(60);
    expect(tracker.read({ threadId: T, filePath: 'a.ts', content, turnId: 1 })).toEqual({
      mode: 'full',
      text: content,
      savedTokens: 0,
    });
    for (const turnId of [2, 3]) {
      const again = tracker.read({ threadId: T, filePath: '.\\a.ts', content, turnId });
      expect(again.mode).toBe('unchanged');
      expect(again.text).toBe(UNCHANGED);
      expect(again.savedTokens).toBeGreaterThan(0);
    }
    const stats = tracker.getStats(T);
    expect(stats).toMatchObject({ hitsUnchanged: 2, hitsDelta: 0, missesFull: 1 });
    expect(Object.values(stats).every((v) => typeof v === 'number')).toBe(true);
    // A receipt that would cost more than the file itself is never used.
    tracker.read({ threadId: T, filePath: 'tiny', content: 'ok\n', turnId: 1 });
    expect(tracker.read({ threadId: T, filePath: 'tiny', content: 'ok\n', turnId: 2 }).mode).toBe(
      'full',
    );
    // Another thread never sees this thread's baselines.
    expect(tracker.read({ threadId: 'other', filePath: 'a.ts', content, turnId: 1 }).mode).toBe(
      'full',
    );
  });

  test('POSIX paths differing only by case are separate; Windows spellings share one key', () => {
    const tracker = new SessionReadHashTracker();
    const content = text(60);
    const read = (worktreeRoot: string, filePath: string) =>
      tracker.read({ threadId: T, worktreeRoot, filePath, content, turnId: 1 }).mode;
    expect(read('/repo', 'src/A.ts')).toBe('full');
    expect(read('/repo', 'src/a.ts')).toBe('full');
    expect(read('/repo', 'src/x/../a.ts')).toBe('unchanged');
    expect(read('C:\\Repo', 'src\\A.ts')).toBe('full');
    expect(read('c:/repo/', 'SRC/a.ts')).toBe('unchanged');
    expect(read('c:/repo', 'C:\\Repo\\src\\a.ts')).toBe('unchanged');
  });

  test('a range satisfies only itself, a full read satisfies any range while unchanged', () => {
    const content = text(400);
    const ranged = new SessionReadHashTracker();
    const read = (t: SessionReadHashTracker, range?: { startLine: number; endLine?: number }) =>
      t.read({ threadId: T, filePath: 'a.ts', content, turnId: 1, ...(range ? { range } : {}) });
    expect(read(ranged, { startLine: 1, endLine: 50 }).text).toBe(
      lines(400).slice(0, 50).join('\n'),
    );
    expect(read(ranged, { startLine: 200, endLine: 300 }).mode).toBe('full');
    expect(read(ranged).mode).toBe('full');
    const partial = new SessionReadHashTracker();
    read(partial, { startLine: 1, endLine: 50 });
    expect(read(partial, { startLine: 1, endLine: 50 }).mode).toBe('unchanged');

    const full = new SessionReadHashTracker();
    read(full);
    expect(read(full, { startLine: 200, endLine: 300 }).text).toBe(UNCHANGED);
    // Once the file changed, the full baseline no longer covers a range it never saw in this form.
    const changed = full.read({
      threadId: T,
      filePath: 'a.ts',
      content: edited(400, 5),
      turnId: 2,
      range: { startLine: 200, endLine: 300 },
    });
    expect(changed.mode).toBe('full');
  });

  test('a small edit is a -U3 delta; rewrites and small files stay full', () => {
    const tracker = new SessionReadHashTracker();
    const counter = new TokenCounter();
    const read = (filePath: string, content: string, turnId: number) =>
      tracker.read({ threadId: T, filePath, content, turnId });
    read('a.ts', text(80), 1);
    const next = edited(80, 40);
    const delta = read('a.ts', next, 2);
    expect(delta.mode).toBe('delta');
    expect(delta.text).toBe(
      [
        '[Modified since Turn 1 — unified diff against prior read]',
        '--- a/a.ts',
        '+++ b/a.ts',
        '@@ -38,7 +38,7 @@',
        ...lines(80)
          .slice(37, 40)
          .map((l) => ` ${l}`),
        '-export const v_40 = 40;',
        '+export const changed = true;',
        ...lines(80)
          .slice(41, 44)
          .map((l) => ` ${l}`),
      ].join('\n'),
    );
    const fullTokens = counter.countTokens(next);
    const deltaTokens = counter.countTokens(delta.text);
    expect(delta.savedTokens).toBe(fullTokens - deltaTokens);
    expect(deltaTokens).toBeLessThanOrEqual(Math.floor(fullTokens * 0.65));
    // The delta became the baseline.
    expect(read('a.ts', next, 3).text).toBe(
      '[Unchanged since Turn 2 — content already in context]',
    );

    const rewrite = text(80, 'other');
    expect(read('a.ts', rewrite, 4)).toEqual({ mode: 'full', text: rewrite, savedTokens: 0 });

    read('small.ts', text(8), 1);
    expect(counter.countTokens(edited(8, 2))).toBeLessThan(120);
    expect(read('small.ts', edited(8, 2), 2).mode).toBe('full');

    // A ranged delta reports file line numbers.
    const range = { startLine: 101, endLine: 180 };
    tracker.read({ threadId: T, filePath: 'r.ts', content: text(300), turnId: 1, range });
    const rangedDelta = tracker.read({
      threadId: T,
      filePath: 'r.ts',
      content: edited(300, 140),
      turnId: 2,
      range,
    });
    expect(rangedDelta.text).toContain('@@ -138,7 +138,7 @@');
    expect(rangedDelta.text).not.toContain('No newline');
  });

  test('compaction, switch and rewind force full reads; a read staged earlier cannot commit', () => {
    const tracker = new SessionReadHashTracker();
    const input = { threadId: T, filePath: 'a.ts', content: text(60), turnId: 1 };
    let epoch = 0;
    for (const reason of ['compacted', 'harness_switch', 'rewind', 'closed'] as const) {
      tracker.read(input);
      expect(tracker.read(input).mode).toBe('unchanged');
      const late = tracker.stageRead({ ...input, content: edited(60, 3) });
      tracker.invalidateThread(T, reason);
      expect(tracker.trackedBytes()).toBe(0);
      expect(late.commit()).toBe(false);
      if (reason === 'closed') expect(tracker.contextEpoch(T)).toBeNull();
      expect(tracker.read(input)).toEqual({ mode: 'full', text: input.content, savedTokens: 0 });
      expect(tracker.contextEpoch(T) as number).toBeGreaterThan(epoch);
      epoch = tracker.contextEpoch(T) as number;
    }
    // forceFull returns the text and refreshes the baseline.
    const forced = tracker.read({ ...input, turnId: 9, forceFull: true });
    expect(forced).toEqual({ mode: 'full', text: input.content, savedTokens: 0 });
    expect(tracker.read({ ...input, turnId: 10 }).text).toContain('since Turn 9 ');
  });

  test('a staged read leaves no baseline and no stats until it is committed once', () => {
    const tracker = new SessionReadHashTracker();
    const input = { threadId: T, filePath: 'a.ts', content: text(60), turnId: 1 };
    const staged = tracker.stageRead(input);
    expect(tracker.stageRead(input).mode).toBe('full');
    expect(tracker.getStats().missesFull).toBe(0);
    expect(staged.commit()).toBe(true);
    expect(staged.commit()).toBe(false);
    expect(tracker.getStats().missesFull).toBe(1);
    expect(tracker.stageRead(input).mode).toBe('unchanged');
  });

  test('evicts least recently used baselines past each ceiling', () => {
    const content = text(60);
    const cost = Buffer.byteLength(content) + 400;
    const tracker = new SessionReadHashTracker({
      maxBytesPerThread: cost * 2,
      maxTotalBytes: cost * 3,
    });
    const read = (threadId: string, filePath: string) =>
      tracker.read({ threadId, filePath, content, turnId: 1 }).mode;
    read(T, 'a');
    read(T, 'b');
    expect(read(T, 'a')).toBe('unchanged');
    read(T, 'c');
    expect(tracker.trackedBytes(T)).toBeLessThanOrEqual(cost * 2);
    expect(read(T, 'a')).toBe('unchanged');
    expect(read(T, 'b')).toBe('full');
    for (let i = 0; i < 20; i += 1) read(`t${i}`, 'x');
    expect(tracker.trackedBytes()).toBeLessThanOrEqual(cost * 3);
    expect(tracker.trackedBytes(T)).toBe(0);
    expect(read('t19', 'x')).toBe('unchanged');
  });

  test('files over the single-file ceiling keep only a hash', () => {
    const tracker = new SessionReadHashTracker();
    const big = text(12_000);
    expect(Buffer.byteLength(big)).toBeGreaterThan(256 * 1024);
    tracker.read({ threadId: T, filePath: 'big', content: big, turnId: 1 });
    expect(tracker.trackedBytes()).toBeLessThan(1_000);
    expect(tracker.read({ threadId: T, filePath: 'big', content: big, turnId: 2 }).mode).toBe(
      'unchanged',
    );
    expect(
      tracker.read({ threadId: T, filePath: 'big', content: edited(12_000, 9), turnId: 3 }).mode,
    ).toBe('full');
  });

  test('masks secrets before storing, slicing or diffing', () => {
    const tracker = new SessionReadHashTracker();
    const key = 'sk-live-abcdefghijklmnopqrstuvwxyz123456';
    const pem = [
      '-----BEGIN PRIVATE KEY-----',
      ...Array.from({ length: 6 }, (_, i) => `MIIBODYLINE${i}abcdefghijklmnop`),
      '-----END PRIVATE KEY-----',
    ];
    const at = (value: string): string =>
      [`const apiKey = "${value}";`, ...pem, ...lines(80)].join('\n');
    const input = { threadId: T, filePath: 'cfg.ts', turnId: 1 };
    const first = tracker.read({ ...input, content: at(key) });
    const delta = tracker.read({ ...input, content: at(`${key}77`) });
    expect(delta.mode).toBe('delta');
    const state = JSON.stringify(
      [...(tracker as unknown as { lru: Map<string, { content: string }> }).lru.values()].map(
        (e) => e.content,
      ),
    );
    for (const out of [first.text, delta.text, state]) {
      expect(out).not.toContain(key);
      expect(out).not.toContain('MIIBODYLINE');
    }
    // A range cut inside a key block shows none of it, and later line numbers stay true.
    const cut = (startLine: number, endLine: number) =>
      tracker.read({ ...input, filePath: 'cut', content: at(key), range: { startLine, endLine } })
        .text;
    expect(cut(4, 6)).toBe('\n\n');
    expect(cut(10, 10)).toBe('export const v_0 = 0;');
  });
});

describe('buildUnifiedLineDiff', () => {
  test('applies cleanly with git for random edits, EOF newlines and CRLF', () => {
    const dir = tempDir();
    let seed = 7;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 25; round += 1) {
      const a = Array.from({ length: 1 + rand(60) }, () => `line ${rand(12)}`);
      const b = [...a];
      for (let e = 0; e <= rand(6); e += 1) {
        b.splice(rand(b.length + 1), rand(3), ...Array(rand(3)).fill(`new ${rand(5)}`));
      }
      const eol = round % 5 === 0 ? '\r\n' : '\n';
      const previous = `${a.join(eol)}${rand(2) ? eol : ''}`;
      const next = b.length ? `${b.join(eol)}${rand(2) ? eol : ''}` : `x${eol}`;
      const diff = buildUnifiedLineDiff({ previous, next, path: 'f' });
      if (previous === next) {
        expect(diff).toBeNull();
        continue;
      }
      writeFileSync(join(dir, 'f'), previous);
      writeFileSync(join(dir, 'p'), `${diff}\n`);
      // Git for Windows defaults to `core.autocrlf=true`, which would rewrite the applied file.
      execFileSync('git', ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', 'p'], {
        cwd: dir,
        stdio: 'pipe',
      });
      expect(readFileSync(join(dir, 'f'), 'utf8')).toBe(next);
    }
  });

  test('gives up past its line and edit bounds', () => {
    expect(
      buildUnifiedLineDiff({ previous: text(4_001), next: edited(4_001, 1), path: 'f' }),
    ).toBeNull();
    expect(
      buildUnifiedLineDiff({ previous: text(1_000), next: text(1_000, 'w'), path: 'f' }),
    ).toBeNull();
  });
});

const envelope = (file: string, content: string, prompt = 'look'): string =>
  serializeUserTurnEnvelope({
    prompt,
    pills: [{ prefix: '!', kind: 'file', ref: `!file:${file}`, label: file, content }],
  });

describe('ACP delivery', () => {
  test('fs/read_text_file always returns real text, so read, edit, write keeps the file intact', async () => {
    const dir = tempDir();
    const original = `const apiKey = "sk-live-abcdefghijklmnopqrstuvwxyz123456";\n${text(60)}`;
    writeFileSync(join(dir, 'a.ts'), original);
    const broker = new WorktreeBroker({
      worktreeRoot: dir,
      sessionKey: T,
      authorizeMutation: async () => true,
    });
    for (let i = 0; i < 3; i += 1) {
      const { content } = await broker.readTextFile({ path: 'a.ts' });
      expect(content).toBe(readFileSync(join(dir, 'a.ts'), 'utf8'));
      await broker.writeTextFile({ path: 'a.ts', content: `${content}// edit ${i}\n` });
    }
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe(
      `${original}// edit 0\n// edit 1\n// edit 2\n`,
    );
  });

  test('dedupeAttachedFiles replaces only complete !file contents and commits on demand', () => {
    const tracker = new SessionReadHashTracker();
    const run = (prompt: string, turnId: number) =>
      dedupeAttachedFiles({ tracker, threadId: T, turnId, prompt });
    const prompt = envelope('src/My%20File.ts', text(60), 'see <context kind="x"> $& here');
    expect(run(prompt, 1).prompt).toBe(prompt);
    const second = run(prompt, 1);
    expect(second.prompt).toBe(prompt);
    second.commit();
    const third = run(prompt, 2);
    expect(third.prompt).toBe(prompt.replace(text(60), () => UNCHANGED));
    for (const cut of ['[… truncated]', '[… 12 bytes omitted]']) {
      const trimmed = envelope('cut.ts', `${text(60)}${cut}`);
      run(trimmed, 1).commit();
      expect(run(trimmed, 2).prompt).toBe(trimmed);
    }
    expect(run('plain prompt', 3).prompt).toBe('plain prompt');
  });

  test('AcpAdapter reports resumption and delivers the rewrite only on completed prompts', async () => {
    const peer = resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts');
    const registry = new HarnessRegistry();
    registry.upsertCustomHarness({
      harnessId: 'custom:mock',
      displayName: 'Mock ACP',
      command: process.execPath,
      args: ['run', peer],
      envAllowlist: ['MOCK_ACP_MODE'],
    });
    registry.setCertification('custom:mock', {
      state: 'available',
      blocker: null,
      verifiedVersion: '2.1.0',
      capabilityTestDate: '2026-11-22',
    });
    const base = registry.resolveLaunchable('custom:mock');
    const launch = { ...base, manifest: { ...base.manifest, harnessId: 'opencode' } };
    const run = async (mode: string, extra: Partial<AcpAdapterOptions>, turns = 1) => {
      const seen: Array<{ sessionId: string; resumed: boolean }> = [];
      let delivered = 0;
      let reply = '';
      const adapter = new AcpAdapter({
        launch,
        dialect: OPENCODE_ACP_DIALECT,
        // Spawn roots must be Windows paths; the peer itself is spawned directly on any host.
        worktreeRoot: 'C:\\repo',
        spawnImpl: (() =>
          spawn(process.execPath, ['run', peer], {
            env: { ...process.env, MOCK_ACP_MODE: mode },
            stdio: 'pipe',
          })) as unknown as typeof spawn,
        threadId: T,
        approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
        baseEnv: { ...process.env, MOCK_ACP_MODE: mode },
        preparePrompt: ({ sessionId, resumed }) => {
          seen.push({ sessionId, resumed });
          return {
            prompt: `REWRITTEN ${seen.length}`,
            onDelivered: () => {
              delivered += 1;
            },
          };
        },
        ...extra,
      });
      try {
        for (let i = 0; i < turns; i += 1) {
          for await (const ev of adapter.start(
            { turnId: `t${i}`, prompt: 'original', seed: 1 },
            { mode: 'build' },
          )) {
            if (ev.kind === 'text') reply += ev.text;
          }
          await adapter.settle();
        }
      } finally {
        await adapter.dispose();
      }
      return { seen, delivered, reply };
    };
    const live = await run('standard', {}, 2);
    expect(live.seen.map((s) => s.resumed)).toEqual([false, true]);
    expect(live.delivered).toBe(2);
    expect(live.reply).toStartWith('MockReply:REWRITTEN 1');
    expect((await run('standard', { resumeSessionId: 'sess-a' })).seen).toEqual([
      { sessionId: 'sess-a', resumed: true },
    ]);
    const lost = await run('fail_session_load', { resumeSessionId: 'sess-a' });
    expect(lost.seen[0]?.resumed).toBe(false);
    const broken = await run('standard', {
      preparePrompt: () => {
        throw new Error('nope');
      },
    });
    expect(broken.reply).toBe('MockReply:original');
  });
});

function cmd<K extends DurableInboundMessage['type']>(
  type: K,
  payload: Extract<DurableInboundMessage, { type: K }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

/** The worker's real stores on an in-memory database (a profile file must be on a Windows path). */
function inProcessWorker(): SqliteWorkerClient {
  const db = new Database(':memory:');
  dbs.push(db);
  runMigrations(db, MIGRATIONS);
  const stores: Record<string, object> = {
    turn: createTurnStore(db, Date.now),
    threadOp: createThreadOpsStore(db, Date.now),
    acpOp: createAcpStore(db, Date.now),
    contextOp: createContextStore(db, Date.now),
    extensibilityOp: createExtensibilityStore(db, Date.now),
    projectOp: createProjectStore(db, Date.now),
    providerOp: createProviderStore(db, Date.now),
    subagentOp: createSubagentStore(db, Date.now),
    projectSettingsOp: createProjectSettingsStore(db, Date.now),
    usageRailOp: createUsageRailStore(db, Date.now),
    checkpointOp: createCheckpointStore(db, Date.now),
  };
  const ops = Object.entries(stores).map(([op, store]) => [
    op,
    async (method: string, input: unknown) => callStoreMethod(store, method, input, op),
  ]);
  return Object.fromEntries(ops) as unknown as SqliteWorkerClient;
}

describe('DurableChatService delta reads', () => {
  async function setup() {
    const dir = tempDir();
    const worker = inProcessWorker();
    const registry = new HarnessRegistry();
    for (const harnessId of ['opencode', 'gemini-cli']) {
      registry.setCertification(
        harnessId,
        {
          state: 'available',
          blocker: null,
          verifiedVersion: '2.1.0',
          capabilityTestDate: '2026-11-22',
        },
        `C:\\Tools\\${harnessId}.exe`,
      );
    }
    const tracker = new SessionReadHashTracker();
    const delivered: string[] = [];
    const session = { id: 's1', resumed: false, completes: true };
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'p',
      profileId: 'p',
      flushIntervalMs: 20,
      registry,
      defaultWorktreeRoot: dir,
      readHashTracker: tracker,
      acpAdapterFactory: ({ preparePrompt }) =>
        ({
          probe: async () => ({}),
          start: async function* (turn: { prompt: string; turnId: string }) {
            const prepared = preparePrompt?.({
              prompt: turn.prompt,
              turnId: turn.turnId,
              sessionId: session.id,
              resumed: session.resumed,
            });
            delivered.push(prepared?.prompt ?? '');
            if (session.completes) prepared?.onDelivered?.();
            session.resumed = true;
            yield { kind: 'done', reason: 'completed' };
          },
          requestStop: async () => ({ stopped: true, reason: 'requested' }),
          settle: async () => ({
            outcome: 'completed',
            observedEffects: [],
            usage: { inputTokens: 1, outputTokens: 1, provenance: 'reported' },
          }),
        }) as unknown as AdapterContract,
    });
    const created = await chat.handleCommand(cmd('thread.create', { title: 't' }));
    const threadId = (created.payload as { threadId: string }).threadId;
    writeFileSync(join(dir, 'a.ts'), text(60));
    const send = async (): Promise<{ readonly reply: Message; readonly prompt: string }> => {
      const before = delivered.length;
      const reply = await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: serializeUserTurnEnvelope({
            prompt: 'look',
            pills: [{ prefix: '!', kind: 'file', ref: '!file:a.ts', label: 'a.ts' }],
          }),
          presetId: 'builder',
          route: 'acp',
          harnessId: 'opencode',
        }),
      );
      await waitIdle(chat);
      return { reply, prompt: delivered.slice(before).join('') };
    };
    return { dir, chat, tracker, threadId, send, session, worker };
  }

  test('repeated !file is a receipt or delta for the agent while the journal keeps the full text', async () => {
    const { dir, send, session, worker, threadId } = await setup();
    expect((await send()).prompt).toContain(text(60));
    const second = await send();
    expect(second.prompt).toContain(UNCHANGED);
    expect(second.prompt).not.toContain('v_30');
    writeFileSync(join(dir, 'a.ts'), edited(60, 30));
    expect((await send()).prompt).toContain('[Modified since Turn 1 —');
    const meta = await worker.threadOp<{ prompt: string }>('getTurnPromptMeta', {
      principalId: 'p',
      threadId,
      turnId: (second.reply.payload as { turnId: string }).turnId,
    });
    expect(meta.prompt).toContain(text(60));
    // Another session, even a resumed one, never saw those reads.
    session.id = 's2';
    expect((await send()).prompt).toContain(edited(60, 30));
  });

  test('an undelivered prompt and a lost session never leave a baseline behind', async () => {
    const { send, session } = await setup();
    session.completes = false;
    await send();
    session.completes = true;
    expect((await send()).prompt).toContain(text(60));
    expect((await send()).prompt).toContain('[Unchanged since Turn 2 ');
    session.resumed = false;
    expect((await send()).prompt).toContain(text(60));
  });

  test('compaction, harness switch, rewind and delete invalidate the thread', async () => {
    const { chat, tracker, threadId, send } = await setup();
    const { reply } = await send();
    const turnId = (reply.payload as { turnId: string }).turnId;
    for (let i = 0; i < 6; i += 1) expect((await send()).prompt).toContain(UNCHANGED);

    const expectInvalidated = async (): Promise<void> => {
      expect((await send()).prompt).toContain(text(60));
      expect((await send()).prompt).toContain('[Unchanged since Turn ');
    };
    expect((await chat.runManualCompaction(threadId)).compacted).toBe(true);
    await expectInvalidated();

    const switched = await chat.handleCommand(
      cmd('harness.switch', { threadId, targetRoute: 'acp', targetHarnessId: 'gemini-cli' }),
    );
    expect(switched.type).toBe('harness.switched');
    await expectInvalidated();

    await chat.handleCommand(cmd('turn.rewind', { threadId, turnId, scope: 'code' }));
    await expectInvalidated();

    expect(tracker.contextEpoch(threadId)).not.toBeNull();
    await chat.handleCommand(cmd('thread.delete', { threadId }));
    expect(tracker.contextEpoch(threadId)).toBeNull();
  });
});

describe('run_script fs.readDelta', () => {
  test('fs.read stays parseable; readDelta commits only what the output delivered', async () => {
    const dir = tempDir();
    const json = JSON.stringify({ name: 'pkg', items: lines(60) }, null, 2);
    writeFileSync(join(dir, 'package.json'), json);
    const tracker = new SessionReadHashTracker();
    const tool = createRunScriptTool({
      inlineShellRunner: new InlineShellRunner({
        getWorktreePath: () => dir,
        getPermissionRules: () => [],
      }),
      readHashTracker: tracker,
    });
    const run = async (code: string, turnNumber?: number): Promise<string> => {
      const res = await tool.execute({
        threadId: T,
        worktreePath: dir,
        args: { code, description: 'read' },
        ...(turnNumber === undefined ? {} : { turnNumber }),
      });
      expect(res.errorMessage).toBeUndefined();
      return res.output;
    };
    // Read but not returned: the model never saw it.
    expect(await run(`(await fs.readDelta('package.json')).length`, 1)).toBe(String(json.length));
    expect(await run(`({ body: await fs.readDelta('package.json') })`, 2)).toContain('v_59');
    expect(await run(`await fs.readDelta('package.json')`, 3)).toBe(
      '[Unchanged since Turn 2 — content already in context]',
    );
    expect(await run(`JSON.parse(await fs.read('package.json')).name`, 4)).toBe('pkg');
    expect(await run(`await fs.readDelta('./package.json', { forceFull: true })`, 5)).toBe(json);
    expect(await run(`await fs.readDelta('package.json')`)).toBe(json);
    expect(existsSync(join(dir, '.git'))).toBe(false);
  });

  test('normalizes WSL /mnt/<drive> paths with Windows drive paths for prune invalidation', () => {
    const tracker = new SessionReadHashTracker();
    const content = text(60);
    const first = tracker.read({
      threadId: T,
      filePath: 'C:\\repo\\src\\app.ts',
      content,
      turnId: 1,
    });
    expect(first.mode).toBe('full');
    expect(
      tracker.read({ threadId: T, filePath: '/mnt/c/repo/src/app.ts', content, turnId: 2 }).mode,
    ).toBe('unchanged');
    tracker.onContextItemPruned(T, 'evt-1', ['/mnt/c/repo/src/app.ts']);
    expect(
      tracker.read({ threadId: T, filePath: 'C:\\repo\\src\\app.ts', content, turnId: 3 }).mode,
    ).toBe('full');
  });
});
