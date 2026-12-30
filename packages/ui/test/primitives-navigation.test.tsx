import { describe, expect, mock, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { SegmentedControl, type SegmentOption } from '../src/primitives/controls/SegmentedControl';
import { List } from '../src/primitives/display/List';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { type TabItem, Tabs } from '../src/primitives/tabs/Tabs';
import { createVirtualizer } from '../src/primitives/virtual';
import { VirtualList } from '../src/primitives/virtual/VirtualList';
import { CATALOGS } from './helpers/catalogs';

interface SampleRow {
  readonly id: string;
  readonly label: string;
}

function makeRows(count: number, prefix = 'item'): SampleRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    label: `Row ${prefix}-${index}`,
  }));
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Expected item at index ${index}`);
  return item;
}

describe('List primitive', () => {
  test('renders listbox with selected ARIA state and localized/custom empty states', () => {
    const items = makeRows(3);
    const { getByRole, getAllByRole, unmount } = render(() => (
      <List
        items={items}
        getKey={(item) => item.id}
        selectedKey="item-1"
        ariaLabel="Session history"
        renderItem={(item, _index, state) => (
          <span data-selected={String(state.selected)} data-active={String(state.active)}>
            {item.label}
          </span>
        )}
      />
    ));

    expect(getByRole('listbox').getAttribute('aria-label')).toBe('Session history');
    const options = getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(options.map((o) => o.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
    expect(options[1]?.querySelector('span')?.getAttribute('data-selected')).toBe('true');
    unmount();

    const i18n = createI18n('ja');
    const emptyJa = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <List
          items={[] as SampleRow[]}
          getKey={(item) => item.id}
          ariaLabel="Localized empty list"
          renderItem={(item) => <span>{item.label}</span>}
        />
      </PrimitiveI18nProvider>
    ));
    expect(emptyJa.queryAllByRole('option')).toHaveLength(0);
    expect(emptyJa.getByRole('listbox').textContent).toContain(CATALOGS.ja['primitive.emptyList']);
    emptyJa.unmount();

    const customEmpty = render(() => (
      <List
        items={[] as SampleRow[]}
        getKey={(item) => item.id}
        ariaLabel="Custom empty list"
        emptyText="No themes imported"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));
    expect(customEmpty.getByRole('listbox').textContent).toContain('No themes imported');
  });

  test('manages roving tabIndex, skips disabled items on arrow/Home/End, and selects via Enter/Space/click', () => {
    const items = makeRows(4);
    const onSelect = mock((_item: SampleRow, _index: number) => {});
    const disabledKeys = new Set<string>(['item-1']);

    const { getAllByRole } = render(() => (
      <List
        items={items}
        getKey={(item) => item.id}
        disabledKeys={disabledKeys}
        ariaLabel="Navigable rows"
        onSelect={onSelect}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const options = getAllByRole('option');
    expect(at(options, 0).getAttribute('tabindex')).toBe('0');
    expect(at(options, 1).getAttribute('aria-disabled')).toBe('true');
    expect(at(options, 1).getAttribute('tabindex')).toBe('-1');

    at(options, 0).focus();
    fireEvent.keyDown(at(options, 0), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(at(options, 2));
    expect(at(options, 2).getAttribute('tabindex')).toBe('0');
    expect(at(options, 0).getAttribute('tabindex')).toBe('-1');

    fireEvent.keyDown(at(options, 2), { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(items[2], 2);

    fireEvent.keyDown(at(options, 2), { key: 'End' });
    expect(document.activeElement).toBe(at(options, 3));
    fireEvent.keyDown(at(options, 3), { key: ' ' });
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith(items[3], 3);

    fireEvent.keyDown(at(options, 3), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(at(options, 2));
    fireEvent.keyDown(at(options, 2), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(at(options, 0));
    fireEvent.keyDown(at(options, 3), { key: 'Home' });
    expect(document.activeElement).toBe(at(options, 0));

    fireEvent.click(at(options, 1));
    expect(onSelect).toHaveBeenCalledTimes(2);
    fireEvent.click(at(options, 3));
    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(onSelect).toHaveBeenLastCalledWith(items[3], 3);
  });

  test('renders disabled, loading, and error states cleanly', () => {
    const items = makeRows(2);
    const onSelect = mock((_item: SampleRow, _index: number) => {});

    const disabledView = render(() => (
      <List
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Disabled list"
        disabled
        onSelect={onSelect}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));
    expect(disabledView.getByRole('listbox').getAttribute('aria-disabled')).toBe('true');
    const disabledOptions = disabledView.getAllByRole('option');
    for (const option of disabledOptions) {
      expect(option.getAttribute('aria-disabled')).toBe('true');
      expect(option.getAttribute('tabindex')).toBe('-1');
    }
    fireEvent.click(disabledOptions[0] as HTMLElement);
    fireEvent.keyDown(disabledOptions[0] as HTMLElement, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(0);
    disabledView.unmount();

    const loadingView = render(() => (
      <List
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Loading list"
        loading
        locale="zh-Hans"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));
    expect(loadingView.getByRole('listbox').getAttribute('aria-busy')).toBe('true');
    expect(loadingView.getByRole('status').textContent).toContain(
      CATALOGS['zh-Hans']['primitive.loading'],
    );
    loadingView.unmount();

    const errorView = render(() => (
      <List
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Error list"
        loading
        loadingText="Fetching history"
        error="Failed to load rows"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));
    expect(errorView.getByRole('status').textContent).toContain('Fetching history');
    expect(errorView.getByRole('alert').textContent).toContain('Failed to load rows');
  });
});

describe('VirtualList primitive', () => {
  test('renders virtualized window slice, reacts to overscan, and updates window on scrollTop', () => {
    expect(typeof createVirtualizer).toBe('function');

    const items = makeRows(200);
    const [overscan, setOverscan] = createSignal(0);
    const { getByRole, getAllByRole } = render(() => (
      <VirtualList
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Virtual history"
        estimateSize={40}
        initialViewportHeight={160}
        overscan={overscan()}
        selectedKey="item-1"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const viewport = getByRole('listbox') as HTMLElement;
    const initialOptions = getAllByRole('option');
    expect(initialOptions.length).toBeGreaterThan(0);
    expect(initialOptions.length).toBeLessThanOrEqual(5);
    expect(initialOptions.some((o) => (o.textContent ?? '').includes('Row item-0'))).toBe(true);
    expect(initialOptions.some((o) => (o.textContent ?? '').includes('Row item-150'))).toBe(false);

    setOverscan(10);
    flush();
    const expanded = getAllByRole('option');
    expect(expanded.length).toBe(initialOptions.length + 10);
    expect(expanded.some((o) => o.textContent?.includes('Row item-10'))).toBe(true);

    setOverscan(2);
    flush();
    viewport.scrollTop = 400;
    fireEvent.scroll(viewport);
    const scrolled = getAllByRole('option');
    expect(scrolled.length).toBeLessThan(20);
    expect(scrolled.some((o) => (o.textContent ?? '').includes('Row item-10'))).toBe(true);
    expect(scrolled.some((o) => (o.textContent ?? '').includes('Row item-0'))).toBe(false);
  });

  test('preserves scrollTop anchor when items are prepended and leaves scrollTop unchanged on append', () => {
    const estimateSize = 40;
    const [items, setItems] = createSignal<SampleRow[]>(makeRows(200));

    const { getByRole } = render(() => (
      <VirtualList
        items={items()}
        getKey={(item) => item.id}
        ariaLabel="Anchored virtual history"
        estimateSize={estimateSize}
        initialViewportHeight={160}
        overscan={2}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const viewport = getByRole('listbox') as HTMLElement;
    viewport.scrollTop = 400;
    fireEvent.scroll(viewport);

    const prepended = makeRows(5, 'prepended');
    setItems((current) => [...prepended, ...current]);
    expect(viewport.scrollTop).toBe(400 + 5 * estimateSize);

    fireEvent.scroll(viewport);
    const renderedAfterPrepend = Array.from(viewport.querySelectorAll('[role="option"]')).map(
      (option) => option.textContent ?? '',
    );
    expect(renderedAfterPrepend.some((text) => text.includes('Row item-10'))).toBe(true);

    const appended = makeRows(5, 'appended');
    setItems((current) => [...current, ...appended]);
    expect(viewport.scrollTop).toBe(400 + 5 * estimateSize);
  });

  test('supports ArrowDown, ArrowUp, Home, End, Enter, Space and scrolls offscreen targets into view', () => {
    const items = makeRows(200);
    const onSelect = mock((_item: SampleRow, _index: number) => {});
    const disabledKeys = new Set<string>(['item-1']);

    const { getByRole, getAllByRole } = render(() => (
      <VirtualList
        items={items}
        getKey={(item) => item.id}
        disabledKeys={disabledKeys}
        ariaLabel="Keyboard virtual history"
        estimateSize={40}
        initialViewportHeight={160}
        overscan={2}
        onSelect={onSelect}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const viewport = getByRole('listbox') as HTMLElement;
    const findOption = (label: string) =>
      getAllByRole('option').find((o) => (o.textContent ?? '').includes(label));

    const first = getAllByRole('option')[0] as HTMLElement;
    expect(first.getAttribute('tabindex')).toBe('0');
    first.focus();

    fireEvent.keyDown(first, { key: 'ArrowDown' });
    const row2 = findOption('Row item-2') as HTMLElement;
    expect(row2.getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(row2, { key: 'ArrowUp' });
    const row0 = findOption('Row item-0') as HTMLElement;
    expect(row0.getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(row0, { key: 'End' });
    expect(viewport.scrollTop).toBeGreaterThan(0);
    fireEvent.scroll(viewport);
    const lastOption = findOption('Row item-199') as HTMLElement;
    expect(lastOption.getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(lastOption, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(items[199], 199);

    fireEvent.keyDown(lastOption, { key: 'Home' });
    expect(viewport.scrollTop).toBe(0);
    fireEvent.scroll(viewport);
    const backToFirst = findOption('Row item-0') as HTMLElement;
    expect(backToFirst.getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(backToFirst, { key: ' ' });
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith(items[0], 0);
  });

  test('renders disabled, loading, error, and empty states', () => {
    const onSelect = mock((_item: SampleRow, _index: number) => {});

    const emptyView = render(() => (
      <VirtualList
        items={[] as SampleRow[]}
        getKey={(item) => item.id}
        ariaLabel="Empty virtual list"
        locale="zh-Hant"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));
    expect(emptyView.queryAllByRole('option')).toHaveLength(0);
    expect(emptyView.getByRole('listbox').textContent).toContain(
      CATALOGS['zh-Hant']['primitive.emptyList'],
    );
    emptyView.unmount();

    const items = makeRows(10);
    const disabledView = render(() => (
      <VirtualList
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Disabled virtual list"
        estimateSize={40}
        initialViewportHeight={160}
        disabled
        onSelect={onSelect}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));
    expect(disabledView.getByRole('listbox').getAttribute('aria-disabled')).toBe('true');
    const disabledOption = disabledView.getAllByRole('option')[0] as HTMLElement;
    expect(disabledOption.getAttribute('aria-disabled')).toBe('true');
    expect(disabledOption.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(disabledOption);
    expect(onSelect).toHaveBeenCalledTimes(0);
    disabledView.unmount();

    const statusErrorView = render(() => (
      <VirtualList
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Status virtual list"
        estimateSize={40}
        initialViewportHeight={160}
        loading
        loadingText="Loading rows 105-120"
        error="Failed to load virtual slice"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));
    expect(statusErrorView.getByRole('listbox').getAttribute('aria-busy')).toBe('true');
    expect(statusErrorView.getByRole('status').textContent).toContain('Loading rows 105-120');
    expect(statusErrorView.getByRole('alert').textContent).toContain(
      'Failed to load virtual slice',
    );
  });
});

describe('Tabs primitive', () => {
  type SectionId = 'appearance' | 'shortcuts' | 'safety' | 'diagnostics';

  const sampleTabs: readonly TabItem<SectionId>[] = [
    { id: 'appearance', label: 'Appearance', panel: <p>Appearance panel body</p> },
    { id: 'shortcuts', label: 'Shortcuts', panel: <p>Shortcuts panel body</p>, disabled: true },
    { id: 'safety', label: 'Safety', panel: <p>Safety panel body</p> },
    { id: 'diagnostics', label: 'Diagnostics', panel: <p>Diagnostics panel body</p> },
  ];

  test('links tablist, tabs, and tabpanel ARIA and navigates with keyboard skipping disabled tabs', () => {
    const [activeTab, setActiveTab] = createSignal<SectionId>('appearance');

    const { getByRole, getAllByRole } = render(() => (
      <Tabs
        ariaLabel="Settings sections"
        tabs={sampleTabs}
        value={activeTab()}
        onChange={setActiveTab}
      />
    ));

    expect(getByRole('tablist').getAttribute('aria-label')).toBe('Settings sections');
    const tabs = getAllByRole('tab') as HTMLButtonElement[];
    expect(tabs).toHaveLength(4);

    const panel = getByRole('tabpanel');
    expect(panel.textContent).toContain('Appearance panel body');
    expect(at(tabs, 0).getAttribute('aria-selected')).toBe('true');
    expect(at(tabs, 0).getAttribute('tabindex')).toBe('0');
    expect(at(tabs, 0).getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(at(tabs, 0).id);
    expect(at(tabs, 1).disabled).toBe(true);
    expect(at(tabs, 1).getAttribute('aria-disabled')).toBe('true');
    expect(at(tabs, 1).getAttribute('tabindex')).toBe('-1');

    at(tabs, 0).focus();
    fireEvent.keyDown(at(tabs, 0), { key: 'ArrowRight' });
    expect(activeTab()).toBe('safety');
    expect(document.activeElement).toBe(at(tabs, 2));
    expect(getByRole('tabpanel').textContent).toContain('Safety panel body');

    fireEvent.keyDown(at(tabs, 2), { key: 'ArrowRight' });
    expect(activeTab()).toBe('diagnostics');
    expect(document.activeElement).toBe(at(tabs, 3));

    fireEvent.keyDown(at(tabs, 3), { key: 'ArrowRight' });
    expect(activeTab()).toBe('appearance');
    expect(document.activeElement).toBe(at(tabs, 0));

    fireEvent.keyDown(at(tabs, 0), { key: 'ArrowLeft' });
    expect(activeTab()).toBe('diagnostics');
    expect(document.activeElement).toBe(at(tabs, 3));

    fireEvent.keyDown(at(tabs, 3), { key: 'Home' });
    expect(activeTab()).toBe('appearance');
    fireEvent.keyDown(at(tabs, 0), { key: 'End' });
    expect(activeTab()).toBe('diagnostics');

    fireEvent.click(at(tabs, 1));
    expect(activeTab()).toBe('diagnostics');
    fireEvent.click(at(tabs, 2));
    expect(activeTab()).toBe('safety');
  });

  test('renders disabled, loading, and error states', () => {
    const onChange = mock((_next: SectionId) => {});

    const disabledView = render(() => (
      <Tabs
        ariaLabel="Disabled tabs"
        tabs={sampleTabs}
        value="appearance"
        disabled
        onChange={onChange}
      />
    ));
    const disabledTabs = disabledView.getAllByRole('tab') as HTMLButtonElement[];
    for (const tab of disabledTabs) {
      expect(tab.disabled).toBe(true);
      expect(tab.getAttribute('aria-disabled')).toBe('true');
    }
    fireEvent.click(disabledTabs[2] as HTMLElement);
    fireEvent.keyDown(disabledTabs[0] as HTMLElement, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(0);
    disabledView.unmount();

    const loadingView = render(() => (
      <Tabs
        ariaLabel="Loading tabs"
        tabs={sampleTabs}
        value="appearance"
        loading
        locale="ja"
        onChange={onChange}
      />
    ));
    expect(loadingView.getByRole('tabpanel').getAttribute('aria-busy')).toBe('true');
    expect(loadingView.getByRole('status').textContent).toContain(CATALOGS.ja['primitive.loading']);
    loadingView.unmount();

    const errorView = render(() => (
      <Tabs
        ariaLabel="Error tabs"
        tabs={sampleTabs}
        value="appearance"
        loading
        loadingText="Loading theme settings"
        error="Could not load Appearance settings"
        onChange={onChange}
      />
    ));
    expect(errorView.getByRole('status').textContent).toContain('Loading theme settings');
    expect(errorView.getByRole('alert').textContent).toContain(
      'Could not load Appearance settings',
    );
  });
});

describe('SegmentedControl primitive', () => {
  type Density = 'comfortable' | 'compact' | 'spacious' | 'dense';

  const densityOptions: readonly SegmentOption<Density>[] = [
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'compact', label: 'Compact', disabled: true },
    { value: 'spacious', label: 'Spacious' },
    { value: 'dense', label: 'Dense' },
  ];

  test('supports roving tabIndex, aria-pressed, ArrowRight/ArrowLeft/Home/End skipping disabled, and click', () => {
    const [density, setDensity] = createSignal<Density>('comfortable');

    const { container, getAllByRole } = render(() => (
      <SegmentedControl
        ariaLabel="List density"
        options={densityOptions}
        value={density()}
        onChange={setDensity}
      />
    ));

    const track = container.querySelector('fieldset, [role="group"]');
    expect(track?.getAttribute('aria-label')).toBe('List density');

    const buttons = getAllByRole('button') as HTMLButtonElement[];
    expect(buttons).toHaveLength(4);
    expect(at(buttons, 0).getAttribute('aria-pressed')).toBe('true');
    expect(at(buttons, 0).getAttribute('tabindex')).toBe('0');
    expect(at(buttons, 1).disabled).toBe(true);
    expect(at(buttons, 1).getAttribute('tabindex')).toBe('-1');

    at(buttons, 0).focus();
    fireEvent.keyDown(at(buttons, 0), { key: 'ArrowRight' });
    expect(density()).toBe('spacious');
    expect(document.activeElement).toBe(at(buttons, 2));
    expect(at(buttons, 2).getAttribute('aria-pressed')).toBe('true');
    expect(at(buttons, 2).getAttribute('tabindex')).toBe('0');
    expect(at(buttons, 0).getAttribute('tabindex')).toBe('-1');

    fireEvent.keyDown(at(buttons, 2), { key: 'ArrowRight' });
    expect(density()).toBe('dense');
    fireEvent.keyDown(at(buttons, 3), { key: 'ArrowRight' });
    expect(density()).toBe('comfortable');
    fireEvent.keyDown(at(buttons, 0), { key: 'ArrowLeft' });
    expect(density()).toBe('dense');
    fireEvent.keyDown(at(buttons, 3), { key: 'Home' });
    expect(density()).toBe('comfortable');
    fireEvent.keyDown(at(buttons, 0), { key: 'End' });
    expect(density()).toBe('dense');

    fireEvent.click(at(buttons, 1));
    expect(density()).toBe('dense');
    fireEvent.click(at(buttons, 2));
    expect(density()).toBe('spacious');
  });

  test('a lighter look keeps the options and their state', () => {
    const [look, setLook] = createSignal<'track' | 'pill' | 'text'>('track');
    const { container, getByRole } = render(() => (
      <SegmentedControl
        ariaLabel="List density"
        look={look()}
        options={densityOptions}
        value="dense"
        onChange={() => {}}
      />
    ));
    const track = container.querySelector('.ura-segmented-track');
    expect(track?.hasAttribute('data-look')).toBe(false);
    for (const next of ['pill', 'text'] as const) {
      setLook(next);
      flush();
      expect(track?.getAttribute('data-look')).toBe(next);
      expect(getByRole('button', { name: 'Dense' }).getAttribute('aria-pressed')).toBe('true');
    }
  });

  test('renders disabled, loading, error, and unmatched-value states', () => {
    const onChange = mock((_next: Density) => {});

    const disabledView = render(() => (
      <SegmentedControl
        ariaLabel="Disabled density"
        options={densityOptions}
        value="comfortable"
        disabled
        onChange={onChange}
      />
    ));
    const disabledButtons = disabledView.getAllByRole('button') as HTMLButtonElement[];
    for (const button of disabledButtons) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-disabled')).toBe('true');
    }
    fireEvent.click(disabledButtons[2] as HTMLElement);
    fireEvent.keyDown(disabledButtons[0] as HTMLElement, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(0);
    disabledView.unmount();

    const loadingErrorView = render(() => (
      <SegmentedControl
        ariaLabel="Error density"
        options={densityOptions}
        value="comfortable"
        loading
        loadingText="Switching density"
        error="Density preference failed to save"
        onChange={onChange}
      />
    ));
    expect(
      loadingErrorView.container
        .querySelector('fieldset, [role="group"]')
        ?.getAttribute('aria-busy'),
    ).toBe('true');
    expect(loadingErrorView.getByRole('status').textContent).toContain('Switching density');
    expect(loadingErrorView.getByRole('alert').textContent).toContain(
      'Density preference failed to save',
    );
    loadingErrorView.unmount();

    const unmatched = render(() => (
      <SegmentedControl
        ariaLabel="Count"
        value="3"
        options={[
          { value: '1', label: 'One' },
          { value: '2', label: 'Two' },
        ]}
        onChange={() => {}}
      />
    ));
    const btns = unmatched.getAllByRole('button');
    expect(btns.map((b) => b.getAttribute('tabindex'))).toEqual(['0', '-1']);
    expect(btns.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false']);
  });
});
