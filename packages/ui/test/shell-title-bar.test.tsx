import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { AppLogo, ShellTitleBar } from '../src/primitives';

const readRepoFile = (relPath: string): string =>
  readFileSync(resolve(import.meta.dir, '../../..', relPath), 'utf8');

function mount(platform: 'mac' | 'default'): HTMLElement {
  const root = document.createElement('div');
  document.body.appendChild(root);
  dispose = render(
    () => (
      <ShellTitleBar
        platform={platform}
        brand={<AppLogo label="Usagii" />}
        leading={<button type="button" data-testid="toggle" />}
        trailing={<button type="button" data-testid="inspector" />}
        windowControls={<div data-testid="window-controls" />}
      />
    ),
    root,
  );
  flush();
  return root;
}

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = '';
});

/** Order of the bar's landmarks, left to right. */
function order(root: HTMLElement): string[] {
  const marks = root.querySelectorAll(
    '[data-shell-brand], .ura-titlebar-traffic-inset, [data-testid]',
  );
  return Array.from(marks).map((el) =>
    el.hasAttribute('data-shell-brand')
      ? 'brand'
      : el.classList.contains('ura-titlebar-traffic-inset')
        ? 'traffic-lights'
        : (el.getAttribute('data-testid') ?? '?'),
  );
}

describe('<ShellTitleBar />', () => {
  it('puts the brand and sidebar toggle on the left and window controls on the right on Windows/Linux', () => {
    const root = mount('default');
    expect(order(root)).toEqual(['brand', 'toggle', 'inspector', 'window-controls']);
    expect(root.querySelector('[data-shell-topbar="true"]')?.getAttribute('data-platform')).toBe(
      'default',
    );
  });

  it('keeps the traffic lights clear and moves the brand to the right on macOS, without custom window controls', () => {
    const root = mount('mac');
    expect(order(root)).toEqual(['traffic-lights', 'toggle', 'inspector', 'brand']);
    expect(root.querySelector('[data-testid="window-controls"]')).toBeNull();
  });

  it('keeps the bar, brand and spacer draggable', () => {
    const root = mount('default');
    const bar = root.querySelector('[data-shell-topbar="true"]');
    expect(bar?.hasAttribute('data-tauri-drag-region')).toBe(true);
    expect(root.querySelector('[data-shell-brand]')?.hasAttribute('data-tauri-drag-region')).toBe(
      true,
    );
  });
});

describe('<AppLogo />', () => {
  it('is a labelled image whose fills come from theme classes, not colour literals', () => {
    const root = mount('default');
    const svg = root.querySelector('[data-app-logo="true"]');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe('Usagii');
    expect(svg?.querySelector('.ura-app-logo-accent')).not.toBeNull();
    expect(svg?.querySelector('.ura-app-logo-ink')).not.toBeNull();
    expect(svg?.querySelector('[fill^="#"]')).toBeNull();

    const css = readRepoFile('packages/ui/src/styles/index.css');
    expect(css).toMatch(/\.ura-app-logo-accent\s*\{\s*fill:\s*var\(--ura-accent-solid\)/);
    expect(css).toMatch(/\.ura-app-logo-ink\s*\{\s*fill:\s*var\(--ura-fg-primary\)/);
  });
});
