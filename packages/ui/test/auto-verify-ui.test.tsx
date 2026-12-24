import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import type { CommittedRow } from '@usagii/shared';
import {
  AutoVerifyReceiptBlock,
  type AutoVerifyReceiptPayload,
} from '../src/features/chat/blocks/AutoVerifyReceipt';
import { parseRowsIntoTurns } from '../src/lib/chat-session';

const TURN = '00000000-0000-4000-8000-0000000000a1';

function row(seq: number, kind: string, payload: Record<string, unknown>): CommittedRow {
  return {
    seq: String(seq),
    turnId: TURN,
    kind,
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  };
}

describe('auto_verify.result hydration', () => {
  test('keeps the latest receipt per attempt, sorted, and ignores malformed rows', () => {
    const base = { maxRetries: 2, command: 'bun test' };
    const turns = parseRowsIntoTurns(
      [
        row(1, 'turn.started', { prompt: 'go', agent: { route: 'acp' } }),
        row(2, 'auto_verify.result', {
          ...base,
          status: 'running',
          passed: false,
          attempt: 1,
          summary: 'Verifying: bun test',
        }),
        row(3, 'auto_verify.result', {
          ...base,
          status: 'failed',
          passed: false,
          attempt: 1,
          summary: 'bun test failed (exit 1)',
          willRetry: true,
        }),
        row(4, 'auto_verify.result', { status: 'nope' }),
      ],
      new Map(),
    );
    expect(turns[0]?.autoVerify).toEqual([
      {
        ...base,
        status: 'failed',
        passed: false,
        attempt: 1,
        summary: 'bun test failed (exit 1)',
        willRetry: true,
      },
    ]);
  });

  test('turns without receipts carry no autoVerify field', () => {
    const turns = parseRowsIntoTurns([row(1, 'turn.started', { prompt: 'go' })], new Map());
    expect(turns[0]?.autoVerify).toBeUndefined();
  });
});

describe('<AutoVerifyReceiptBlock />', () => {
  afterEach(() => cleanup());

  const payload = (p: Partial<AutoVerifyReceiptPayload>): AutoVerifyReceiptPayload => ({
    status: 'passed',
    attempt: 1,
    maxRetries: 2,
    command: 'bun test',
    summary: '[check passed (exit 0): bun test — 12 pass]',
    ...p,
  });

  test('renders a vector-glyph status pill per state, never a status dot', () => {
    for (const status of ['running', 'passed', 'failed', 'skipped'] as const) {
      const { container, unmount } = render(() => (
        <AutoVerifyReceiptBlock id="r" kind="auto-verify-receipt" payload={payload({ status })} />
      ));
      const pill = container.querySelector('.ura-auto-verify-pill');
      expect(pill?.getAttribute('data-status')).toBe(status);
      expect(pill?.getAttribute('role')).toBe('status');
      expect(pill?.querySelector('svg')).not.toBeNull();
      expect(container.querySelector('[class*="status-dot"]')).toBeNull();
      unmount();
    }
  });

  test('shows the command while running and the receipt afterwards; attempt only on retries', () => {
    const running = render(() => (
      <AutoVerifyReceiptBlock
        id="r"
        kind="auto-verify-receipt"
        payload={payload({ status: 'running' })}
      />
    ));
    expect(running.container.querySelector('.ura-auto-verify-detail')?.textContent).toBe(
      'bun test',
    );
    expect(running.container.querySelector('.ura-auto-verify-attempt')).toBeNull();
    running.unmount();
    const retry = render(() => (
      <AutoVerifyReceiptBlock
        id="r"
        kind="auto-verify-receipt"
        payload={payload({ status: 'failed', attempt: 2, summary: 'bun test failed (exit 1)' })}
      />
    ));
    expect(retry.container.querySelector('.ura-auto-verify-detail')?.textContent).toBe(
      'bun test failed (exit 1)',
    );
    expect(retry.container.querySelector('.ura-auto-verify-attempt')?.textContent).toContain('2');
  });
});
