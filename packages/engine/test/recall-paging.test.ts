import { afterEach, describe, expect, test } from 'bun:test';
import type { AdapterEvent } from '../src/adapters/contract';
import { TokenCounter } from '../src/context/tokenizer';
import { SUBAGENT_BRIDGE_TOKEN_ENV } from '../src/orchestrator/mcp-spawn-bridge';
import { clipToMatch, recallPage } from '../src/tools/recall-page';
import { liveChat } from './helpers/live-chat';
import { temps } from './helpers/snapshot-repo';

const counter = new TokenCounter();
const MORE =
  /\n\[Characters \d+ to \d+ of \d+\. For more, pass eventId=(\d+) and offset=(\d+)\.\]$/;
const lines = (word: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${word} line ${i} says something of its own.`).join(
    '\n',
  );

const open: Awaited<ReturnType<typeof liveChat>>[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
  temps.cleanup();
});

/** A chat with one turn behind it, and an agent that looks things up in the next one. */
async function chatAfter(
  prompt: string,
  events: readonly AdapterEvent[] | AsyncGenerator<AdapterEvent> = [],
) {
  const live = await liveChat({
    root: temps.make('usagii-paging-'),
    subagentBridgePipeName: 'test-pipe',
  });
  open.push(live);
  // The live chat hands the events on one by one, so a stream works as well as a list.
  live.onTurn(() => events as AdapterEvent[]);
  await live.send(prompt);
  type Args = { query?: string; eventId?: number; offset?: number };
  const during = async (work: (lookUp: (args: Args) => Promise<string>) => Promise<void>) => {
    let failed: unknown;
    let ran = false;
    live.onTurn(async () => {
      const env: Record<string, string> = Object.assign(
        {},
        ...(live.agentTurns.at(-1)?.mcpServers ?? []).map((server) => server.env ?? {}),
      );
      const token = env[SUBAGENT_BRIDGE_TOKEN_ENV] ?? '';
      const tool = 'recall_thread_history';
      try {
        await work(async (args) => {
          const call = { token, tool, arguments: { ...args } } as const;
          const found = await live.ask('context.recall.call', call, 'context.recall.result');
          expect(counter.countTokens(found.text)).toBeLessThanOrEqual(800);
          return found.text;
        });
        ran = true;
      } catch (error) {
        failed = error;
      }
      return [];
    });
    await live.send('take over', 'gemini-cli');
    if (failed) throw failed;
    expect(ran).toBe(true);
  };
  /** Reads an item to its end the way an agent does: by following each page's last line. */
  const readAll = async (lookUp: (args: Args) => Promise<string>, eventId: number) => {
    let text = '';
    let offset = 0;
    for (let page = 1; page < 200; page += 1) {
      const found = await lookUp({ eventId, offset });
      const body = found.slice(found.indexOf('\n') + 1);
      const next = MORE.exec(body);
      text += next ? body.slice(0, next.index) : body;
      if (!next) return { text, pages: page };
      expect(Number(next[1])).toBe(eventId);
      expect(Number(next[2])).toBeGreaterThan(offset);
      offset = Number(next[2]);
    }
    throw new Error('it never ended');
  };
  const seqs = (kind: string) =>
    live.db
      .query<{ seq: number }, [string, string]>(
        'SELECT seq FROM event_log WHERE thread_id = ?1 AND kind = ?2 ORDER BY seq',
      )
      .all(live.threadId, kind)
      .map((row) => row.seq);
  return { live, during, readAll, seqs };
}

describe('looking up something long', () => {
  test('a search shows the match far into a message, and where to go on', async () => {
    const prompt = `${lines('before', 60)}\nthe walrus hides here\n${lines('after', 200)}`;
    const { during, readAll } = await chatAfter(prompt);
    await during(async (lookUp) => {
      const found = await lookUp({ query: 'walrus hides' });
      expect(found).toContain('the walrus hides here');
      const [, eventId, offset] = /eventId=(\d+) and offset=(\d+)/.exec(found) ?? [];
      const next = await lookUp({ eventId: Number(eventId), offset: Number(offset) });
      const shown = found.slice(0, found.indexOf('...\n[Cut.')).slice(-40);
      const start = next.slice(next.indexOf('\n') + 1).slice(0, 40);
      expect(prompt).toContain(shown + start);
      // The reply repeats the message, so either may be the one found.
      expect((await readAll(lookUp, Number(eventId))).text).toEndWith(prompt);
    });
  });

  test('a reply stored in pieces reads as one, from the number of any piece', async () => {
    const parts = [lines('first', 200), lines('second', 200), lines('third', 200)];
    async function* slowly(): AsyncGenerator<AdapterEvent> {
      for (const text of parts) {
        yield { kind: 'text', text, tokenIndex: 0 };
        await Bun.sleep(60); // Longer than a flush, so each part is stored on its own.
      }
    }
    const { live, during, readAll, seqs } = await chatAfter('hello', slowly());
    const pieces = seqs('text.range');
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    const reply = `${parts.join('')}reply to hello`;
    await during(async (lookUp) => {
      for (const eventId of pieces) {
        expect((await readAll(lookUp, eventId)).text).toBe(reply);
      }
      // A search finds one piece; its offset counts from the start of the whole reply.
      const found = await lookUp({ query: 'third line 0' });
      const [, eventId, offset] = /eventId=(\d+) and offset=(\d+)/.exec(found) ?? [];
      const next = await lookUp({ eventId: Number(eventId), offset: Number(offset) });
      const shown = found.slice(0, found.indexOf('...\n[Cut.')).slice(-40);
      expect(reply).toContain(shown + next.slice(next.indexOf('\n') + 1).slice(0, 40));
    });
    expect(live.agentTurns).toHaveLength(2);
  });

  test('a secret that two pieces share does not shift the offset of a search', async () => {
    // Pieces end at a line, so only a secret of several lines can be in two of them.
    const keyLines = (letter: string) => `${`${letter.repeat(64)}\n`.repeat(6)}`;
    const parts = [
      `${lines('first', 5)}\n-----BEGIN PRIVATE KEY-----\n${keyLines('A')}`,
      `${keyLines('B')}-----END PRIVATE KEY-----\n${lines('walrus', 200)}`,
    ];
    async function* slowly(): AsyncGenerator<AdapterEvent> {
      for (const text of parts) {
        yield { kind: 'text', text, tokenIndex: 0 };
        await Bun.sleep(60);
      }
    }
    const { during, readAll, seqs } = await chatAfter('hello', slowly());
    expect(seqs('text.range').length).toBeGreaterThanOrEqual(2);
    await during(async (lookUp) => {
      const found = await lookUp({ query: 'walrus' });
      const [, eventId, offset] = /eventId=(\d+) and offset=(\d+)/.exec(found) ?? [];
      const { text } = await readAll(lookUp, Number(eventId));
      expect(text).not.toMatch(/AAAA|BBBB/);
      const shown = found.slice(0, found.indexOf('...\n[Cut.')).slice(-60);
      expect(text.slice(0, Number(offset))).toEndWith(shown);
    });
  });

  test('a short piece does not show its half of a secret', async () => {
    async function* slowly(): AsyncGenerator<AdapterEvent> {
      const half = (letter: string) => `${letter.repeat(64)}\n`.repeat(3);
      const before = `the key\n-----BEGIN PRIVATE KEY-----\n${half('A')}`;
      const after = `${half('B')}-----END PRIVATE KEY-----\nwalrus\n`;
      for (const text of [before, after]) {
        yield { kind: 'text', text, tokenIndex: 0 };
        await Bun.sleep(60);
      }
    }
    const { during } = await chatAfter('hello', slowly());
    await during(async (lookUp) => {
      expect(await lookUp({ query: 'walrus' })).toContain('\nwalrus');
      for (const query of ['walrus', 'key']) {
        const found = await lookUp({ query });
        expect(found).toContain('event_id=');
        expect(found).not.toMatch(/AAAA|BBBB/);
      }
    });
  });

  test('a tool output too large for the journal can be read to its end', async () => {
    const output = lines('output', 700);
    const tool = { sessionId: 's', toolCallId: 'c1' } as const;
    const { during, readAll, seqs } = await chatAfter('run it', [
      {
        kind: 'tool_call',
        ...tool,
        ordinal: 0,
        title: 'Run',
        toolKind: 'execute',
        status: 'pending',
      },
      {
        kind: 'tool_call_update',
        ...tool,
        ordinal: 1,
        status: 'completed',
        summary: 'ran',
        output,
      },
    ]);
    await during(async (lookUp) => {
      const eventId = seqs('tool.update').at(-1) ?? 0;
      const { text, pages } = await readAll(lookUp, eventId);
      expect(text).toEndWith(output);
      expect(pages).toBeGreaterThan(5);
    });
  });

  test('a secret is masked wherever a page ends', async () => {
    const key = `sk-ant-api03-${'a1B2c3D4'.repeat(12)}`;
    const { during, seqs } = await chatAfter(
      `${lines('note', 40)}\nkey ${key} end\n${lines('x', 40)}`,
    );
    await during(async (lookUp) => {
      const eventId = seqs('text.range')[0] ?? 0;
      expect(await lookUp({ eventId, offset: 1_300 })).toMatch(/key (?!sk-ant).+ end/);
      for (let offset = 1_300; offset < 2_000; offset += 7) {
        const found = await lookUp({ eventId, offset });
        expect(found).not.toMatch(/a1B2|c3D4/);
      }
    });
  });

  test('an offset past the end or without an eventId says so', async () => {
    const { during, seqs } = await chatAfter('short');
    await during(async (lookUp) => {
      const eventId = seqs('text.range')[0] ?? 0;
      expect(await lookUp({ eventId, offset: 9_999 })).toContain('Nothing more');
      expect(await lookUp({ offset: 5 })).toContain('eventId');
    });
  });
});

test('pages never split a character, and together are the whole text', () => {
  const text = '\u{1F430}\u6708'.repeat(3_000);
  let out = '';
  for (let offset = 0; ; ) {
    const page = recallPage({ eventId: 7, header: '[h]', text, offset, maxTokens: 800, counter });
    expect(counter.countTokens(page)).toBeLessThanOrEqual(800);
    expect(page.isWellFormed()).toBe(true);
    const body = page.slice(4);
    const next = MORE.exec(body);
    out += next ? body.slice(0, next.index) : body;
    if (!next) break;
    offset = Number(next[2]);
  }
  expect(out).toBe(text);
});

test('a match is found where it stands, also after letters that grow in lowercase', () => {
  const text = `${'\u0130'.repeat(5_000)}\nWalrus (a+b)\n${'tail '.repeat(5_000)}`;
  for (const query of ['walrus', 'walrus (a+b)', 'missing walrus']) {
    const { from, end } = clipToMatch(text, 0, query, 200, counter);
    expect(text.slice(from, end)).toContain('Walrus (a+b)');
  }
});

test('a match is found without its case and accents, as the search index finds it', () => {
  const counter = new TokenCounter();
  for (const [written, asked] of [
    ['\u0130', 'i'],
    ['\u0130', '\u0130'],
    ['Caf\u00e9', 'cafe'],
    ['Cafe\u0301', 'CAF\u00c9'],
  ] as const) {
    const text = `${'-- '.repeat(4_000)}\n${written}\n${'-- '.repeat(4_000)}`;
    const { from, end } = clipToMatch(text, 0, asked, 200, counter);
    expect(text.slice(from, end)).toContain(written);
  }
});

test('a match is not confused with a word the search index keeps apart', () => {
  const [plain, voiced] = ['\u304b\u304f', '\u304c\u304f'];
  const text = `${plain}\n${'-- '.repeat(4_000)}\n${voiced}\n${'-- '.repeat(4_000)}`;
  const { from, end } = clipToMatch(text, 0, voiced, 200, counter);
  expect(text.slice(from, end)).toContain(voiced);
});

test('a match at the edge of what fits is shown whole', () => {
  const words = 'the quiet walrus sleeps below the ice';
  for (let before = 150; before < 215; before += 1) {
    const text = `${'-- '.repeat(before)}${words}${' --'.repeat(4_000)}`;
    const { from, end } = clipToMatch(text, 0, words, 200, counter);
    expect(text.slice(from, end)).toContain(words);
  }
});

test('a whole word goes before the same letters inside another one', () => {
  const far = '. '.repeat(4_050);
  for (const [first, word, query] of [
    ['start', 'art', 'art'],
    ['start', 'art', 'art missing'],
    ['\u0131', 'i', 'i'],
    ['x(a+b)', '(a+b)', ' (a+b) '],
  ] as const) {
    const text = `${first}\n${far}${word}\n${far}`;
    const { from, end } = clipToMatch(text, 0, query, 200, counter);
    // The last one starts with a sign, so what stands before it doesn't matter.
    expect(from > 0).toBe(!word.startsWith('('));
    expect(text.slice(from, end)).toContain(word);
  }
  const inside = `${far}restarting\n${far}`;
  const { from, end } = clipToMatch(inside, 0, 'start', 200, counter);
  expect(inside.slice(from, end)).toContain('restarting');
});
