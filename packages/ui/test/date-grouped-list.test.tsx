import { afterEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import type { ThreadListItem } from '@usagii/shared';
import { flush } from 'solid-js';
import { DateGroupedList } from '../src/components/chat/sidebar/DateGroupedList';
import { createI18n } from '../src/i18n/catalog';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(cleanup);

test('sessions move from Today to Yesterday when the window returns after midnight', () => {
  let now = new Date(2026, 11, 27, 23, 0).getTime();
  const thread: ThreadListItem = {
    threadId: 'a',
    title: 'a',
    archived: false,
    pinned: false,
    updatedAt: now,
    activeTurnId: null,
  };
  const { container } = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <DateGroupedList
        threads={[thread]}
        oldestFirst={false}
        drafts={() => null}
        hasDrafts={false}
        renderList={(items) => (
          <p>
            {items()
              .map((item) => item.title)
              .join()}
          </p>
        )}
        now={() => now}
      />
    </PrimitiveI18nProvider>
  ));
  const groups = () =>
    [...container.querySelectorAll('[data-date-group]')].map((el) =>
      el.getAttribute('data-date-group'),
    );
  flush();
  expect(groups()).toEqual(['today']);
  now = new Date(2026, 11, 28, 8, 0).getTime();
  document.dispatchEvent(new Event('visibilitychange'));
  flush();
  expect(groups()).toEqual(['yesterday']);
});

test('an update of the sessions keeps the list of a day, and with it whether it is folded out', () => {
  const now = new Date(2026, 11, 27, 12, 0).getTime();
  const thread = (id: string): ThreadListItem => ({
    threadId: id,
    title: id,
    archived: false,
    pinned: false,
    updatedAt: now,
    activeTurnId: null,
  });
  const [threads, setThreads] = createSyncedSignal<readonly ThreadListItem[]>([thread('a')]);
  const { container } = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <DateGroupedList
        threads={threads()}
        oldestFirst={false}
        drafts={() => null}
        hasDrafts={false}
        renderList={(items) => (
          <p>
            {items()
              .map((item) => item.title)
              .join()}
          </p>
        )}
        now={() => now}
      />
    </PrimitiveI18nProvider>
  ));
  const list = container.querySelector('p');
  setThreads([thread('a'), thread('b')]);
  flush();
  expect(container.querySelector('p')).toBe(list);
  expect(list?.textContent).toBe('a,b');
});
