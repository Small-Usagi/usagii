import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { ApprovalDock } from '../src/components/chat/ApprovalDock';
import { ApprovalRow } from '../src/components/chat/ApprovalRow';
import { ChatErrorAlert } from '../src/components/chat/ChatErrorAlert';
import {
  createInlineApprovals,
  InlineApprovalsContext,
} from '../src/components/chat/inline-approvals';
import { createI18n } from '../src/i18n/catalog';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { makeFakeChatSession } from './helpers/chat-session';

const ITEM = {
  requestId: 'req-1',
  turnId: 'turn-1',
  toolCallId: 'tc-1',
  toolKey: 'shell.exec',
  title: 'bun run deploy',
  toolKind: 'execute',
} as const;

const realObserver = globalThis.IntersectionObserver;
afterEach(() => {
  cleanup();
  globalThis.IntersectionObserver = realObserver;
});

describe('notices docked on the composer', () => {
  test('an approval is docked only while its own card is scrolled out of sight', async () => {
    let notify: (ratio: number) => void = () => {};
    globalThis.IntersectionObserver = class {
      constructor(callback: IntersectionObserverCallback) {
        notify = (intersectionRatio) =>
          callback(
            [{ intersectionRatio } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe(): void {}
      disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
    const inline = createInlineApprovals();
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <InlineApprovalsContext value={inline}>
          <ApprovalRow item={ITEM} />
          <ApprovalDock session={makeFakeChatSession({ turns: [], pendingApprovals: [ITEM] })} />
        </InlineApprovalsContext>
      </PrimitiveI18nProvider>
    ));
    const docked = () => view.container.querySelector('.ura-approval-dock');
    flush();
    expect(docked()).toBeNull();

    notify(0);
    await waitFor(() => expect(docked()?.textContent).toContain('bun run deploy'));

    notify(1);
    flush();
    expect(docked()).toBeNull();
    inline.dispose();
  });

  test('an error names what went wrong and goes away when dismissed', () => {
    const [code, setCode] = createSyncedSignal<string | null>('thread_busy');
    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ChatErrorAlert code={code()} onDismiss={() => setCode(null)} />
      </PrimitiveI18nProvider>
    ));
    expect(view.getByRole('alert').textContent).toContain(i18n.t('chat.error.threadBusy'));
    setCode('weird_code');
    expect(view.getByRole('alert').textContent).toContain(
      i18n.t('chat.error.generic', { code: 'weird_code' }),
    );
    fireEvent.click(view.getByRole('button', { name: i18n.t('primitive.close') }));
    expect(view.queryByRole('alert')).toBeNull();
  });
});
