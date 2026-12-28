import { afterEach, expect, test } from 'bun:test';
import './setup-dom';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { SettingsError } from '../src/pages/settings/shared/SettingsError';

afterEach(cleanup);

test('says whether loading or saving failed, and retries only when it can', () => {
  let retries = 0;
  const load = render(() => <SettingsError onRetry={() => retries++} />);
  expect(load.getByRole('alert').textContent).toContain("Couldn't load these settings.");
  fireEvent.click(load.getByRole('button', { name: 'Try again' }));
  expect(retries).toBe(1);
  cleanup();

  const save = render(() => <SettingsError loaded />);
  expect(save.getByRole('alert').textContent).not.toContain("Couldn't load");
  expect(save.queryByRole('button')).toBeNull();
});
