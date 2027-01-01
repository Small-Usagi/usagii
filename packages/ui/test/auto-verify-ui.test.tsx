import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { CommittedRow } from '@usagii/shared';
import {
  AutoVerifyReceiptBlock,
  type AutoVerifyReceiptPayload,
  passedOutput,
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
          exitCode: 1,
          durationMs: 1200,
          diagnostics: '1 fail',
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
        exitCode: 1,
        durationMs: 1200,
        diagnostics: '1 fail',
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

  const show = (p: Partial<AutoVerifyReceiptPayload>) => {
    const { container } = render(() => (
      <AutoVerifyReceiptBlock id="r" kind="auto-verify-receipt" payload={payload(p)} />
    ));
    return {
      container,
      header: container.querySelector('.ura-tools-hdr') as HTMLElement,
      says: container.querySelector('[role="status"]')?.textContent,
    };
  };

  test('a failed check opens in place to its command and output', () => {
    const { container, header, says } = show({
      status: 'failed',
      willRetry: true,
      fixing: true,
      exitCode: 2,
      durationMs: 41_000,
      diagnostics: 'date.ts: wrong type',
    });
    expect(says).toBe('Checks failed. Agent is fixing it');
    expect(header.textContent).toContain('41s');
    expect(header.textContent).not.toContain('exit');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(header);
    expect(header.getAttribute('aria-expanded')).toBe('true');
    const panel = container.querySelector('.ura-cmd-panel');
    expect(panel?.querySelector('code')?.textContent).toBe('bun test');
    expect(panel?.querySelector('pre')?.textContent).toBe('date.ts: wrong type');
    expect(panel?.getAttribute('data-failed')).toBe('true');
  });

  test('running and cancelled checks have nothing to open', () => {
    const running = show({ status: 'running', startedAt: Date.now() - 12_000 });
    expect(running.header.tagName).toBe('DIV');
    expect(running.says).toBe('Running checks. bun test');
    expect(running.header.textContent).toContain('12s');
    expect(running.container.querySelector('.ura-tool-spinner')).not.toBeNull();
    cleanup();
    const cancelled = show({ status: 'skipped' });
    expect(cancelled.header.tagName).toBe('DIV');
    expect(cancelled.says).toBe('Checks cancelled');
  });

  test('says which try it was and when it is up to the user', () => {
    const cases: [Partial<AutoVerifyReceiptPayload>, string][] = [
      [{ status: 'passed' }, 'Checks passed'],
      [{ status: 'passed', attempt: 2 }, 'Checks passed. Try 2'],
      [{ status: 'failed', willRetry: true }, 'Checks failed. Try 1'],
      [{ status: 'failed', willRetry: false }, 'Checks failed. Your turn'],
      [
        { status: 'failed', willRetry: false, attempt: 3 },
        'Checks still fail after 3 tries. Your turn',
      ],
    ];
    for (const [p, text] of cases) {
      expect(show(p).says).toBe(text);
      cleanup();
    }
  });

  test('a failure without output shows why, such as a timeout', () => {
    const { container, header } = show({
      status: 'failed',
      exitCode: null,
      summary: 'bun test failed (timed out after 60.0s)',
    });
    fireEvent.click(header);
    expect(container.querySelector('.ura-cmd-panel')?.textContent).toContain(
      'timed out after 60.0s',
    );
  });

  test('a passed check shows what it reported, not only its time', () => {
    const say = (text: string) =>
      passedOutput(`[check passed (exit 0): bun test — ${text}]`, 'bun test');
    expect(say('12 pass')).toBe('12 pass');
    expect(say('42.0s')).toBeUndefined();
    expect(say('850ms')).toBeUndefined();
    expect(say('clean')).toBeUndefined();
    expect(passedOutput('something else', 'bun test')).toBeUndefined();
  });
});
