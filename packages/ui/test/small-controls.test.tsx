import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { DashedAddButton } from '../src/primitives/controls/DashedAddButton';
import { truncateMiddleText } from '../src/primitives/controls/MiddleTruncate';
import { GlobalGlassTooltip } from '../src/primitives/shared';

describe('small controls', () => {
  afterEach(() => cleanup());

  test('truncateMiddleText preserves start and end of long subagent names', () => {
    expect(truncateMiddleText('Explore', 12)).toBe('Explore');
    expect(truncateMiddleText('Accessibility & Performance Auditor', 15)).toBe('Accessib…uditor');
  });

  test('DashedAddButton primitive hides cleanly when hidden is true', () => {
    const { container } = render(() => (
      <DashedAddButton label="Add item" hidden onClick={() => {}} />
    ));
    expect(container.querySelector('[data-dashed-add="true"]')).toBeNull();
  });

  test('GlobalGlassTooltip allows multi-line wrapping without single-line truncation', () => {
    const longInfo =
      "Unlisted tools inherit the parent thread's permission policy. Spawning tools are never allowed.";
    const { getByRole } = render(() => (
      <>
        <button type="button" data-tooltip={longInfo}>
          Tools info
        </button>
        <GlobalGlassTooltip />
      </>
    ));
    const trigger = getByRole('button', { name: 'Tools info' });
    trigger.getBoundingClientRect = () =>
      ({
        left: 20,
        top: 20,
        right: 40,
        bottom: 40,
        width: 20,
        height: 20,
        x: 20,
        y: 20,
        toJSON: () => ({}),
      }) as DOMRect;
    fireEvent.pointerOver(trigger);
    const tooltip = document.querySelector('[data-global-tooltip="true"]');
    expect(tooltip).toBeTruthy();
    expect(tooltip?.textContent).toContain(longInfo);
    expect(tooltip?.className).toContain('whitespace-normal');
    expect(tooltip?.className).not.toContain('whitespace-nowrap');
    expect(tooltip?.querySelector('.truncate')).toBeNull();
  });
});
