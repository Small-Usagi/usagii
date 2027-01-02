import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { displayDocs } from '../src/dev/kit/docs/display';
import { genuiDocs } from '../src/dev/kit/docs/genui';
import type { ComponentDocEntry } from '../src/dev/kit/types';
import { createI18n } from '../src/i18n/catalog';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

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
  test('the component mock renders a sandboxed iframe with a left-aligned viewport toggle and the standard Comment button', () => {
    const view = renderEntry(genuiDocs, 'genui-mock-canvas');
    expect(view.getByText('Lumen KPI Card')).toBeTruthy();
    expect(view.queryByText('Mock')).toBeNull();
    const iframe = view.container.querySelector('iframe.ura-mock-iframe');
    expect(iframe).toBeTruthy();
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe?.getAttribute('srcdoc')).toContain('Lumen KPI');
    expect(view.getByRole('button', { name: 'Comment' })).toBeTruthy();
    expect(view.getByText('Desktop')).toBeTruthy();
    expect(view.container.querySelector('.ura-embedded-heading')?.textContent).toContain('Desktop');
    const stage = view.container.querySelector('.ura-device-viewport');
    expect(stage?.getAttribute('data-viewport')).toBe('desktop');
    fireEvent.click(view.getByRole('button', { name: 'Switch to mobile preview' }));
    expect(stage?.getAttribute('data-viewport')).toBe('mobile');
    expect(view.getByText('Mobile')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Switch to desktop preview' }));
    expect(stage?.getAttribute('data-viewport')).toBe('desktop');
  });

  test('the toggle widget example renders inside a sandboxed srcdoc iframe', () => {
    const view = renderEntry(genuiDocs, 'genui-mock-canvas', 0);
    expect(view.getByText('Notifications Toggle')).toBeTruthy();
    const iframe = view.container.querySelector('iframe.ura-mock-iframe');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe?.getAttribute('srcdoc')).toContain('Push alerts');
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
