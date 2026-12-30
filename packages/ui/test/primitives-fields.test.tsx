import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { Input } from '../src/primitives/controls/Input';
import {
  SELECT_SEARCH_MIN_OPTIONS,
  Select,
  type SelectOption,
} from '../src/primitives/controls/Select';
import { Badge, type BadgeTone } from '../src/primitives/display/Badge';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { CATALOGS } from './helpers/catalogs';

const ALL_LOCALES: readonly SupportedLocale[] = ['en', 'zh-Hans', 'zh-Hant', 'ja'];
const HIDDEN_CLASSES = new Set(['sr-only', 'hidden', 'invisible', 'opacity-0']);

function isHiddenFromSight(node: Element, root: Element): boolean {
  for (let cur: Element | null = node; cur !== null; cur = cur.parentElement) {
    if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') return true;
    const tokens = (cur.getAttribute('class') ?? '').split(/\s+/);
    if (tokens.some((t) => HIDDEN_CLASSES.has(t))) return true;
    if (cur === root) break;
  }
  return false;
}

function hasVisibleText(root: Element, expectedText: string): boolean {
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.nodeType === Node.TEXT_NODE) {
      const parentEl = node.parentElement;
      if (
        (node.textContent ?? '').includes(expectedText) &&
        parentEl &&
        !isHiddenFromSight(parentEl, root)
      ) {
        return true;
      }
    } else {
      for (const child of Array.from(node.childNodes)) stack.push(child);
    }
  }
  return false;
}

function expectWarningR6(badge: Element, locale: SupportedLocale): void {
  const expectedWord = CATALOGS[locale]['badge.warningLabel'];
  expect(badge.getAttribute('data-tone')).toBe('warning');
  const icon = badge.querySelector('svg');
  expect(icon, 'R6 requires an inline warning SVG icon').toBeTruthy();
  expect(icon?.getAttribute('aria-hidden')).toBe('true');
  expect(
    hasVisibleText(badge, expectedWord),
    `R6 requires visible localized warning label "${expectedWord}" for locale "${locale}"`,
  ).toBe(true);
}

describe('Input primitive', () => {
  test('links label and input with explicit or generated id', () => {
    const explicit = render(() => (
      <Input
        id="workspace-name"
        label="Workspace name"
        value="workspace-alpha"
        placeholder="Enter workspace"
        type="search"
        onInput={() => undefined}
      />
    ));
    const explicitInput = explicit.container.querySelector('input');
    expect(explicit.container.querySelector('label')?.getAttribute('for')).toBe('workspace-name');
    expect(explicitInput?.id).toBe('workspace-name');
    expect(explicitInput?.getAttribute('type')).toBe('search');
    expect(explicitInput?.getAttribute('placeholder')).toBe('Enter workspace');
    expect(explicitInput?.value).toBe('workspace-alpha');
    explicit.unmount();

    const generated = render(() => (
      <Input label="Profile URL" value="" type="url" onInput={() => undefined} />
    ));
    const genInput = generated.container.querySelector('input');
    expect(genInput?.id).toBeTruthy();
    expect(generated.container.querySelector('label')?.getAttribute('for')).toBe(genInput?.id);
    expect(genInput?.getAttribute('type')).toBe('url');
  });

  test('fires onInput on typing and handles clearable button visibility and focus restoration', () => {
    const received: string[] = [];
    const [val, setVal] = createSignal('workspace-alpha');
    const [disabled, setDisabled] = createSignal(false);
    const [loading, setLoading] = createSignal(false);

    const { container, queryByRole } = render(() => (
      <Input
        label="Workspace name"
        value={val()}
        clearable
        disabled={disabled()}
        loading={loading()}
        locale="ja"
        onInput={(next) => {
          received.push(next);
          setVal(next);
        }}
      />
    ));

    const input = container.querySelector('input');
    if (!input) throw new Error('Expected input element');

    input.value = 'workspace-beta';
    fireEvent.input(input);
    expect(received).toEqual(['workspace-beta']);

    const clearBtn = queryByRole('button', { name: CATALOGS.ja['primitive.clear'] });
    if (!clearBtn) throw new Error('Expected clear button');
    clearBtn.focus();
    fireEvent.click(clearBtn);

    expect(received).toEqual(['workspace-beta', '']);
    expect(val()).toBe('');
    expect(document.activeElement).toBe(input);
    expect(queryByRole('button', { name: CATALOGS.ja['primitive.clear'] })).toBeNull();

    setVal('restored');
    expect(queryByRole('button', { name: CATALOGS.ja['primitive.clear'] })).toBeTruthy();

    setDisabled(true);
    expect(queryByRole('button', { name: CATALOGS.ja['primitive.clear'] })).toBeNull();

    setDisabled(false);
    setLoading(true);
    expect(queryByRole('button', { name: CATALOGS.ja['primitive.clear'] })).toBeNull();
  });

  test('supports disabled, required, loading, helperText, and error ARIA linkage', () => {
    const { container, getByRole, getByText, unmount } = render(() => (
      <Input
        label="Email"
        type="email"
        value="ops@example.com"
        disabled
        required
        loading
        locale="zh-Hans"
        onInput={() => undefined}
      />
    ));
    const disabledInput = container.querySelector('input');
    expect(disabledInput?.disabled).toBe(true);
    expect(disabledInput?.getAttribute('aria-required')).toBe('true');
    expect(disabledInput?.getAttribute('aria-busy')).toBe('true');
    expect(getByText(CATALOGS['zh-Hans']['primitive.required'])).toBeTruthy();
    expect(getByRole('status').textContent).toContain(CATALOGS['zh-Hans']['primitive.loading']);
    unmount();

    const [err, setErr] = createSignal<string | undefined>(undefined);
    const errView = render(() => (
      <Input
        id="ws-field"
        label="Workspace name"
        value="bad/name*"
        loading
        loadingText="Checking workspace name..."
        helperText="Shown in the workspace switcher"
        error={err()}
        onInput={() => undefined}
      />
    ));

    const input = errView.container.querySelector('input');
    if (!input) throw new Error('Expected input element');
    const helper = errView.getByText('Shown in the workspace switcher');
    expect(errView.getByRole('status').textContent).toContain('Checking workspace name...');
    expect(input.getAttribute('aria-invalid')).not.toBe('true');
    expect((input.getAttribute('aria-describedby') ?? '').split(/\s+/)).toContain(helper.id);
    expect(errView.queryByRole('alert')).toBeNull();

    setErr('Use letters, numbers, and hyphens only.');
    const alert = errView.getByRole('alert');
    expect(alert.textContent).toContain('Use letters, numbers, and hyphens only.');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const describedIds = (input.getAttribute('aria-describedby') ?? '').split(/\s+/);
    expect(describedIds).toContain(helper.id);
    expect(describedIds).toContain(alert.id);
  });
});

describe('Select primitive', () => {
  type ApprovalMode = 'ask' | 'readonly' | 'workspace' | 'auto';

  const SAMPLE_OPTIONS: readonly SelectOption<ApprovalMode>[] = [
    { value: 'ask', label: 'Ask before edits' },
    { value: 'readonly', label: 'Read-only inspection', disabled: true },
    {
      value: 'workspace',
      label: 'Workspace write',
      badge: <span data-testid="opt-badge">Safe</span>,
    },
    { value: 'auto', label: 'Auto-approve workspace' },
  ];

  test('opens listbox, ignores disabled options, selects enabled option, and restores focus', () => {
    const changes: ApprovalMode[] = [];
    const [selected, setSelected] = createSignal<ApprovalMode>('ask');

    const { container, getByRole, queryByRole } = render(() => (
      <Select
        id="approval-select"
        label="Approval mode"
        value={selected()}
        options={SAMPLE_OPTIONS}
        locale="en"
        onChange={(next) => {
          changes.push(next);
          setSelected(next);
        }}
      />
    ));

    const trigger = getByRole('combobox');
    expect(container.querySelector('label')?.getAttribute('for')).toBe('approval-select');
    expect(trigger.id).toBe('approval-select');
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-activedescendant')).toBeNull();
    expect(trigger.textContent).toContain('Ask before edits');
    expect(queryByRole('listbox')).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const listbox = getByRole('listbox');
    expect(trigger.getAttribute('aria-controls')).toBe(listbox.id);

    const options = Array.from(listbox.querySelectorAll('[role="option"]'));
    expect(options).toHaveLength(4);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(options[0]?.textContent).toContain(CATALOGS.en['primitive.selected']);
    expect(options[1]?.getAttribute('aria-disabled')).toBe('true');
    expect(options[2]?.querySelector('[data-testid="opt-badge"]')?.textContent).toBe('Safe');

    const activeId = trigger.getAttribute('aria-activedescendant');
    expect(activeId ? document.getElementById(activeId) : null).toBeTruthy();

    if (options[1]) fireEvent.click(options[1]);
    expect(changes).toEqual([]);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    if (options[2]) fireEvent.click(options[2]);
    expect(changes).toEqual(['workspace']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test('search filters options by label and group, commits the first match on Enter, and resets on close', () => {
    const fonts: readonly SelectOption<string>[] = [
      { value: 'inter', label: 'Inter', group: 'Installed' },
      { value: 'segoe', label: 'Segoe UI Variable', group: 'Installed' },
      { value: 'aptos', label: 'Aptos', group: 'On this device' },
      { value: 'georgia', label: 'Georgia', group: 'On this device' },
    ];
    const changes: string[] = [];
    const [value, setValue] = createSignal('inter');

    const { getByRole, getByLabelText, queryByRole } = render(() => (
      <Select
        label="Interface font"
        value={value()}
        options={fonts}
        search={{ placeholder: 'Search fonts', emptyLabel: 'No matching fonts' }}
        locale="en"
        onChange={(next) => {
          changes.push(next);
          setValue(next);
        }}
      />
    ));

    const trigger = getByRole('combobox');
    fireEvent.click(trigger);
    const listbox = getByRole('listbox');
    expect(trigger.getAttribute('aria-controls')).toBe(listbox.id);
    const field = getByLabelText('Search fonts') as HTMLInputElement;
    // The field is not inside the listbox: only options are.
    expect(listbox.contains(field)).toBe(false);
    expect(field.getAttribute('aria-controls')).toBe(listbox.id);
    expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(4);

    fireEvent.input(field, { target: { value: 'IA' } });
    flush();
    // "Variable" and "Georgia" match by label, case-insensitively.
    expect(
      Array.from(listbox.querySelectorAll('[role="option"]')).map((o) => o.textContent),
    ).toEqual([expect.stringContaining('Segoe UI Variable'), expect.stringContaining('Georgia')]);

    fireEvent.input(field, { target: { value: 'device' } });
    flush();
    // Matching the group keeps its options.
    expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(2);

    fireEvent.input(field, { target: { value: 'zzz' } });
    flush();
    expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(listbox.textContent).toContain('No matching fonts');

    fireEvent.input(field, { target: { value: 'apt' } });
    flush();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(changes).toEqual(['aptos']);
    expect(queryByRole('listbox')).toBeNull();

    // Reopening starts from the full list again.
    fireEvent.click(trigger);
    expect(getByRole('listbox').querySelectorAll('[role="option"]')).toHaveLength(4);
    expect((getByLabelText('Search fonts') as HTMLInputElement).value).toBe('');
  });

  test('long lists get the search field by default; search={false} opts out', () => {
    const many: SelectOption<string>[] = Array.from(
      { length: SELECT_SEARCH_MIN_OPTIONS },
      (_, i) => ({
        value: `v${i}`,
        label: `Option ${i}`,
      }),
    );
    const auto = render(() => (
      <Select label="Many" value="v0" options={many} locale="en" onChange={() => {}} />
    ));
    fireEvent.click(auto.getByRole('combobox'));
    expect(auto.getByLabelText(CATALOGS.en['primitive.search'])).toBeTruthy();
    auto.unmount();

    const off = render(() => (
      <Select label="Many" value="v0" options={many} search={false} onChange={() => {}} />
    ));
    fireEvent.click(off.getByRole('combobox'));
    expect(off.getByRole('listbox').querySelector('input')).toBeNull();
    off.unmount();

    const few = render(() => (
      <Select
        label="Few"
        value="v0"
        options={many.slice(0, SELECT_SEARCH_MIN_OPTIONS - 1)}
        onChange={() => {}}
      />
    ));
    fireEvent.click(few.getByRole('combobox'));
    expect(few.getByRole('listbox').querySelector('input')).toBeNull();
    few.unmount();
  });

  test('without search keeps the listbox as the surface itself', () => {
    const { getByRole } = render(() => (
      <Select label="Plain" value="a" options={[{ value: 'a', label: 'A' }]} onChange={() => {}} />
    ));
    fireEvent.click(getByRole('combobox'));
    const listbox = getByRole('listbox');
    expect(listbox.querySelector('input')).toBeNull();
    expect(listbox.getAttribute('data-searchable')).toBeNull();
  });

  test('navigates non-disabled options with keyboard, outside pointerdown, and window blur', () => {
    const edgeDisabledOptions: readonly SelectOption<string>[] = [
      { value: 'first-off', label: 'Unavailable first', disabled: true },
      { value: 'a', label: 'Option A' },
      { value: 'mid-off', label: 'Unavailable middle', disabled: true },
      { value: 'b', label: 'Option B' },
      { value: 'c', label: 'Option C' },
      { value: 'last-off', label: 'Unavailable last', disabled: true },
    ];
    const changes: string[] = [];
    const [value, setValue] = createSignal('a');

    const { getByRole, queryByRole } = render(() => (
      <div>
        <button type="button">Outside target</button>
        <Select
          label="Choice"
          value={value()}
          options={edgeDisabledOptions}
          onChange={(next) => {
            changes.push(next);
            setValue(next);
          }}
        />
      </div>
    ));

    const trigger = getByRole('combobox');
    const outsideBtn = getByRole('button', { name: 'Outside target' });
    trigger.focus();

    const activeText = (): string => {
      const id = trigger.getAttribute('aria-activedescendant');
      return (id ? document.getElementById(id)?.textContent : '') ?? '';
    };

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(trigger, { key: 'Home' });
    expect(activeText()).toContain('Option A');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(activeText()).toContain('Option B');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(activeText()).toContain('Option C');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(activeText()).toContain('Option A');
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(activeText()).toContain('Option C');
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(activeText()).toContain('Option B');

    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(changes).toEqual(['b']);
    expect(queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    fireEvent.keyDown(trigger, { key: 'End' });
    expect(activeText()).toContain('Option C');
    fireEvent.keyDown(trigger, { key: ' ' });
    expect(changes).toEqual(['b', 'c']);
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(changes).toEqual(['b', 'c']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-activedescendant')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.pointerDown(outsideBtn);
    expect(queryByRole('listbox')).toBeNull();

    // Window blur (e.g. clicking into a live WebView2 child HWND) closes without stealing focus.
    outsideBtn.focus();
    fireEvent.click(trigger);
    outsideBtn.focus();
    window.dispatchEvent(new window.Event('blur'));
    flush();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(outsideBtn);
  });

  test('renders localized empty list, disabled, loading, and error states', () => {
    const emptyChanges: string[] = [];
    const empty = render(() => (
      <Select
        label="Themes"
        value=""
        options={[]}
        locale="zh-Hant"
        onChange={(next) => emptyChanges.push(next)}
      />
    ));
    const emptyTrigger = empty.getByRole('combobox');
    fireEvent.click(emptyTrigger);
    expect(empty.getByRole('listbox').querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(empty.getByRole('listbox').textContent).toContain(
      CATALOGS['zh-Hant']['primitive.emptyList'],
    );
    fireEvent.keyDown(emptyTrigger, { key: 'Enter' });
    expect(emptyChanges).toEqual([]);
    empty.unmount();

    const disabledRender = render(() => (
      <Select
        label="Approval mode"
        value="ask"
        options={SAMPLE_OPTIONS}
        disabled
        onChange={() => undefined}
      />
    ));
    const disabledTrigger = disabledRender.getByRole('combobox') as HTMLButtonElement;
    expect(disabledTrigger.disabled).toBe(true);
    fireEvent.click(disabledTrigger);
    fireEvent.keyDown(disabledTrigger, { key: 'ArrowDown' });
    expect(disabledRender.queryByRole('listbox')).toBeNull();
    disabledRender.unmount();

    const loadingErrorRender = render(() => (
      <Select
        label="Approval mode"
        value="ask"
        options={SAMPLE_OPTIONS}
        loading
        loadingText="Loading approval profiles..."
        error="Selected profile is unavailable for this workspace."
        onChange={() => undefined}
      />
    ));
    const trigger = loadingErrorRender.getByRole('combobox');
    expect(trigger.getAttribute('aria-busy')).toBe('true');
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
    expect(loadingErrorRender.getByRole('status').textContent).toContain(
      'Loading approval profiles...',
    );
    const alert = loadingErrorRender.getByRole('alert');
    expect(alert.textContent).toContain('Selected profile is unavailable for this workspace.');
    expect((trigger.getAttribute('aria-describedby') ?? '').split(/\s+/)).toContain(alert.id);
  });
});

describe('Badge primitive', () => {
  test('defaults to neutral tone and renders data-tone, aria-hidden icon, and label for all six tones', () => {
    const defaultRender = render(() => <Badge>Default chip</Badge>);
    expect(defaultRender.container.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe(
      'neutral',
    );
    defaultRender.unmount();

    const tones: readonly BadgeTone[] = [
      'neutral',
      'info',
      'success',
      'warning',
      'error',
      'elevated',
    ];
    for (const tone of tones) {
      const { container, unmount } = render(() => <Badge tone={tone}>{tone}</Badge>);
      const badge = container.querySelector(`[data-tone="${tone}"]`);
      expect(badge).toBeTruthy();
      expect(badge?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      expect(badge?.textContent).toContain(tone);
      unmount();
    }
  });

  test('enforces R6 warning invariant across all 4 locales and updates reactively under PrimitiveI18nProvider', () => {
    for (const locale of ALL_LOCALES) {
      const word = CATALOGS[locale]['badge.warningLabel'];
      for (const children of [undefined, '', 'Outside workspace', `${word}: outside workspace`]) {
        const view = render(() => (
          <Badge tone="warning" locale={locale}>
            {children}
          </Badge>
        ));
        const badge = view.container.querySelector('[data-tone="warning"]');
        if (!badge) throw new Error(`Expected warning badge for locale ${locale}`);
        expectWarningR6(badge, locale);
        if (children === `${word}: outside workspace`) {
          expect((badge.textContent ?? '').split(word).length - 1).toBe(1);
        }
        view.unmount();
      }
    }

    const i18n = createI18n('en');
    const reactive = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Badge tone="warning">Policy notice</Badge>
      </PrimitiveI18nProvider>
    ));
    const badge = reactive.container.querySelector('[data-tone="warning"]');
    if (!badge) throw new Error('Expected warning badge');
    for (const locale of ALL_LOCALES) {
      i18n.setLocale(locale);
      expectWarningR6(badge, locale);
      expect(badge.textContent).toContain('Policy notice');
    }
  });

  test('supports interactive, disabled, loading, and error states', () => {
    const interactive = render(() => (
      <Badge tone="info" interactive>
        Interactive chip
      </Badge>
    ));
    expect(
      interactive.container.querySelector('[data-tone="info"]')?.getAttribute('tabindex'),
    ).toBe('0');
    interactive.unmount();

    const disabled = render(() => (
      <Badge tone="warning" interactive disabled locale="en">
        Outside workspace
      </Badge>
    ));
    const disabledBadge = disabled.container.querySelector('[data-tone="warning"]');
    if (!disabledBadge) throw new Error('Expected disabled badge');
    expect(disabledBadge.getAttribute('aria-disabled')).toBe('true');
    expect(disabledBadge.getAttribute('tabindex')).not.toBe('0');
    expect(hasVisibleText(disabledBadge, CATALOGS.en['badge.warningLabel'])).toBe(true);
    disabled.unmount();

    const statusError = render(() => (
      <Badge
        tone="error"
        loading
        loadingText="Refreshing policy status..."
        error="Policy gate reported a blocking error."
      >
        Blocked
      </Badge>
    ));
    expect(statusError.getByRole('status').textContent).toContain('Refreshing policy status...');
    expect(statusError.getByRole('alert').textContent).toContain(
      'Policy gate reported a blocking error.',
    );
  });
});
