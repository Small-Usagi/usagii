import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { displayDocs } from '../src/dev/kit/docs/display';
import { genuiDocs } from '../src/dev/kit/docs/genui';
import type { ComponentDocEntry } from '../src/dev/kit/types';
import { createI18n } from '../src/i18n/catalog';

afterEach(() => cleanup());

function renderEntry(docs: readonly ComponentDocEntry[], id: string, example?: number) {
  const entry = docs.find((doc) => doc.id === id);
  if (!entry) throw new Error(`missing ${id} page`);
  const content = example === undefined ? entry.playground : entry.examples?.[example]?.render;
  if (!content) throw new Error(`missing example ${example} on ${id}`);
  return render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>{content()}</PrimitiveI18nProvider>
  ));
}

describe('kit MockCanvas pages', () => {
  test('the dashboard mock renders its parts with a viewport toggle and the standard Quote button', () => {
    const view = renderEntry(genuiDocs, 'genui-mock-canvas');
    expect(view.getByText('Lumen dashboard')).toBeTruthy();
    expect(view.getByText('12,480')).toBeTruthy();
    expect(view.getByText('In review')).toBeTruthy();
    expect(view.getByRole('button', { name: 'Quote' })).toBeTruthy();
    expect(view.getByText('Desktop')).toBeTruthy();
    const stage = view.container.querySelector('.ura-device-viewport');
    expect(stage?.getAttribute('data-viewport')).toBe('desktop');
    fireEvent.click(view.getByRole('button', { name: 'Switch to mobile preview' }));
    expect(stage?.getAttribute('data-viewport')).toBe('mobile');
    expect(view.getByText('Mobile')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Switch to desktop preview' }));
    expect(stage?.getAttribute('data-viewport')).toBe('desktop');
  });

  test('the settings example keeps its dark mode and sidebar layout inside the mock', () => {
    const view = renderEntry(genuiDocs, 'genui-mock-canvas', 0);
    expect(view.container.querySelector('.mock-canvas-scope')?.getAttribute('data-mock-mode')).toBe(
      'dark',
    );
    expect(view.container.querySelector('.mock-screen')?.getAttribute('data-layout')).toBe(
      'sidebar-left',
    );
    expect(view.getByText('Choose how Lumen reaches you')).toBeTruthy();
  });

  test('the DeviceViewport page switches between desktop and mobile widths', () => {
    const view = renderEntry(displayDocs, 'device-viewport');
    const frame = view.container.querySelector('.ura-device-viewport');
    expect(frame?.getAttribute('data-viewport')).toBe('desktop');
    fireEvent.click(view.getByRole('button', { name: 'Switch to mobile preview' }));
    expect(frame?.getAttribute('data-viewport')).toBe('mobile');
    expect(view.getByText('Mobile, 390px')).toBeTruthy();
  });

  test('the timeline styling page wraps each stat row in its own scope', () => {
    const view = renderEntry(genuiDocs, 'genui-style-scope');
    const scopes = view.container.querySelectorAll('.genui-block-content');
    expect([...scopes].map((scope) => scope.getAttribute('data-genui-variant'))).toEqual([
      'subtle',
      'outline',
      'elevated',
    ]);
  });
});
