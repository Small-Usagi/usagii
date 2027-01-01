import { describe, expect, test } from 'bun:test';
import { buildVirtualTrackStyle } from '../src/components/chat/timeline/virtual-styles';
import { readStyles } from './helpers/read-styles';

const track = (total: number, items: { start: number; end: number }[]) =>
  buildVirtualTrackStyle({ getTotalSize: () => total, getVirtualItems: () => items });

describe('buildVirtualTrackStyle', () => {
  test('keeps no height for drawn rows, so what follows moves with a fold', () => {
    const style = track(900, [
      { start: 0, end: 400 },
      { start: 424, end: 900 },
    ]);
    expect(style['min-height']).toBeUndefined();
    expect(style['padding-top']).toBe('0px');
    expect(style['padding-bottom']).toBe('0px');
  });

  test('keeps the space of the rows above and below that are not drawn', () => {
    const style = track(3000, [{ start: 600, end: 1200 }]);
    expect(style['padding-top']).toBe('600px');
    expect(style['padding-bottom']).toBe('1800px');
  });

  test('keeps the whole length while no row is drawn', () => {
    expect(track(600, [])['padding-bottom']).toBe('600px');
  });
});

test('a divider line has a box tall enough to be drawn between two pixels', () => {
  const css = readStyles().replaceAll('\r\n', '\n');
  const rules = [...css.matchAll(/\n\.ura-timeline-divider-rule \{([^}]*)\}/g)].map(
    (match) => match[1],
  );
  expect(
    rules.some((rule) => rule?.includes('--ura-divider-fade') && rule.includes('height: 8px')),
  ).toBe(true);
});

test('the space under "Worked for" folds along with the steps', () => {
  const css = readStyles().replaceAll('\r\n', '\n');
  expect(css).toMatch(
    /\.ura-work-fold \+ \[data-collapse-open\] \{\s*margin-block-start: calc\(var\(--ura-space-2\) \* -1\)/,
  );
  expect(css).toMatch(
    /\.ura-work-fold \+ \[data-collapse-open\] > \.ura-thinking-stack \{\s*padding-block-start: var\(--ura-space-2\)/,
  );
});
