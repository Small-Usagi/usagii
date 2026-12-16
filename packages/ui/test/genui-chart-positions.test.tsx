import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  GenUiOpenUiHostContext,
  type GenUiOpenUiHostContextValue,
  usagiiOpenUiLibrary,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import { OpenUiRenderer } from '../src/primitives/genui/openui-solid';

afterEach(() => cleanup());

const HOST: GenUiOpenUiHostContextValue = {
  status: () => 'ready',
  submittedValue: () => undefined,
  rejectionCode: () => undefined,
  turnActive: () => true,
  blockState: () => ({}),
};

function renderProgram(program: string) {
  return render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <GenUiOpenUiHostContext value={HOST}>
        <OpenUiRenderer library={usagiiOpenUiLibrary} streamText={program} isStreaming={false} />
      </GenUiOpenUiHostContext>
    </PrimitiveI18nProvider>
  ));
}

describe('OpenUI Chart argument positions', () => {
  test('style arguments saved before max and scaleLabel existed keep their positions', () => {
    const view = renderProgram(
      'root = Chart("Scores", "radar", ["A", "B", "C"], [{name: "Team", values: [1, 2, 3]}], "Team scores", null, null, null, null, "#10b981", "warning", "elevated", "compact", false, true)',
    );
    const scope = view.container.querySelector('.genui-block-content') as HTMLElement;
    expect(scope.style.getPropertyValue('--genui-accent')).toBe('#10b981');
    expect(scope.getAttribute('data-genui-density')).toBe('compact');
    expect(scope.getAttribute('data-genui-bordered')).toBe('true');
    // "warning" stays a tone and never shows up as scale text in the footer.
    expect(view.getByText('3 axes')).toBeTruthy();
  });

  test('max and scaleLabel come after the style arguments', () => {
    const view = renderProgram(
      'root = Chart("Scores", "radar", ["A", "B", "C"], [{name: "Team", values: [50, 80, 100]}], "Team scores", null, null, null, null, null, null, null, null, null, null, 100, "0–100 score")',
    );
    expect(view.getByText('3 axes · 0–100 score')).toBeTruthy();
  });
});
