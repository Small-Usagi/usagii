import './setup-dom';
import { expect, test } from 'bun:test';
import { createRoot, flush } from 'solid-js';
import {
  createPickedProject,
  onProjectSettingsRequest,
  openProjectSettings,
} from '../src/lib/project-settings-request';

test('the page changes project only once Settings may leave it, and a refused request is dropped', () => {
  const asked: (() => void)[] = [];
  const { dispose, picked } = createRoot((stop) => {
    onProjectSettingsRequest((pick) => asked.push(pick));
    const [current] = createPickedProject();
    return { dispose: stop, picked: current };
  });
  flush();
  openProjectSettings('a');
  flush();
  expect(asked).toHaveLength(1);
  expect(picked()).toBeNull();
  // The first is refused; the second is allowed.
  openProjectSettings('b');
  flush();
  expect(asked).toHaveLength(2);
  asked[1]?.();
  flush();
  expect(picked()).toBe('b');
  dispose();
});

test('an allowed project waits for a page that opens later', () => {
  const shell = createRoot((stop) => {
    onProjectSettingsRequest((pick) => pick());
    return stop;
  });
  flush();
  openProjectSettings('c');
  flush();
  const page = createRoot((stop) => ({ stop, picked: createPickedProject()[0] }));
  flush();
  expect(page.picked()).toBe('c');
  page.stop();
  shell();
});
