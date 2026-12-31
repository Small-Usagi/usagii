import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createI18n } from '../src/i18n/catalog';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { ActionRow } from '../src/primitives/controls/ActionRow';
import { Button, type ButtonVariant } from '../src/primitives/controls/Button';
import { Checkbox } from '../src/primitives/controls/Checkbox';
import { Switch } from '../src/primitives/controls/Switch';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { CATALOGS } from './helpers/catalogs';

function describedByIds(element: Element): string[] {
  return (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
}

describe('Button primitive', () => {
  test('renders default secondary button, variants, sizes, and invokes click handler', () => {
    let clicks = 0;
    const { getByRole, unmount } = render(() => (
      <Button
        onClick={() => {
          clicks += 1;
        }}
      >
        Cancel
      </Button>
    ));

    const button = getByRole('button', { name: 'Cancel' }) as HTMLButtonElement;
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('data-variant')).toBe('secondary');
    expect(button.getAttribute('data-size')).toBe('md');
    fireEvent.click(button);
    expect(clicks).toBe(1);
    unmount();

    for (const variant of ['primary', 'secondary', 'ghost', 'destructive'] as ButtonVariant[]) {
      const view = render(() => (
        <Button variant={variant} size="lg">
          {variant}
        </Button>
      ));
      const el = view.getByRole('button', { name: variant });
      expect(el.getAttribute('data-variant')).toBe(variant);
      expect(el.getAttribute('data-size')).toBe('lg');
      view.unmount();
    }
  });

  test('forwards type, id, ref, onMouseDown, and ARIA attributes', () => {
    let refEl: HTMLButtonElement | undefined;
    let prevented = false;
    const { getByRole } = render(() => (
      <Button
        id="open-menu-btn"
        type="submit"
        ariaLabel="Theme actions"
        ariaDescribedBy="theme-hint"
        ariaHasPopup="menu"
        ariaExpanded={true}
        ref={(el) => {
          refEl = el;
        }}
        onMouseDown={(event: MouseEvent) => {
          event.preventDefault();
          prevented = event.defaultPrevented;
        }}
      >
        Actions
      </Button>
    ));

    const button = getByRole('button', { name: 'Theme actions' }) as HTMLButtonElement;
    expect(button.id).toBe('open-menu-btn');
    expect(button.getAttribute('type')).toBe('submit');
    expect(refEl).toBe(button);
    expect(button.getAttribute('aria-label')).toBe('Theme actions');
    expect(describedByIds(button)).toContain('theme-hint');
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('true');

    fireEvent.mouseDown(button);
    expect(prevented).toBe(true);
  });

  test('blocks click and keyboard activation when disabled', () => {
    let clicks = 0;
    const { getByRole } = render(() => (
      <Button
        variant="primary"
        disabled
        onClick={() => {
          clicks += 1;
        }}
      >
        Save changes
      </Button>
    ));

    const button = getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.keyDown(button, { key: ' ' });
    expect(clicks).toBe(0);
  });

  test('keeps focusability, renders spinner and status note, and suppresses activation while loading', () => {
    let clicks = 0;
    const { getByRole } = render(() => (
      <Button
        variant="primary"
        loading
        loadingLabel="Saving changes"
        onClick={() => {
          clicks += 1;
        }}
      >
        Save
      </Button>
    ));

    const button = getByRole('button') as HTMLButtonElement;
    const status = getByRole('status');
    const spinner = button.querySelector('svg');

    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(spinner?.getAttribute('aria-hidden')).toBe('true');
    expect(status.textContent).toContain('Saving changes');

    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.keyDown(button, { key: ' ' });
    expect(clicks).toBe(0);
  });

  test('icon-only: the spinner replaces the icon while loading, and the icon returns', () => {
    const [loading, setLoading] = createSignal(false);
    const { getByRole, queryByTestId } = render(() => (
      <Button iconOnly ariaLabel="Refresh" loading={loading()}>
        <svg data-testid="icon" aria-hidden="true" />
      </Button>
    ));
    const button = getByRole('button', { name: 'Refresh' });
    expect(button.querySelectorAll('.ura-btn-content')).toHaveLength(1);
    setLoading(true);
    expect(queryByTestId('icon')).toBeNull();
    expect(button.querySelectorAll('.ura-btn-content')).toHaveLength(1);
    setLoading(false);
    expect(queryByTestId('icon')).not.toBeNull();
  });

  test('a labeled button presses its icons and label as one group', () => {
    const { getByRole } = render(() => (
      <Button
        leadingIcon={<svg data-testid="lead" aria-hidden="true" />}
        trailingIcon={<svg data-testid="trail" aria-hidden="true" />}
      >
        Commit
      </Button>
    ));
    const button = getByRole('button', { name: 'Commit' });
    const groups = button.querySelectorAll('.ura-btn-content');
    // One group shrinks toward the button's middle, so the icons move with the label.
    expect(groups).toHaveLength(1);
    const group = groups[0] as HTMLElement;
    expect(group.querySelector('[data-testid="lead"]')).not.toBeNull();
    expect(group.querySelector('[data-testid="trail"]')).not.toBeNull();
    expect(group.textContent).toContain('Commit');
  });

  test('localizes loading status fallback via locale prop and PrimitiveI18nProvider', () => {
    const { getByRole, unmount } = render(() => (
      <Button loading locale="ja">
        Save
      </Button>
    ));
    expect(getByRole('status').textContent).toContain(CATALOGS.ja['primitive.loading']);
    unmount();

    const i18n = createI18n('en');
    const rendered = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Button loading>Save</Button>
      </PrimitiveI18nProvider>
    ));

    for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
      i18n.setLocale(locale);
      expect(rendered.getByRole('status').textContent).toContain(
        CATALOGS[locale]['primitive.loading'],
      );
    }
  });

  test('sets aria-invalid and links aria-describedby to PrimitiveErrorNote on error', () => {
    const { getByRole } = render(() => (
      <Button
        variant="secondary"
        ariaDescribedBy="save-hint"
        error="Save failed. Check permissions."
      >
        Retry save
      </Button>
    ));

    const button = getByRole('button', { name: 'Retry save' });
    const alert = getByRole('alert');
    expect(button.getAttribute('aria-invalid')).toBe('true');
    expect(alert.id.length).toBeGreaterThan(0);
    expect(alert.textContent).toContain('Save failed. Check permissions.');
    expect(describedByIds(button)).toContain('save-hint');
    expect(describedByIds(button)).toContain(alert.id);
  });
});

describe('Checkbox primitive', () => {
  test('renders native checkbox inside label, supports ariaLabel, and toggles on click/change', () => {
    const seen: boolean[] = [];
    const [checked, setChecked] = createSignal(false);
    const { getByRole, unmount } = render(() => (
      <Checkbox
        id="audit-log"
        label="Keep local audit log"
        checked={checked()}
        onChange={(next) => {
          seen.push(next);
          setChecked(next);
        }}
      />
    ));

    const input = getByRole('checkbox', { name: 'Keep local audit log' }) as HTMLInputElement;
    expect(input.id).toBe('audit-log');
    expect(input.closest('label')).toBeTruthy();
    expect(input.checked).toBe(false);

    fireEvent.click(input);
    expect(seen).toEqual([true]);
    expect(input.checked).toBe(true);

    input.checked = false;
    fireEvent.change(input);
    expect(seen).toEqual([true, false]);
    expect(input.checked).toBe(false);
    unmount();

    const unlabeled = render(() => (
      <Checkbox ariaLabel="Include diagnostic trace" checked={false} onChange={() => {}} />
    ));
    expect(
      unlabeled
        .getByRole('checkbox', { name: 'Include diagnostic trace' })
        .getAttribute('aria-label'),
    ).toBe('Include diagnostic trace');
  });

  test('syncs indeterminate DOM property and aria-checked=mixed reactively', () => {
    const [indeterminate, setIndeterminate] = createSignal(true);
    const { getByRole } = render(() => (
      <Checkbox
        label="Select all themes"
        checked={false}
        indeterminate={indeterminate()}
        onChange={() => {}}
      />
    ));

    const input = getByRole('checkbox', { name: 'Select all themes' }) as HTMLInputElement;
    expect(input.indeterminate).toBe(true);
    expect(input.getAttribute('aria-checked')).toBe('mixed');

    setIndeterminate(false);
    expect(input.indeterminate).toBe(false);
    expect(input.getAttribute('aria-checked')).not.toBe('mixed');
  });

  test('blocks onChange when disabled or loading and renders localized required/status/error', () => {
    let calls = 0;
    const disabledRender = render(() => (
      <Checkbox
        label="Locked policy"
        checked={true}
        disabled
        onChange={() => {
          calls += 1;
        }}
      />
    ));
    const disabledInput = disabledRender.getByRole('checkbox', {
      name: 'Locked policy',
    }) as HTMLInputElement;
    expect(disabledInput.disabled).toBe(true);
    fireEvent.click(disabledInput);
    fireEvent.change(disabledInput);
    fireEvent.keyDown(disabledInput, { key: ' ' });
    expect(calls).toBe(0);
    disabledRender.unmount();

    const i18n = createI18n('en');
    const loadingErrorRender = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Checkbox
          label="Confirm backup policy"
          checked={false}
          required
          loading
          error="Confirm backup policy before continuing."
          onChange={() => {
            calls += 1;
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const input = loadingErrorRender.getByRole('checkbox');
    const alert = loadingErrorRender.getByRole('alert');
    const status = loadingErrorRender.getByRole('status');

    expect(input.getAttribute('aria-busy')).toBe('true');
    expect(input.getAttribute('aria-required')).toBe('true');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(alert.textContent).toContain('Confirm backup policy before continuing.');
    expect(describedByIds(input)).toContain(alert.id);

    fireEvent.click(input);
    fireEvent.change(input);
    fireEvent.keyDown(input, { key: ' ' });
    expect(calls).toBe(0);

    for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
      i18n.setLocale(locale);
      expect(loadingErrorRender.container.textContent).toContain(
        CATALOGS[locale]['primitive.required'],
      );
      expect(status.textContent).toContain(CATALOGS[locale]['primitive.loading']);
    }
  });
});

describe('Switch primitive', () => {
  test('renders role=switch linked via aria-labelledby or ariaLabel and toggles on click/Space/Enter', () => {
    const transitions: boolean[] = [];
    const [checked, setChecked] = createSignal(false);

    const { getByRole, unmount } = render(() => (
      <Switch
        id="reduce-motion-switch"
        label="Reduce motion"
        checked={checked()}
        onChange={(next) => {
          transitions.push(next);
          setChecked(next);
        }}
      />
    ));

    const sw = getByRole('switch', { name: 'Reduce motion' }) as HTMLButtonElement;
    expect(sw.id).toBe('reduce-motion-switch');
    expect(sw.getAttribute('type')).toBe('button');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    const labelledBy = sw.getAttribute('aria-labelledby');
    expect(document.getElementById(labelledBy ?? '')?.textContent).toContain('Reduce motion');

    fireEvent.click(sw);
    expect(transitions).toEqual([true]);
    expect(sw.getAttribute('aria-checked')).toBe('true');

    expect(fireEvent.keyDown(sw, { key: ' ' })).toBe(false);
    expect(transitions).toEqual([true, false]);
    expect(sw.getAttribute('aria-checked')).toBe('false');

    expect(fireEvent.keyDown(sw, { key: 'Enter' })).toBe(false);
    expect(transitions).toEqual([true, false, true]);
    expect(sw.getAttribute('aria-checked')).toBe('true');

    fireEvent.keyDown(sw, { key: 'Escape' });
    expect(transitions).toEqual([true, false, true]);
    unmount();

    const ariaOnly = render(() => (
      <Switch ariaLabel="Reduce transparency" checked={false} onChange={() => {}} />
    ));
    const ariaSw = ariaOnly.getByRole('switch', { name: 'Reduce transparency' });
    expect(ariaSw.getAttribute('aria-label')).toBe('Reduce transparency');
    expect(ariaSw.getAttribute('aria-checked')).toBe('false');
  });

  test('reflects external value changes without WAAPI', () => {
    const [checked, setChecked] = createSignal(false);
    const { getByRole } = render(() => (
      <Switch ariaLabel="Sync setting" checked={checked()} onChange={setChecked} />
    ));
    const sw = getByRole('switch', { name: 'Sync setting' });
    const thumb = sw.querySelector<HTMLSpanElement>('.ura-switch-thumb');
    if (!thumb) throw new Error('Switch thumb not found');
    Object.defineProperty(thumb, 'animate', { value: undefined });
    Object.defineProperty(thumb, 'offsetLeft', {
      get: () => (sw.getAttribute('aria-checked') === 'true' ? 12 : 0),
    });

    setChecked(true);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(thumb.style.transform).toBe('');
    setChecked(false);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(thumb.style.transform).toBe('');
  });

  test('blocks toggling when disabled or loading and renders status and error notes', () => {
    let calls = 0;
    const disabledRender = render(() => (
      <Switch
        label="Policy locked"
        checked={true}
        disabled
        onChange={() => {
          calls += 1;
        }}
      />
    ));
    const disabledSwitch = disabledRender.getByRole('switch', {
      name: 'Policy locked',
    }) as HTMLButtonElement;
    expect(disabledSwitch.disabled).toBe(true);
    fireEvent.click(disabledSwitch);
    fireEvent.keyDown(disabledSwitch, { key: ' ' });
    fireEvent.keyDown(disabledSwitch, { key: 'Enter' });
    expect(calls).toBe(0);
    disabledRender.unmount();

    const i18n = createI18n('en');
    const loadingRender = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Switch
          label="Apply setting"
          checked={false}
          loading
          error="Policy lock prevented changing this setting."
          onChange={() => {
            calls += 1;
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const loadingSwitch = loadingRender.getByRole('switch', { name: 'Apply setting' });
    const status = loadingRender.getByRole('status');
    const alert = loadingRender.getByRole('alert');

    expect(loadingSwitch.getAttribute('aria-busy')).toBe('true');
    expect(loadingSwitch.getAttribute('aria-invalid')).toBe('true');
    expect(alert.textContent).toContain('Policy lock prevented changing this setting.');
    expect(describedByIds(loadingSwitch)).toContain(alert.id);

    for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const) {
      i18n.setLocale(locale);
      expect(status.textContent).toContain(CATALOGS[locale]['primitive.loading']);
    }

    fireEvent.click(loadingSwitch);
    fireEvent.keyDown(loadingSwitch, { key: ' ' });
    fireEvent.keyDown(loadingSwitch, { key: 'Enter' });
    expect(calls).toBe(0);
    loadingRender.unmount();

    const customStatusRender = render(() => (
      <Switch
        label="Sync setting"
        checked={false}
        loading
        loadingText="Applying setting"
        onChange={() => {}}
      />
    ));
    expect(customStatusRender.getByRole('status').textContent).toContain('Applying setting');
  });
});

describe('ActionRow primitive', () => {
  test('renders button with data-* passthrough, aria attributes, click handler, and disabled guard', () => {
    let clicks = 0;
    const { getByRole, container, unmount } = render(() => (
      <ActionRow
        variant="compact"
        ariaLabel="Toggle item"
        ariaPressed={true}
        data-row-id="r-1"
        onClick={() => {
          clicks += 1;
        }}
      >
        <span>Row Label</span>
      </ActionRow>
    ));

    const row = getByRole('button', { name: 'Toggle item' }) as HTMLButtonElement;
    expect(row.getAttribute('type')).toBe('button');
    expect(row.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-row-id="r-1"]')).toBe(row);
    fireEvent.click(row);
    expect(clicks).toBe(1);
    unmount();

    let disabledClicks = 0;
    const disabledView = render(() => (
      <ActionRow
        disabled
        onClick={() => {
          disabledClicks += 1;
        }}
      >
        Disabled Row
      </ActionRow>
    ));
    const disabledRow = disabledView.getByRole('button', {
      name: 'Disabled Row',
    }) as HTMLButtonElement;
    expect(disabledRow.disabled).toBe(true);
    fireEvent.click(disabledRow);
    expect(disabledClicks).toBe(0);
    disabledView.unmount();
  });
});
