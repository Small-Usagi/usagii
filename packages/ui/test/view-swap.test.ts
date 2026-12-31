import './setup-dom';
import { expect, test } from 'bun:test';
import { createViewSwap } from '../src/components/chat/sidebar/view-swap';

test('a swap without motion clears what an interrupted exit left on the list', () => {
  const el = document.createElement('div');
  el.style.opacity = '0';
  el.style.transform = 'translate3d(-10px, 0, 0)';
  let applied = 0;
  createViewSwap(() => el)(1, () => {
    applied += 1;
  });
  expect(applied).toBe(1);
  expect(el.style.opacity).toBe('');
  expect(el.style.transform).toBe('');
});
