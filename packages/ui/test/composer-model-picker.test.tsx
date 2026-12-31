import { expect, jest, mock, test } from 'bun:test';
import { fireEvent, render, within } from '@solidjs/testing-library';
import type { HarnessSummary, ProviderRecord } from '@usagii/shared';
import { Window as HappyWindow } from 'happy-dom';
import { flush } from 'solid-js';
import { Composer } from '../src/components/chat/Composer';
import { ModelEffortCapsule } from '../src/components/chat/composer/ModelEffortCapsule';
import {
  getHarnessOverflow,
  ModelPicker,
  type ModelPickerProps,
} from '../src/components/chat/composer/ModelPicker';
import { fallbackRowHeight } from '../src/components/chat/composer/ModelPickerGroup';
import { createChatSession } from '../src/lib/chat-session';
import { createLocalStorageComposerPort } from '../src/lib/composer-preferences';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { DetachedWindowHost } from '../src/primitives';
import { readStyles } from './helpers/read-styles';

function picker(overrides: Partial<ModelPickerProps> = {}) {
  const [harness, setHarness] = createSignal('codex');
  const [open, setOpen] = createSignal(true);
  const onSelectModel = mock(() => {});
  const onToggleFavorite = mock(() => {});
  const ui = render(() => (
    <ModelPicker
      harnesses={[
        { id: 'codex', name: 'Codex', icon: <span /> },
        { id: 'claude', name: 'Claude', icon: <span />, inUse: true },
      ]}
      activeHarnessId={harness()}
      onSelectTab={setHarness}
      models={[
        { modelId: 'one', displayName: 'First', provider: 'Alpha', favorite: true },
        { modelId: 'two', displayName: 'Second', provider: 'Beta', tag: 'Speed' },
      ]}
      selectedModelId="one"
      onSelectModel={onSelectModel}
      onToggleFavorite={onToggleFavorite}
      onAddProvider={() => {}}
      open={open()}
      onClose={() => setOpen(false)}
      {...overrides}
    />
  ));
  return { ui, onSelectModel, onToggleFavorite };
}

test('renders in the popover portal layer, outside a clipping (overflow: hidden) chat column', () => {
  let trigger!: HTMLButtonElement;
  const ui = render(() => (
    <main data-testid="chat-column" style={{ overflow: 'hidden' }}>
      <button type="button" ref={trigger}>
        Fake v1
      </button>
      <ModelPicker
        harnesses={[{ id: 'codex', name: 'Codex', icon: <span /> }]}
        activeHarnessId="codex"
        onSelectTab={() => {}}
        models={[{ modelId: 'one', displayName: 'First', provider: 'Alpha' }]}
        onSelectModel={() => {}}
        onToggleFavorite={() => {}}
        onAddProvider={() => {}}
        open
        onClose={() => {}}
        anchor={() => trigger}
        align="end"
      />
    </main>
  ));
  const surface = ui.container.querySelector<HTMLElement>('.ura-cmp-picker');
  expect(surface).not.toBeNull();
  expect(surface?.closest('[data-popover-portal-layer="true"]')).not.toBeNull();
  expect(ui.getByTestId('chat-column').contains(surface)).toBe(false);
  expect(surface?.classList.contains('ura-popover-portal-surface')).toBe(true);
  expect(surface?.hasAttribute('data-anchor')).toBe(false);
});

test('a single harness still shows its tab, with no empty placeholder slots', () => {
  const ui = render(() => (
    <ModelPicker
      harnesses={[{ id: 'fake', name: 'Fake', icon: <span /> }]}
      activeHarnessId="fake"
      onSelectTab={() => {}}
      models={[{ modelId: 'one', displayName: 'Fake v1', provider: 'Local' }]}
      onSelectModel={() => {}}
      onToggleFavorite={() => {}}
      onAddProvider={() => {}}
      open
      onClose={() => {}}
      anchor={() => undefined}
    />
  ));
  expect(ui.getByRole('tablist')).toBeTruthy();
  expect(ui.container.querySelectorAll('.ura-cmp-slot')).toHaveLength(1);
  const tab = ui.getByRole('tab', { name: 'Fake' });
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(ui.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tab.id);
  expect(ui.getByRole('option', { name: 'Fake v1' })).toBeTruthy();
});

test('groups favorites first and retains collapsible provider groups', () => {
  const { ui } = picker();
  const favorites = ui.getByRole('button', { name: /Favorites/ });
  const alpha = ui.getByRole('button', { name: /Alpha/ });
  expect(favorites.compareDocumentPosition(alpha) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(ui.getAllByRole('option', { name: 'First' })).toHaveLength(2);
  fireEvent.click(alpha);
  expect(alpha.getAttribute('aria-expanded')).toBe('false');
  expect(ui.getAllByRole('option', { name: 'First' })).toHaveLength(1);
});

test('only the first rows of a long list run the enter animation', () => {
  const models = Array.from({ length: 256 }, (_, i) => ({
    modelId: `m${i}`,
    displayName: `Model ${i}`,
    provider: 'OpenRouter',
  }));
  const { ui } = picker({ models });
  // A long group mounts only the rows around the visible part.
  const rows = ui.container.querySelectorAll('.ura-cmp-model-row');
  expect(rows.length).toBeGreaterThan(12);
  expect(rows.length).toBeLessThan(256);
  const animated = ui.container.querySelectorAll('.ura-cmp-model-row.ura-cmp-row-in');
  expect(animated.length).toBeGreaterThan(0);
  expect(animated.length).toBeLessThanOrEqual(12);
  for (const row of animated) {
    expect(row.querySelector('[role="option"]')).not.toBeNull();
    expect(row.querySelector('.ura-cmp-star')).not.toBeNull();
  }
});

test('hides the favorites group when empty and filters on provider, tag and name', () => {
  const { ui } = picker({
    models: [
      { modelId: 'one', displayName: 'First', provider: 'Alpha' },
      { modelId: 'two', displayName: 'Second', provider: 'Beta', tag: 'Speed' },
    ],
  });
  expect(ui.queryByRole('button', { name: /Favorites/ })).toBeNull();
  const filter = ui.getByRole('searchbox');
  for (const query of ['beta', 'speed', 'second']) {
    fireEvent.input(filter, { target: { value: query } });
    expect(ui.getAllByRole('option')).toHaveLength(1);
    expect(ui.queryByRole('option', { name: 'First' })).toBeNull();
  }
  fireEvent.input(filter, { target: { value: 'missing' } });
  expect(ui.getByText('No models match')).toBeTruthy();
});

test('stars do not select and strip keyboard navigation keeps the picker open', () => {
  const { ui, onSelectModel, onToggleFavorite } = picker();
  fireEvent.click(ui.getByRole('button', { name: 'Add Second to favorites' }));
  expect(onToggleFavorite).toHaveBeenCalledWith('codex', 'two');
  expect(onSelectModel).not.toHaveBeenCalled();
  // One tab per harness, with no empty placeholder slots.
  expect(ui.container.querySelectorAll('.ura-cmp-slot')).toHaveLength(2);
  fireEvent.keyDown(ui.getByRole('tab', { name: 'Codex' }), { key: 'ArrowRight' });
  expect(ui.getByRole('tab', { name: 'Claude' }).getAttribute('aria-selected')).toBe('true');
  expect(ui.getByRole('dialog')).toBeTruthy();
  fireEvent.keyDown(ui.getByRole('searchbox'), { key: 'ArrowDown' });
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Enter' });
  expect(onSelectModel).toHaveBeenCalledWith('claude', 'one');
});

test('the strip only shows chevrons in directions with hidden content', () => {
  expect(getHarnessOverflow(0, 300, 350)).toEqual({ start: false, end: true });
  expect(getHarnessOverflow(25, 300, 350)).toEqual({ start: true, end: true });
  expect(getHarnessOverflow(50, 300, 350)).toEqual({ start: true, end: false });
  expect(getHarnessOverflow(0, 300, 300)).toEqual({ start: false, end: false });
});

test('an unavailable in-use harness cannot be selected by mouse or keyboard', () => {
  const onSelectTab = mock(() => {});
  const { ui } = picker({
    onSelectTab,
    harnesses: [
      { id: 'codex', name: 'Codex', icon: <span /> },
      { id: 'claude', name: 'Claude', icon: <span />, inUse: true, unavailable: 'Unavailable' },
      { id: 'local', name: 'Local', icon: <span /> },
    ],
  });
  const unavailable = ui.getByRole('tab', { name: 'Claude' });
  expect(unavailable.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(unavailable);
  expect(onSelectTab).not.toHaveBeenCalled();
  fireEvent.keyDown(ui.getByRole('tab', { name: 'Codex' }), { key: 'ArrowRight' });
  expect(onSelectTab).toHaveBeenCalledWith('local');
});

test('the capsule reflects externally controlled effort and never opens it when disabled', () => {
  const [effortOpen, setEffortOpen] = createSignal(false);
  const [disabled, setDisabled] = createSignal(false);
  const [effort, setEffort] = createSignal(1);
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const ui = render(() => (
    <ModelEffortCapsule
      harnesses={[{ id: 'codex', name: 'Codex', icon: <span />, inUse: true }]}
      activeHarnessId="codex"
      onSelectTab={() => {}}
      models={[]}
      modelName="Example"
      onSelectModel={() => {}}
      onToggleFavorite={() => {}}
      onAddProvider={() => {}}
      effort={effort()}
      onEffortChange={setEffort}
      effortDisabled={disabled()}
      effortOpen={effortOpen()}
      setEffortOpen={setEffortOpen}
      pickerOpen={pickerOpen()}
      setPickerOpen={setPickerOpen}
    />
  ));
  const model = ui.getByRole('button', { name: 'Model: Example' });
  expect(model.getAttribute('title')).toBe('Example');
  expect(model.querySelector('.ura-cmp-capsule-model')?.textContent).toBe('Example');
  fireEvent.click(model);
  expect(ui.getByRole('dialog', { name: 'Model' })).toBeTruthy();
  const effortButton = ui.getByRole('button', { name: 'Effort: Low' });
  expect(effortButton.getAttribute('data-tooltip')).toBe('Effort: Low');
  expect(effortButton.querySelector('.ura-cmp-effort-icon[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(effortButton);
  expect(ui.queryByRole('dialog', { name: 'Model' })).toBeNull();
  fireEvent.keyDown(ui.getByRole('slider'), { key: 'End' });
  expect(ui.getByRole('button', { name: 'Effort: Max' })).toBeTruthy();
  setDisabled(true);
  expect(ui.queryByRole('dialog', { name: 'Effort' })).toBeNull();
  expect(ui.getByRole('button', { name: 'Effort: Max' }).hasAttribute('disabled')).toBe(true);
});

test('shows a no-harness empty state linking to Harnesses when no harness is available', () => {
  let openedHarnesses = 0;
  let closed = 0;
  const ui = render(() => (
    <ModelPicker
      open
      onClose={() => {
        closed += 1;
      }}
      harnesses={[]}
      activeHarnessId=""
      onSelectTab={() => {}}
      models={[]}
      onSelectModel={() => {}}
      onToggleFavorite={() => {}}
      onAddProvider={() => {}}
      onOpenHarnesses={() => {
        openedHarnesses += 1;
      }}
    />
  ));
  expect(ui.getByText('No harnesses turned on')).toBeTruthy();
  // Nothing to filter yet, so the field steps aside for the way to Settings.
  expect(ui.queryByRole('searchbox')).toBeNull();
  fireEvent.click(ui.getByRole('button', { name: 'Open Settings' }));
  expect(closed).toBe(1);
  expect(openedHarnesses).toBe(1);
});

function acpHarness(harnessId: string, displayName: string, models: HarnessSummary['models']) {
  return {
    harnessId,
    displayName,
    availability: 'available' as const,
    blocker: null,
    verifiedVersion: null,
    enforceableReadOnly: true,
    isCustom: false,
    supportsModel: true,
    supportsEffort: false,
    customEndpointStyles: [],
    models,
  } satisfies HarnessSummary;
}

test('picking a built-in model on a harness whose saved endpoint is bound elsewhere keeps that harness', async () => {
  const values = new Map<string, string>();
  const composerStorage = createLocalStorageComposerPort({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  });
  const ipc = {
    ...createEngineIpc(async () => {
      throw new Error('Unexpected engine request');
    }),
    async listHarnesses() {
      return [
        acpHarness('codex', 'Harness A', []),
        acpHarness('opencode', 'Harness B', [
          { modelId: 'model-n', displayName: 'Model N', provider: 'Builtin', default: true },
        ]),
      ];
    },
  };
  // Custom endpoint P is bound (`useWith`) to harness A.
  const endpoint: ProviderRecord = {
    providerId: 'custom:lab',
    displayName: 'Lab endpoint',
    kind: 'custom',
    compatibility: 'openai-compatible',
    baseUrl: 'http://localhost:9999',
    modelsEndpoint: '/v1/models',
    accessMode: 'local',
    accountAlias: 'Lab endpoint',
    enabled: true,
    available: true,
    unavailableReason: null,
    updatedAt: 1,
    apiStyle: 'openai',
    useWith: 'codex',
    models: [{ modelId: 'model-m', displayName: 'Model M' }],
    hasKey: false,
  };
  const chat = createChatSession(ipc, { composerStorage });
  await chat.refreshHarnesses();
  chat.setRoute('acp');
  // Harness B still holds model M on endpoint P (saved before P was rebound to harness A).
  chat.setModelSelection(
    { modelId: 'model-m', providerId: 'custom:lab' },
    { route: 'acp', harnessId: 'opencode' },
  );
  chat.setSelectedHarnessId('codex');
  chat.setModelSelection({ modelId: null, providerId: null }, { route: 'acp', harnessId: 'codex' });

  const view = render(() => <Composer session={chat} models={{ providers: () => [endpoint] }} />);
  try {
    expect(chat.selectedHarnessId()).toBe('codex');
    fireEvent.click(view.getByRole('button', { name: /^Model:/ }));
    const dialog = within(view.getByRole('dialog', { name: 'Model' }));
    fireEvent.click(dialog.getByRole('tab', { name: 'Harness B' }));
    fireEvent.click(dialog.getAllByRole('option', { name: 'Model N' })[0] as HTMLElement);

    expect(chat.route()).toBe('acp');
    expect(chat.selectedHarnessId()).toBe('opencode');
    expect(chat.modelId()).toBe('model-n');
    expect(chat.providerId()).toBeNull();
  } finally {
    view.unmount();
    chat.dispose();
  }
});

test('the harness indicator follows the selected tab and springs on the snappy curve', () => {
  const { ui } = picker();
  const indicator = ui.container.ownerDocument.querySelector<HTMLElement>(
    '.ura-cmp-strip-indicator',
  );
  expect(indicator?.getAttribute('aria-hidden')).toBe('true');
  expect(indicator?.style.getPropertyValue('--ura-cmp-tab-index')).toBe('0');
  fireEvent.keyDown(ui.getByRole('tab', { name: 'Codex' }), { key: 'ArrowRight' });
  expect(indicator?.style.getPropertyValue('--ura-cmp-tab-index')).toBe('1');
  const css = readStyles();
  const rule = css.slice(css.indexOf('.ura-cmp-strip-indicator {'));
  expect(rule.slice(0, rule.indexOf('}'))).toContain('var(--ura-spring-snappy)');
});

test('harness tabs, indicator and arrows are concentric with the bordered strip track', () => {
  const css = readStyles();
  const body = (selector: string) => {
    const rule = css.slice(css.indexOf(`${selector} {`));
    return rule.slice(0, rule.indexOf('}'));
  };
  // The track publishes outer radius, inset and border, so its children get 10 - 2 - 1 = 7px.
  const track = body('.ura-cmp-strip-wrap');
  expect(track).toContain('--ura-r-outer: var(--ura-cmp-header-radius)');
  expect(track).toContain('--ura-r-pad: var(--ura-cmp-strip-pad)');
  expect(track).toContain('--ura-r-border: var(--ura-cmp-hairline)');
  for (const child of ['.ura-cmp-slot', '.ura-cmp-strip-indicator', '.ura-cmp-chevron']) {
    expect(body(child)).toContain('@apply rounded-concentric');
  }
});

test('provider names stay pinned to the top of the list while it scrolls', () => {
  const css = readStyles();
  const head = css.slice(css.indexOf('.ura-cmp-group-head {'));
  expect(head.slice(0, head.indexOf('}'))).toContain('background-color: transparent');
  // The pinned copy floats over a fade in the list, with no painted backing of its own.
  const pin = css.slice(css.indexOf('.ura-cmp-pin {'));
  const pinBody = pin.slice(0, pin.indexOf('}'));
  expect(pinBody).toContain('position: absolute');
  expect(pinBody).not.toContain('background');
  expect(css).toContain('.ura-cmp-list[data-pinned="true"]');
  expect(css).toContain('mask-image');
  // Rows stay invisible behind the whole pinned name, so none peeks out above it.
  const pinned = css.slice(css.indexOf('.ura-cmp-list[data-pinned="true"] {'));
  expect(pinned.slice(0, pinned.indexOf('}'))).toContain(
    'transparent calc(var(--ura-space-1) + var(--ura-cmp-pin-h, 24px))',
  );
  // A transparent top border keeps the first pixel row of scrolled content out of the mask's
  // rounding seam at fractional display scaling.
  const list = css.slice(css.indexOf('\n.ura-cmp-list {'));
  const listBody = list.slice(0, list.indexOf('}'));
  expect(listBody).toContain('border-top: 1px solid transparent');
  expect(listBody).toContain('padding-block: calc(var(--ura-space-1) - 1px) var(--ura-space-1)');
});

test('the harness arrows step one whole tab at a time and keep their place at the ends', () => {
  const css = readStyles();
  const rule = css.slice(css.indexOf('.ura-cmp-chevron {'));
  const body = rule.slice(0, rule.indexOf('}'));
  // Arrows sit beside the strip, not over its last tab.
  expect(body).not.toContain('position: absolute');
  expect(css).toContain('.ura-cmp-chevron:disabled');
  expect(css).toContain('--ura-cmp-strip-cols');
});

test('closing the picker keeps no dialog once its exit finishes', async () => {
  const [open, setOpen] = createSignal(true);
  const ui = render(() => (
    <ModelPicker
      harnesses={[{ id: 'codex', name: 'Codex', icon: <span /> }]}
      activeHarnessId="codex"
      onSelectTab={() => {}}
      models={[{ modelId: 'one', displayName: 'First', provider: 'Alpha' }]}
      onSelectModel={() => {}}
      onToggleFavorite={() => {}}
      onAddProvider={() => {}}
      open={open()}
      onClose={() => setOpen(false)}
      anchor={() => undefined}
    />
  ));
  expect(ui.getByRole('dialog')).toBeTruthy();
  setOpen(false);
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ui.queryByRole('dialog')).toBeNull();
  setOpen(true);
  expect(ui.getByRole('searchbox')).toBeTruthy();
});

test('provider names show no model count badge', () => {
  const { ui } = picker();
  const head = ui.getByRole('button', { name: 'Alpha' });
  expect(head.querySelector('.ura-cmp-count')).toBeNull();
});

test('the filter button lists the harness providers with their model counts and narrows the list', () => {
  const { ui } = picker({
    models: [
      { modelId: 'one', displayName: 'First', provider: 'Alpha', providerId: 'alpha' },
      { modelId: 'two', displayName: 'Second', provider: 'Beta', providerId: 'beta' },
      { modelId: 'three', displayName: 'Third', provider: 'Beta', providerId: 'beta' },
    ],
  });
  const button = ui.getByRole('button', { name: 'Filter by provider' });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const menu = ui.getByRole('listbox', { name: 'Filter by provider' });
  // It opens inside the picker, fits its few rows without a scrollbar, and its corners are concentric.
  expect(menu.closest('.ura-cmp-picker')).toBeTruthy();
  expect(menu.getAttribute('data-scroll')).toBe('false');
  expect(menu.parentElement?.querySelector('.ura-scrollbar-track')).toBeNull();
  const providerCss = readStyles();
  const rowRule = providerCss.slice(
    providerCss.indexOf('.ura-cmp-provider-list .ura-cmp-provider-option {'),
  );
  expect(rowRule.slice(0, rowRule.indexOf('}'))).toContain(
    'border-radius: var(--ura-cmp-provider-row-radius);',
  );
  expect(providerCss).toMatch(
    /--ura-cmp-provider-row-radius: calc\(\s*var\(--ura-cmp-provider-menu-radius\)\s*-\s*var\(--ura-cmp-provider-menu-pad\)\s*-\s*var\(--ura-cmp-hairline\)\s*\);/,
  );
  const options = within(menu).getAllByRole('option');
  expect(options.map((option) => option.textContent)).toEqual([
    'All providers3',
    'Alpha1',
    'Beta2',
  ]);
  expect(options[0]?.getAttribute('aria-selected')).toBe('true');
  fireEvent.click(options[2] as HTMLElement);
  expect(ui.queryByRole('listbox', { name: 'Filter by provider' })).toBeNull();
  expect(button.getAttribute('data-active')).toBe('true');
  expect(ui.queryByRole('option', { name: /First/ })).toBeNull();
  expect(ui.getByRole('option', { name: /Third/ })).toBeTruthy();
  // Escape closes the menu without closing the picker.
  fireEvent.click(button);
  const reopened = ui.getByRole('listbox', { name: 'Filter by provider' });
  fireEvent.keyDown(within(reopened).getAllByRole('option')[0] as HTMLElement, { key: 'Escape' });
  expect(ui.queryByRole('listbox', { name: 'Filter by provider' })).toBeNull();
  expect(ui.getByRole('dialog')).toBeTruthy();
});

test('provider names carry the provider icon, and favorites keep the star', () => {
  const { ui } = picker({
    models: [
      { modelId: 'one', displayName: 'First', provider: 'Alpha', favorite: true },
      { modelId: 'two', displayName: 'Second', provider: 'Beta', providerId: 'custom-beta' },
    ],
  });
  const favorites = ui.getByRole('button', { name: /Favorites/ });
  expect(favorites.querySelector('.ura-cmp-head-star')).toBeTruthy();
  // A provider the catalog has no logo for shows the plug mark beside its name.
  const beta = ui.getByRole('button', { name: /Beta/ });
  expect(beta.querySelector('.ura-cmp-provider-plug, .ura-cmp-provider-mark')).toBeTruthy();
});

test('the favorite star leads each row, empty stars only on hover, and no selection dot', () => {
  const { ui } = picker({
    models: [{ modelId: 'one', displayName: 'First', provider: 'Alpha' }],
  });
  expect(ui.container.querySelector('.ura-cmp-dot')).toBeNull();
  const css = readStyles();
  const star = css.slice(css.indexOf('.ura-cmp-star {'));
  const rule = star.slice(0, star.indexOf('}'));
  expect(rule).toContain('inset-inline-start');
  expect(rule).not.toContain('inset-inline-end');
  expect(rule).toContain('opacity: 0');
  expect(css).toContain('.ura-cmp-model-row:hover .ura-cmp-star');
  expect(css).toContain('.ura-cmp-star[aria-pressed="true"] {\n  opacity: 1;');
});

test('a row arrow opens the model reasoning levels beside the picker and picking one selects both', async () => {
  const onSelectEffort = mock(() => {});
  const { ui } = picker({
    models: [
      {
        modelId: 'one',
        displayName: 'First',
        provider: 'Alpha',
        providerId: 'alpha',
        efforts: ['low', 'high'],
      },
      { modelId: 'two', displayName: 'Second', provider: 'Beta' },
    ],
    selectedModelId: 'one',
    selectedProviderId: 'alpha',
    selectedEffort: 'high',
    onSelectEffort,
  });
  const doc = ui.container.ownerDocument;
  // Only a model with reasoning levels gets the arrow.
  const arrows = doc.querySelectorAll<HTMLButtonElement>('.ura-cmp-levels-btn');
  expect(arrows).toHaveLength(1);
  const arrow = arrows[0] as HTMLButtonElement;
  expect(arrow.getAttribute('aria-label')).toBe('Reasoning levels for First');
  fireEvent.click(arrow);
  await Promise.resolve();
  const menu = doc.querySelector<HTMLElement>('.ura-cmp-levels');
  expect(menu?.getAttribute('role')).toBe('menu');
  expect(menu?.getAttribute('data-cmp-subpanel')).toBe('true');
  expect(arrow.getAttribute('aria-expanded')).toBe('true');
  const items = [...(menu?.querySelectorAll('[role="menuitemradio"]') ?? [])];
  expect(items.map((item) => item.textContent)).toEqual(['Low', 'High']);
  expect(items[1]?.getAttribute('aria-checked')).toBe('true');
  // A press inside the levels panel doesn't count as outside the picker.
  fireEvent.pointerDown(items[0] as Element);
  expect(doc.querySelector('.ura-cmp-picker')).not.toBeNull();
  // Escape closes only the levels panel.
  fireEvent.keyDown(items[0] as Element, { key: 'Escape' });
  expect(arrow.getAttribute('aria-expanded')).toBe('false');
  expect(ui.queryByRole('dialog')).not.toBeNull();
  fireEvent.click(arrow);
  await Promise.resolve();
  const low = doc.querySelector<HTMLElement>('.ura-cmp-levels [role="menuitemradio"]');
  fireEvent.click(low as Element);
  expect(onSelectEffort).toHaveBeenCalledWith('codex', 'one', 'low', 'alpha');
});

test('rows without a reasoning handler show no level arrow, and providers are spaced apart', () => {
  const { ui } = picker({
    models: [{ modelId: 'one', displayName: 'First', provider: 'Alpha', efforts: ['low'] }],
  });
  expect(ui.container.ownerDocument.querySelector('.ura-cmp-levels-btn')).toBeNull();
  const css = readStyles();
  expect(css).toContain('.ura-cmp-list > * + * {\n  margin-top: var(--ura-space-3);');
});

test('starring a model while the picker is open updates Favorites in place', () => {
  const [models, setModels] = createSignal([
    { modelId: 'one', displayName: 'First', provider: 'Alpha', favorite: true },
    { modelId: 'two', displayName: 'Second', provider: 'Beta' },
  ]);
  const ui = render(() => (
    <ModelPicker
      harnesses={[{ id: 'codex', name: 'Codex', icon: <span /> }]}
      activeHarnessId="codex"
      onSelectTab={() => {}}
      models={models()}
      onSelectModel={() => {}}
      onToggleFavorite={() => {}}
      onAddProvider={() => {}}
      open
      onClose={() => {}}
    />
  ));
  const rows = () => ui.getAllByRole('option').map((row) => row.getAttribute('aria-label'));
  expect(rows()).toEqual(['First', 'First', 'Second']);
  setModels((list) => list.map((model) => ({ ...model, favorite: model.modelId === 'two' })));
  // Favorites follows the change; rows carry keys so the move can slide.
  expect(rows()).toEqual(['Second', 'First', 'Second']);
  expect(ui.getAllByRole('button', { name: 'Add First to favorites' }).length).toBeGreaterThan(0);
  expect(
    ui.getAllByRole('button', { name: 'Remove Second from favorites' }).length,
  ).toBeGreaterThan(0);
  const keys = [
    ...ui.container.ownerDocument.querySelectorAll('.ura-cmp-list [data-flip-key^="row|"]'),
  ];
  expect(keys.length).toBe(3);
  const css = readStyles();
  expect(css).toContain('.ura-cmp-list[data-settled="true"] .ura-cmp-model-row,');
});

test('the footer holds new provider, provider settings and harness settings as icon buttons, in that order', () => {
  const onAddProvider = mock(() => {});
  const onOpenProviders = mock(() => {});
  const onOpenHarnesses = mock(() => {});
  const { ui } = picker({ onAddProvider, onOpenProviders, onOpenHarnesses });
  const footer = ui.container.ownerDocument.querySelector<HTMLElement>('.ura-cmp-footer');
  expect(footer).not.toBeNull();
  const buttons = [...(footer as HTMLElement).querySelectorAll<HTMLButtonElement>('button')];
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
    'Add new provider',
    'Provider settings',
    'Harness settings',
  ]);
  expect(buttons.every((button) => button.textContent?.trim() === '')).toBe(true);
  fireEvent.click(buttons[1] as HTMLButtonElement);
  expect(onOpenProviders).toHaveBeenCalledTimes(1);
  const css = readStyles();
  expect(css).toMatch(/\.ura-cmp-footer \{[^}]*justify-content: flex-end;/);
});

test('the footer leaves out settings buttons that have no handler', () => {
  const { ui } = picker();
  const footer = ui.container.ownerDocument.querySelector<HTMLElement>('.ura-cmp-footer');
  expect(footer?.querySelectorAll('button').length).toBe(1);
});

test('resting on a row arrow opens its levels after a short delay, and passing over it opens nothing', async () => {
  const { ui } = picker({
    models: [{ modelId: 'one', displayName: 'First', provider: 'Alpha', efforts: ['low', 'high'] }],
    onSelectEffort: () => {},
  });
  const doc = ui.container.ownerDocument;
  const arrow = doc.querySelector<HTMLButtonElement>('.ura-cmp-levels-btn') as HTMLButtonElement;
  jest.useFakeTimers();
  // Fire the timers due by then, then let the DOM update that they schedule land.
  const advance = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
  };
  try {
    // Passing over: in and out before the 180ms delay. Check past the open deadline but before the
    // 220ms grace close, so a pending open that wasn't cancelled would show here.
    fireEvent.pointerEnter(arrow, { pointerType: 'mouse' });
    await advance(40);
    fireEvent.pointerLeave(arrow, { pointerType: 'mouse' });
    await advance(160);
    expect(arrow.getAttribute('aria-expanded')).toBe('false');
    await advance(300);
    expect(arrow.getAttribute('aria-expanded')).toBe('false');
    // Resting on it.
    fireEvent.pointerEnter(arrow, { pointerType: 'mouse' });
    await advance(40);
    expect(arrow.getAttribute('aria-expanded')).toBe('false');
    await advance(150);
    expect(arrow.getAttribute('aria-expanded')).toBe('true');
  } finally {
    jest.useRealTimers();
  }
});

test('the filter button and footer buttons carry the app tooltip, and stars use the theme colour', () => {
  const { ui } = picker({ onOpenProviders: () => {}, onOpenHarnesses: () => {} });
  const doc = ui.container.ownerDocument;
  expect(doc.querySelector('.ura-cmp-filter-btn')?.getAttribute('data-tooltip')).toBe(
    'Filter by provider',
  );
  for (const button of doc.querySelectorAll('.ura-cmp-footer-btn')) {
    expect(button.getAttribute('data-tooltip')).toBe(button.getAttribute('aria-label'));
  }
  const css = readStyles();
  expect(css).toMatch(
    /\.ura-cmp-star\[aria-pressed="true"\]:hover \{[^}]*var\(--ura-accent-solid\)/,
  );
  // Group headings keep their icons in the heading's own text colour.
  expect(css).not.toContain('.ura-cmp-group-head[data-favorites="true"] {');
  expect(css).not.toContain('color: var(--ura-cmp-amber);\n}\n\n/* Starred');
});

test('group heading provider marks are monochrome in the text colour', () => {
  const { ui } = picker({
    models: [
      { modelId: 'opus', displayName: 'Opus', provider: 'Anthropic', providerId: 'anthropic' },
    ],
  });
  const head = ui.getByRole('button', { name: /Anthropic/ });
  const mark = head.querySelector(
    '.ura-cmp-provider-mark, .ura-cmp-provider-plug',
  ) as HTMLElement | null;
  expect(mark).toBeTruthy();
  expect(mark?.tagName).not.toBe('IMG');
  if (mark?.classList.contains('ura-cmp-logo-mask')) {
    expect(mark.style.getPropertyValue('--ura-provider-logo-tint')).toBe('currentColor');
  }
});

/** Gives the model list a height from its rows; `watch` records the height animations the list runs. */
function measureListHeights() {
  const element = HTMLElement.prototype;
  const realRect = element.getBoundingClientRect;
  const heights: Array<[string, string]> = [];
  element.getBoundingClientRect = function (this: HTMLElement) {
    if (!this.classList.contains('ura-cmp-list')) return realRect.call(this);
    const rows = this.querySelectorAll('[role="option"]').length;
    const heads = this.querySelectorAll('.ura-cmp-group-head').length;
    const height = rows * 30 + heads * 20;
    return {
      top: 0,
      bottom: height,
      left: 0,
      right: 300,
      width: 300,
      height,
      x: 0,
      y: 0,
      toJSON() {},
    } as DOMRect;
  };
  return {
    heights,
    /** Only the list gets an `animate`: the app's motion library picks its path from the prototype's. */
    watch() {
      const list = document.querySelector<HTMLElement>('.ura-cmp-list');
      if (!list) throw new Error('no model list');
      list.animate = (frames) => {
        const steps = frames as Keyframe[];
        heights.push([String(steps[0]?.height), String(steps[1]?.height)]);
        // The stand-in finishes at once; the real list is then at its new height.
        return {
          cancel() {},
          addEventListener(type: string, done: () => void) {
            if (type === 'finish') queueMicrotask(done);
          },
        } as unknown as Animation;
      };
    },
    restore() {
      element.getBoundingClientRect = realRect;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('folding or opening a provider grows and shrinks the picker smoothly', async () => {
  const measure = measureListHeights();
  try {
    const { ui } = picker();
    await settle();
    measure.watch();
    expect(measure.heights).toEqual([]);
    // Favorites (1 row), Alpha (1 row), Beta (1 row): folding Beta drops one 30px row.
    const beta = () => ui.getAllByRole('button', { name: 'Beta' })[0] as HTMLElement;
    fireEvent.click(beta());
    await settle();
    expect(measure.heights).toEqual([['150px', '120px']]);
    fireEvent.click(beta());
    await settle();
    expect(measure.heights.at(-1)).toEqual(['120px', '150px']);
  } finally {
    measure.restore();
  }
});

test('switching harness grows or shrinks the picker to the new list', async () => {
  const measure = measureListHeights();
  try {
    const [harness, setHarness] = createSignal('codex');
    const lists: Record<string, ModelPickerProps['models']> = {
      codex: [{ modelId: 'one', displayName: 'First', provider: 'Alpha' }],
      claude: [
        { modelId: 'two', displayName: 'Second', provider: 'Beta' },
        { modelId: 'three', displayName: 'Third', provider: 'Beta' },
      ],
    };
    const ui = render(() => (
      <ModelPicker
        harnesses={[
          { id: 'codex', name: 'Codex', icon: <span /> },
          { id: 'claude', name: 'Claude', icon: <span /> },
        ]}
        activeHarnessId={harness()}
        onSelectTab={setHarness}
        models={lists[harness()] ?? []}
        onSelectModel={() => {}}
        onToggleFavorite={() => {}}
        onAddProvider={() => {}}
        open
        onClose={() => {}}
      />
    ));
    await settle();
    measure.watch();
    fireEvent.click(ui.getByRole('tab', { name: /Claude/ }));
    await settle();
    expect(measure.heights).toEqual([['50px', '80px']]);
  } finally {
    measure.restore();
  }
});

test('a long provider list windows its rows behind a full-height spacer, and the filter still searches every model', () => {
  const many = Array.from({ length: 300 }, (_, i) => ({
    modelId: `vendor/model-${i}`,
    displayName: `Model ${i}`,
    provider: 'OpenRouter',
    providerId: 'openrouter',
  }));
  const { ui } = picker({ models: many });
  const doc = ui.container.ownerDocument;
  const rows = () => doc.querySelectorAll('.ura-cmp-picker [role="option"]');
  const mounted = rows().length;
  expect(mounted).toBeGreaterThan(0);
  expect(mounted).toBeLessThan(300);
  expect(rows()[0]?.getAttribute('aria-posinset')).toBe('1');
  expect(rows()[0]?.getAttribute('aria-setsize')).toBe('300');
  // The rows not mounted keep their height, so the scrollbar spans all 300.
  const spacer = doc.querySelector<HTMLElement>('.ura-cmp-picker .ura-cmp-model-spacer');
  expect(spacer?.style.height).toBe(`${(300 - mounted) * 30}px`);

  const filter = doc.querySelector<HTMLInputElement>('.ura-cmp-picker .ura-cmp-filter-input');
  fireEvent.input(filter as HTMLInputElement, { target: { value: 'Model 299' } });
  expect([...rows()].map((row) => row.getAttribute('aria-label'))).toEqual(['Model 299']);
  expect(doc.querySelector('.ura-cmp-picker .ura-cmp-model-spacer')).toBeNull();
});

/**
 * Simulates real vertical layout for `.ura-cmp-list`, `.ura-cmp-model-list`, and `.ura-cmp-model-row`
 * so windowing math, measured row heights, scrolling, and group collapse/expand run against non-zero
 * geometry.
 */
function mockWindowedLayout(options: {
  rowHeight: number;
  viewportHeight: number;
  headHeight?: number;
}) {
  const { rowHeight, viewportHeight, headHeight = 24 } = options;
  const proto = HTMLElement.prototype;
  const realRect = proto.getBoundingClientRect;
  const realOffsetHeight = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  const realClientHeight = Object.getOwnPropertyDescriptor(proto, 'clientHeight');
  const realScrollHeight = Object.getOwnPropertyDescriptor(proto, 'scrollHeight');

  const rect = (top: number, height: number): DOMRect =>
    ({
      top,
      bottom: top + height,
      left: 0,
      right: 300,
      width: 300,
      height,
      x: 0,
      y: top,
      toJSON() {},
    }) as DOMRect;

  const groupHeight = (groupList: HTMLElement): number => {
    let total = 0;
    for (const child of Array.from(groupList.children) as HTMLElement[]) {
      if (child.classList.contains('ura-cmp-model-spacer')) {
        total += Number.parseFloat(child.style.height) || 0;
      } else if (child.classList.contains('ura-cmp-model-row')) {
        total += rowHeight;
      }
    }
    return total;
  };

  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList.contains('ura-cmp-model-row')) return rowHeight;
      if (this.classList.contains('ura-cmp-group-head')) return headHeight;
      return realOffsetHeight?.get ? realOffsetHeight.get.call(this) : 0;
    },
  });
  Object.defineProperty(proto, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList.contains('ura-cmp-list')) return viewportHeight;
      return realClientHeight?.get ? realClientHeight.get.call(this) : 0;
    },
  });
  Object.defineProperty(proto, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.classList.contains('ura-cmp-list')) {
        let total = 0;
        for (const group of Array.from(this.children) as HTMLElement[]) {
          total += headHeight;
          const body = group.querySelector<HTMLElement>('.ura-cmp-model-list');
          if (body) total += groupHeight(body);
        }
        return total;
      }
      return realScrollHeight?.get ? realScrollHeight.get.call(this) : 0;
    },
  });
  proto.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains('ura-cmp-list')) return rect(0, viewportHeight);
    if (this.classList.contains('ura-cmp-model-row')) return rect(0, rowHeight);
    if (this.classList.contains('ura-cmp-model-list')) {
      const list = this.closest<HTMLElement>('.ura-cmp-list');
      if (list) {
        let y = 0;
        for (const group of Array.from(list.children) as HTMLElement[]) {
          y += headHeight;
          const body = group.querySelector<HTMLElement>('.ura-cmp-model-list');
          if (body === this) return rect(y - list.scrollTop, groupHeight(body));
          if (body) y += groupHeight(body);
        }
      }
    }
    return realRect.call(this);
  };

  return {
    restore() {
      proto.getBoundingClientRect = realRect;
      if (realOffsetHeight) Object.defineProperty(proto, 'offsetHeight', realOffsetHeight);
      if (realClientHeight) Object.defineProperty(proto, 'clientHeight', realClientHeight);
      if (realScrollHeight) Object.defineProperty(proto, 'scrollHeight', realScrollHeight);
    },
  };
}

test('windowing measures real mounted row height and ignores non-px token fallbacks', async () => {
  const layout = mockWindowedLayout({ rowHeight: 36, viewportHeight: 360 });
  const prevToken = document.documentElement.style.getPropertyValue('--ura-cmp-row-min-h');
  try {
    // Non-px tokens like rem or calc() must not be mis-parsed as tiny pixel numbers.
    document.documentElement.style.setProperty('--ura-cmp-row-min-h', '1.875rem');
    expect(fallbackRowHeight(document.documentElement)).toBe(30);
    document.documentElement.style.setProperty('--ura-cmp-row-min-h', 'calc(2rem + 2px)');
    expect(fallbackRowHeight(document.documentElement)).toBe(30);
    document.documentElement.style.setProperty('--ura-cmp-row-min-h', '34px');
    expect(fallbackRowHeight(document.documentElement)).toBe(34);

    const many = Array.from({ length: 200 }, (_, i) => ({
      modelId: `vendor/model-${i}`,
      displayName: `Model ${i}`,
      provider: 'OpenRouter',
      providerId: 'openrouter',
    }));
    const { ui } = picker({ models: many });
    await settle();
    const doc = ui.container.ownerDocument;
    const mounted = doc.querySelectorAll('.ura-cmp-picker [role="option"]').length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(200);
    // The spacer uses the measured 36px offsetHeight, not the 30px default or 34px token.
    const spacer = doc.querySelector<HTMLElement>('.ura-cmp-picker .ura-cmp-model-spacer');
    expect(spacer?.style.height).toBe(`${(200 - mounted) * 36}px`);
  } finally {
    if (prevToken) document.documentElement.style.setProperty('--ura-cmp-row-min-h', prevToken);
    else document.documentElement.style.removeProperty('--ura-cmp-row-min-h');
    layout.restore();
  }
});

test('keyboard navigation arrows past the window edge, wraps to real ends, and supports Home/End', async () => {
  const layout = mockWindowedLayout({ rowHeight: 30, viewportHeight: 300 });
  try {
    const many = Array.from({ length: 300 }, (_, i) => ({
      modelId: `vendor/model-${i}`,
      displayName: `Model ${i}`,
      provider: 'OpenRouter',
      providerId: 'openrouter',
    }));
    const { ui } = picker({ models: many });
    await settle();
    const doc = ui.container.ownerDocument;
    const filter = doc.querySelector<HTMLInputElement>(
      '.ura-cmp-picker .ura-cmp-filter-input',
    ) as HTMLInputElement;

    // ArrowUp from the filter jumps to the real last row (Model 299), not the last mounted row.
    fireEvent.keyDown(filter, { key: 'ArrowUp' });
    expect(doc.activeElement?.getAttribute('aria-label')).toBe('Model 299');

    // ArrowDown from the real last row wraps to Model 0.
    fireEvent.keyDown(doc.activeElement as HTMLElement, { key: 'ArrowDown' });
    expect(doc.activeElement?.getAttribute('aria-label')).toBe('Model 0');

    // ArrowUp from Model 0 wraps back to Model 299.
    fireEvent.keyDown(doc.activeElement as HTMLElement, { key: 'ArrowUp' });
    expect(doc.activeElement?.getAttribute('aria-label')).toBe('Model 299');

    // Home returns to Model 0; End returns to Model 299.
    fireEvent.keyDown(doc.activeElement as HTMLElement, { key: 'Home' });
    expect(doc.activeElement?.getAttribute('aria-label')).toBe('Model 0');
    fireEvent.keyDown(doc.activeElement as HTMLElement, { key: 'End' });
    expect(doc.activeElement?.getAttribute('aria-label')).toBe('Model 299');

    // Arrowing down past the initial mounted window edge advances smoothly without wrapping early.
    fireEvent.keyDown(doc.activeElement as HTMLElement, { key: 'Home' });
    const initialMounted = doc.querySelectorAll('.ura-cmp-picker [role="option"]').length;
    const stepsPastEdge = initialMounted + 10;
    for (let i = 0; i < stepsPastEdge; i += 1) {
      fireEvent.keyDown(doc.activeElement as HTMLElement, { key: 'ArrowDown' });
    }
    expect(doc.activeElement?.getAttribute('aria-label')).toBe(`Model ${stepsPastEdge}`);
  } finally {
    layout.restore();
  }
});

test('wheel-scrolling a focused row out of the window keeps focus inside the list and settles animations', async () => {
  const layout = mockWindowedLayout({ rowHeight: 30, viewportHeight: 300 });
  try {
    const many = Array.from({ length: 300 }, (_, i) => ({
      modelId: `vendor/model-${i}`,
      displayName: `Model ${i}`,
      provider: 'OpenRouter',
      providerId: 'openrouter',
    }));
    const { ui } = picker({ models: many });
    await settle();
    const doc = ui.container.ownerDocument;
    const list = doc.querySelector<HTMLElement>('.ura-cmp-picker .ura-cmp-list') as HTMLElement;
    const first = doc.querySelector<HTMLButtonElement>(
      '.ura-cmp-picker [role="option"]',
    ) as HTMLButtonElement;
    first.focus();
    expect(doc.activeElement).toBe(first);

    // Simulate wheel-scrolling far down so the focused row unmounts.
    list.scrollTop = 3000;
    fireEvent.scroll(list);
    await new Promise((resolve) => setTimeout(resolve, 32));
    expect(first.isConnected).toBe(false);
    expect(list.dataset.settled).toBe('true');
    expect(doc.activeElement).toBe(list);

    // Pressing ArrowDown from the list resumes keyboard navigation on a mounted row.
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    expect(doc.activeElement?.getAttribute('role')).toBe('option');
    expect(Number(doc.activeElement?.getAttribute('aria-posinset'))).toBeGreaterThan(50);
  } finally {
    layout.restore();
  }
});

test('collapsing and expanding a group above a windowed group recomputes its window while scrolled', async () => {
  const layout = mockWindowedLayout({ rowHeight: 30, viewportHeight: 300, headHeight: 24 });
  try {
    const alpha = Array.from({ length: 10 }, (_, i) => ({
      modelId: `alpha-${i}`,
      displayName: `Alpha ${i}`,
      provider: 'Alpha',
      providerId: 'alpha',
    }));
    const openRouter = Array.from({ length: 200 }, (_, i) => ({
      modelId: `vendor/model-${i}`,
      displayName: `Model ${i}`,
      provider: 'OpenRouter',
      providerId: 'openrouter',
    }));
    const { ui } = picker({ models: [...alpha, ...openRouter] });
    await settle();
    const doc = ui.container.ownerDocument;
    const list = doc.querySelector<HTMLElement>('.ura-cmp-picker .ura-cmp-list') as HTMLElement;
    const firstOpenRouterPos = () => {
      const lists = doc.querySelectorAll('.ura-cmp-picker .ura-cmp-model-list');
      const orList = lists[lists.length - 1];
      return Number(orList?.querySelector('[role="option"]')?.getAttribute('aria-posinset') ?? 0);
    };

    // Scroll deep into OpenRouter (below Alpha's 10 rows = 300px).
    list.scrollTop = 1200;
    fireEvent.scroll(list);
    await new Promise((resolve) => setTimeout(resolve, 32));
    const beforeCollapse = firstOpenRouterPos();
    expect(beforeCollapse).toBeGreaterThan(10);

    // Collapsing Alpha shifts OpenRouter up by 300px (10 rows), so the window advances by ~10 rows.
    const alphaHead = ui.getByRole('button', { name: 'Alpha' });
    fireEvent.click(alphaHead);
    await settle();
    const afterCollapse = firstOpenRouterPos();
    expect(afterCollapse).toBeGreaterThan(beforeCollapse);

    // Expanding Alpha shifts OpenRouter back down to the original window.
    fireEvent.click(alphaHead);
    await settle();
    expect(firstOpenRouterPos()).toBe(beforeCollapse);
  } finally {
    layout.restore();
  }
});

test('in a separate window, a click elsewhere closes the filter menu', async () => {
  const other = new HappyWindow() as unknown as Window;
  const ui = render(() => (
    <DetachedWindowHost
      window={other}
      title="Side chat"
      onReady={() => {}}
      onLost={() => {}}
      onStartDrag={() => {}}
      onToggleMaximize={() => {}}
    >
      <ModelPicker
        harnesses={[{ id: 'codex', name: 'Codex', icon: <span /> }]}
        activeHarnessId="codex"
        onSelectTab={() => {}}
        models={[
          { modelId: 'one', displayName: 'First', provider: 'Alpha' },
          { modelId: 'two', displayName: 'Second', provider: 'Beta' },
        ]}
        onSelectModel={() => {}}
        onToggleFavorite={() => {}}
        onAddProvider={() => {}}
        open
        onClose={() => {}}
      />
    </DetachedWindowHost>
  ));
  flush();
  const body = within(other.document.body);
  const filter = body.getByRole('button', { name: 'Filter by provider' });
  filter.click();
  flush();
  expect(filter.getAttribute('aria-expanded')).toBe('true');
  body.getByRole('searchbox').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  flush();
  expect(filter.getAttribute('aria-expanded')).toBe('false');
  ui.unmount();
});
