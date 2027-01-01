import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import type { CommittedRow } from '@usagii/shared';
import { ChatDetailContext } from '../src/components/chat/chat-detail';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import { parseRowsIntoTurns } from '../src/lib/chat-session';
import type { HydratedActivity } from '../src/lib/chat-session/types';

type Tool = Extract<HydratedActivity, { kind: 'tool' }>;

let toolSeq = 0;
const tool = (over: Partial<Tool> & Pick<Tool, 'toolKind'>): Tool => {
  toolSeq += 1;
  return {
    kind: 'tool',
    id: `t${toolSeq}`,
    toolCallId: `c${toolSeq}`,
    title: over.toolKind,
    status: 'completed',
    ...over,
  };
};

afterEach(cleanup);

/** The words of every tool row, with the cards forced open. */
function titles(activity: readonly HydratedActivity[], live = false): string[] {
  const view = render(() => (
    <ChatDetailContext
      value={() => ({
        chatDetail: 'verbose',
        showReplyModel: false,
        showReplyTime: false,
        showReplySpeed: false,
      })}
    >
      <ThinkingBlock live={live} activity={activity} plan={[]} thoughtText="" />
    </ChatDetailContext>
  ));
  return [...view.container.querySelectorAll('.ura-tool-row')].map(
    (row) => row.querySelector('.ura-tool-row-title')?.textContent ?? '',
  );
}

test('a tool row names what it did, never the tool', () => {
  expect(
    titles([
      tool({
        toolKind: 'search',
        title: 'grep',
        name: 'grep',
        query: 'todo',
        paths: ['packages/ui'],
      }),
      tool({ toolKind: 'search', title: 'glob', name: 'glob', query: '*.test.ts' }),
      tool({ toolKind: 'read', title: 'read', paths: ['src/app.ts'] }),
      tool({ toolKind: 'read', title: 'read', paths: ['src/util.ts'] }),
      tool({ toolKind: 'edit', title: 'edit', paths: ['src/app.ts'] }),
      tool({ toolKind: 'edit', title: 'write', name: 'write', paths: ['src/new.ts'] }),
      tool({ toolKind: 'fetch', title: 'web_search', name: 'web_search', query: 'solid 2' }),
      tool({
        toolKind: 'fetch',
        title: 'web_fetch',
        name: 'web_fetch',
        urls: ['https://example.com/docs'],
      }),
    ]).map((row) => row.replace(/[“”]/g, '"')),
  ).toEqual([
    'Searched for"todo" in ui',
    'Found files matching*.test.ts',
    'Readapp.ts, util.ts',
    'EditedTSapp.ts',
    'WroteTSnew.ts',
    'Searched the web for"solid 2"',
    'Openedexample.com/docs',
  ]);
});

test('a call whose target is not known yet says so, instead of naming the tool', () => {
  expect(titles([tool({ toolKind: 'edit', title: 'edit', status: 'in_progress' })], true)).toEqual([
    'Preparing an edit…',
  ]);
  expect(
    titles([tool({ toolKind: 'search', title: 'grep', name: 'grep', status: 'completed' })]),
  ).toEqual(['Searched files']);
});

test('a steer saved in the turn is its own bubble, between the thinking before and after it', () => {
  const row = (seq: number, kind: string, payload: Record<string, unknown>): CommittedRow => ({
    seq: String(seq),
    turnId: '00000000-0000-4000-8000-0000000000c1',
    kind,
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  });
  const [turn] = parseRowsIntoTurns(
    [
      row(1, 'turn.started', { prompt: 'go' }),
      row(2, 'thought.range', { startByte: 0, text: 'before' }),
      row(3, 'turn.steer', { itemId: 'note-1', prompt: 'use blue' }),
      row(4, 'thought.range', { startByte: 6, text: 'after' }),
    ],
    new Map(),
  );
  if (!turn) throw new Error('missing turn');
  const view = render(() => (
    <ChatDetailContext
      value={() => ({
        chatDetail: 'verbose',
        showReplyModel: false,
        showReplyTime: false,
        showReplySpeed: false,
      })}
    >
      <ThinkingBlock
        live={false}
        activity={turn.activity}
        plan={[]}
        thoughtText={turn.thoughtText}
      />
    </ChatDetailContext>
  ));
  const order = [...view.container.querySelectorAll('.ura-work-thought, [data-steer]')].map((el) =>
    el.hasAttribute('data-steer') ? 'steer' : 'thought',
  );
  expect(order).toEqual(['thought', 'steer', 'thought']);
  expect(view.container.querySelector('[data-steer]')?.textContent).toContain('use blue');
  expect(view.container.textContent).not.toContain('[Mid-stream steer');
});
