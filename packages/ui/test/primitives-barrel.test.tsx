import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { createI18n, translate } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { Button } from '../src/primitives/controls/Button';
import { Checkbox } from '../src/primitives/controls/Checkbox';
import { Input } from '../src/primitives/controls/Input';
import { SegmentedControl } from '../src/primitives/controls/SegmentedControl';
import { Select } from '../src/primitives/controls/Select';
import { Switch } from '../src/primitives/controls/Switch';
import { Badge } from '../src/primitives/display/Badge';
import { List } from '../src/primitives/display/List';
import { Menu } from '../src/primitives/overlay/Menu';
import { Sheet } from '../src/primitives/overlay/Sheet';
import { Tooltip } from '../src/primitives/overlay/Tooltip';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { Tabs } from '../src/primitives/tabs/Tabs';
import { VirtualList } from '../src/primitives/virtual/VirtualList';

const EXPECTED_EXPORTS = [
  Button,
  Input,
  Select,
  Checkbox,
  Switch,
  List,
  VirtualList,
  Tabs,
  SegmentedControl,
  Badge,
  Tooltip,
  Menu,
  Sheet,
  PrimitiveI18nProvider,
] as const;

const LOCALES: readonly SupportedLocale[] = ['en', 'zh-Hans', 'zh-Hant', 'ja'];

afterEach(() => {
  cleanup();
});

describe('primitives barrel export and 4-locale live rendering', () => {
  test('exports all 14 Solid primitives and PrimitiveI18nProvider', () => {
    for (const exported of EXPECTED_EXPORTS) {
      expect(typeof exported).toBe('function');
    }
  });

  test('switches localized primitive and badge strings live across en, zh-Hans, zh-Hant, and ja', () => {
    const i18n = createI18n('en');
    const [inputValue, setInputValue] = createSignal('alpha');
    const [selectValue, setSelectValue] = createSignal('opt-a');
    const [checked, setChecked] = createSignal(false);
    const [switched, setSwitched] = createSignal(true);
    const [tabValue, setTabValue] = createSignal('tab-1');
    const [segmentValue, setSegmentValue] = createSignal('seg-1');

    const { container, getByRole } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <div>
          <Button loading>Save</Button>
          <Input
            id="barrel-input"
            label="Name"
            value={inputValue()}
            clearable
            required
            onInput={setInputValue}
          />
          <Select
            id="barrel-select"
            label="Choice"
            value={selectValue()}
            options={[
              { value: 'opt-a', label: 'Option A' },
              { value: 'opt-b', label: 'Option B' },
            ]}
            onChange={setSelectValue}
          />
          <Checkbox
            id="barrel-checkbox"
            label="Agree"
            checked={checked()}
            required
            onChange={setChecked}
          />
          <Switch id="barrel-switch" label="Toggle" checked={switched()} onChange={setSwitched} />
          <List
            ariaLabel="Empty items"
            items={[] as readonly string[]}
            getKey={(item) => item}
            renderItem={(item) => <span>{item}</span>}
          />
          <VirtualList
            ariaLabel="Virtual items"
            items={['v1', 'v2']}
            getKey={(item) => item}
            renderItem={(item) => <span>{item}</span>}
            initialViewportHeight={120}
          />
          <Tabs
            ariaLabel="Sections"
            tabs={[{ id: 'tab-1', label: 'Tab 1', panel: <div>Panel 1</div> }]}
            value={tabValue()}
            onChange={setTabValue}
          />
          <SegmentedControl
            ariaLabel="Mode"
            options={[{ value: 'seg-1', label: 'Seg 1' }]}
            value={segmentValue()}
            onChange={setSegmentValue}
          />
          <Badge tone="warning">Low contrast</Badge>
          <Tooltip content="Tip details" open>
            {(triggerProps) => (
              <button type="button" {...triggerProps}>
                Tip trigger
              </button>
            )}
          </Tooltip>
          <Menu id="barrel-menu" label="Actions" items={[{ id: 'm1', label: 'Action 1' }]} open />
          <Sheet id="barrel-sheet" open title="Sheet Title" onClose={() => {}}>
            <div>Sheet body</div>
          </Sheet>
        </div>
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(getByRole('combobox'));

    const initialInput = document.getElementById('barrel-input');
    expect(initialInput).not.toBeNull();

    for (const locale of LOCALES) {
      i18n.setLocale(locale);
      const text = container.textContent ?? '';

      expect(text).toContain(translate(locale, 'badge.warningLabel'));
      expect(text).toContain(translate(locale, 'primitive.loading'));
      expect(text).toContain(translate(locale, 'primitive.required'));
      expect(text).toContain(translate(locale, 'primitive.selected'));
      expect(text).toContain(translate(locale, 'primitive.emptyList'));

      const clearLabel = translate(locale, 'primitive.clear');
      expect(container.querySelector(`button[aria-label="${clearLabel}"]`)).not.toBeNull();

      const closeLabel = translate(locale, 'primitive.close');
      expect(container.querySelectorAll(`button[aria-label="${closeLabel}"]`).length).toBe(1);

      expect(document.getElementById('barrel-input')).toBe(initialInput);
    }
  });
});
