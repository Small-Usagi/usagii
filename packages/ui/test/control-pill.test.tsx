import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createI18n } from '../src/i18n/catalog';
import { type ControlPillState, createControlPillPort } from '../src/lib/control-pill';
import { ControlPillWindow } from '../src/pages/ControlPillWindow';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import './helpers/catalogs';

afterEach(cleanup);

const STATE: ControlPillState = {
  drawing: 1,
  lease: 7,
  app: 'Notepad',
  paused: false,
  keys: 'Mod+Alt+Escape',
};

function open(locale: 'en' | 'ja' = 'en') {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  let say: (message: unknown) => void = () => undefined;
  const port = createControlPillPort(
    async (cmd, args) => {
      calls.push([cmd, args]);
    },
    (onMessage) => {
      say = onMessage;
      return 'channel';
    },
  );
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n(locale)}>
      <ControlPillWindow port={port} />
    </PrimitiveI18nProvider>
  ));
  return {
    view,
    show: (change: Partial<ControlPillState> = {}) => say({ ...STATE, ...change }),
    say: (message: unknown) => say(message),
    sent: (cmd: string) => calls.filter(([sent]) => sent === cmd).map(([, args]) => args),
  };
}

test('it says which app the agent controls, shows the stop keys in effect, and reports its size', () => {
  const { view, show, sent } = open();
  expect(sent('control_pill_watch')).toEqual([{ page: 'channel' }]);
  expect(view.container.textContent).toBe('');
  expect(sent('control_pill_size')).toEqual([]);

  show();
  expect(view.getByRole('status').textContent).toBe('Controlling Notepad');
  const caps = () => [...view.container.querySelectorAll('kbd')].map((key) => key.textContent);
  expect(caps()).toEqual(['Ctrl', 'Alt', 'Esc']);
  expect(view.queryByRole('button', { name: 'Go on' })).toBeNull();
  expect(sent('control_pill_size')).toMatchObject([{ drawing: 1 }]);

  // Rebound in Settings meanwhile. Every drawing gets a size, also when it is the same.
  show({ drawing: 2, keys: 'Mod+Shift+F9' });
  expect(caps()).toEqual(['Ctrl', 'Shift', 'F9']);
  expect(sent('control_pill_size')).toMatchObject([{ drawing: 1 }, { drawing: 2 }]);
});

test('paused, it lets the agent go on for that control only, and Stop is always the last button', () => {
  const { view, show, sent } = open();
  show({ drawing: 2, lease: 8, paused: true });
  expect(view.getByRole('status').textContent).toBe('Paused in Notepad');
  expect(view.container.querySelector('kbd')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Go on' }));
  expect(sent('control_pill_go_on')).toEqual([{ lease: 8 }]);
  // It waits for the host's word, so a press that came too late doesn't pretend.
  expect(view.getByRole('status').textContent).toBe('Paused in Notepad');
  const last = () => view.getAllByRole('button').at(-1);
  expect(last()?.getAttribute('aria-label')).toBe('Stop everything');
  show({ drawing: 3, lease: 8 });
  expect(last()?.getAttribute('aria-label')).toBe('Stop everything');
  fireEvent.click(view.getByRole('button', { name: 'Stop everything' }));
  expect(sent('control_pill_stop')).toHaveLength(1);
});

test('it speaks the language of the app and ignores what it does not understand', () => {
  const { view, show, say } = open('ja');
  show({ paused: true });
  say({ drawing: 'x' });
  say(null);
  expect(view.getByRole('status').textContent).toBe('Notepad で一時停止中');
  expect(view.getByRole('button', { name: '再開' })).toBeTruthy();
});
