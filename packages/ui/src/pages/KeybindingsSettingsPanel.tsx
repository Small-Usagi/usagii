import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, flush, Show } from 'solid-js';
import { Button } from '../components/primitives';
import { PrimitiveErrorNote } from '../components/primitives/shared';
import { translate } from '../i18n/catalog';
import type { SupportedLocale } from '../i18n/types';
import type { HotkeySettingsStore } from '../lib/hotkey-settings';
import { ExpandingSearch, HoldToConfirmButton } from '../primitives/controls';
import { DashedOutline } from '../primitives/display/DashedOutline';
import {
  PropertyGroup,
  PropertyIcon,
  PropertyPage,
  PropertyRow,
  PropertySection,
} from '../primitives/form';
import {
  type AppHotkey,
  createAppHotkeyList,
  createFormatForDisplay,
  createHotkeyRecorder,
  resolveHotkeys,
  useCustomHotkeys,
} from '../primitives/hotkeys';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExpandPane,
  ExternalLink,
  Globe,
  History,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  Square,
  SquarePen,
  SquareTerminal,
  type Sun,
  X,
} from '../primitives/icon';
import {
  APP_HOTKEY_DESCRIPTION_I18N,
  APP_HOTKEY_GROUP_I18N,
  APP_HOTKEY_GROUP_ORDER,
  APP_HOTKEY_I18N,
  type UsagiiHotkeyId,
} from '../registries/appHotkeys';

export interface KeybindingsSettingsPanelProps {
  readonly store: HotkeySettingsStore;
  readonly locale: SupportedLocale;
}

const GLYPHS: Record<UsagiiHotkeyId, typeof Sun> = {
  'palette.toggle': Search,
  'settings.open': Settings,
  'layout.toggleSidebar': PanelLeft,
  'layout.toggleTerminal': SquareTerminal,
  'layout.toggleInspector': PanelRight,
  'layout.toggleSplit': Columns2,
  'layout.toggleSplitExpand': ExpandPane,
  'detached.closeTab': ExternalLink,
  'thread.new': SquarePen,
  'composer.effort': Brain,
  'browser.newTab': Plus,
  'browser.reopenTab': History,
  'browser.closeTab': X,
  'browser.focusAddress': Globe,
  'browser.find': Search,
  'browser.reload': RotateCw,
  'browser.hardReload': RefreshCw,
  'browser.nextTab': ChevronRight,
  'browser.prevTab': ChevronLeft,
  'browser.back': ArrowLeft,
  'browser.forward': ArrowRight,
  'browser.stopOrCloseFind': Square,
};

/** `Ctrl+Shift+F` to its keys; a trailing `+` is the plus key itself. */
const splitKeys = (chord: string): string[] => chord.split(/\+(?!$)/);

/** The default keys to check for clashes: the main chord, without alternates such as F5. */
function primaryBinding(entry: AppHotkey) {
  const binding = entry.defaultHotkey;
  if (binding && typeof binding === 'object' && 'default' in binding)
    return binding.default ?? null;
  return binding as Exclude<typeof binding, { default?: unknown }>;
}

interface Clash {
  readonly id: UsagiiHotkeyId;
  readonly others: readonly UsagiiHotkeyId[];
  readonly keys: string;
  /** Applies the wanted binding once the others are unset. */
  readonly apply: () => void;
}

/**
 * Settings › Keybindings panel.
 * - Lists every canonical shortcut from `appHotkeys` grouped by `APP_HOTKEY_GROUP_ORDER`,
 *   with `data-setting-id="keybindings.<id>"` on each row for SettingsRegistry search.
 * - The keys are the control: click them to record, Backspace to unset, Escape to cancel. A clash
 *   (`findConflicts`) is settled in the row it happened in, and nothing is saved until then.
 * - Persists overrides strictly through `HotkeySettingsStore` (SQLite `hotkeys.settings.*`,
 *   never `localStorage`) via `<HotkeysProvider onCustomHotkeysChange={...} />`.
 */
export function KeybindingsSettingsPanel(props: KeybindingsSettingsPanelProps): JSX.Element {
  const t = (
    key: Parameters<typeof translate>[1],
    params?: Parameters<typeof translate>[2],
  ): string => translate(props.locale, key, params);
  const labelOf = (id: UsagiiHotkeyId): string => t(APP_HOTKEY_I18N[id]);
  const listOf = (type: 'conjunction' | 'disjunction', values: readonly string[]): string =>
    new Intl.ListFormat(props.locale, { type }).format(values);

  const list = createAppHotkeyList();
  const custom = useCustomHotkeys();
  const format = createFormatForDisplay();
  const [recordingId, setRecordingId] = createSignal<UsagiiHotkeyId | null>(null);
  const [clash, setClash] = createSignal<Clash | null>(null);
  const [query, setQuery] = createSignal('');
  const locked = (): boolean => !props.store.hydrated();

  const chordsOf = (binding: AppHotkey['hotkey']): string[] =>
    binding === null
      ? []
      : resolveHotkeys(binding).map((entry) =>
          // The keyboard says Tab, so the cap does too (and searching "tab" finds it).
          format(entry as Parameters<typeof format>[0]).replace('\u21E5', 'Tab'),
        );

  /** Applies a binding, or parks it as a clash when another shortcut already owns the keys. */
  const tryApply = (
    id: UsagiiHotkeyId,
    binding: Parameters<typeof custom.findConflicts>[1],
    context: Parameters<typeof custom.findConflicts>[2],
    apply: () => void,
  ): void => {
    const others = custom.findConflicts(id, binding, context);
    if (others.length === 0) {
      setClash(null);
      apply();
      return;
    }
    setClash({
      id,
      others: others.map((other) => other.id as UsagiiHotkeyId),
      keys: listOf('disjunction', chordsOf(binding as AppHotkey['hotkey'])),
      apply,
    });
  };

  const recorder = createHotkeyRecorder({
    onRecord: (hotkey, context) => {
      const id = recordingId();
      setRecordingId(null);
      if (id) tryApply(id, hotkey, context, () => custom.setCustomHotkey(id, hotkey, context));
    },
    onClear: () => {
      const id = recordingId();
      setRecordingId(null);
      if (id) custom.setCustomHotkey(id, null);
    },
    onCancel: () => setRecordingId(null),
  });

  const toggleRecording = (id: UsagiiHotkeyId): void => {
    const same = recordingId() === id;
    recorder.cancelRecording();
    setClash(null);
    if (same) return;
    setRecordingId(id);
    recorder.startRecording();
  };

  const replace = (current: Clash): void => {
    for (const other of current.others) custom.setCustomHotkey(other, null);
    current.apply();
    setClash(null);
  };

  const changed = createMemo(() => Object.keys(custom.customHotkeys()).length);

  const sections = createMemo(() => {
    const needle = query()
      .trim()
      .toLowerCase()
      .replace(/\s*\+\s*/g, '+');
    const rows = list().filter((item) => {
      if (!needle) return true;
      const id = item.appHotkey.id as UsagiiHotkeyId;
      return [labelOf(id), t(APP_HOTKEY_DESCRIPTION_I18N[id]), ...chordsOf(item.appHotkey.hotkey)]
        .join('\n')
        .toLowerCase()
        .includes(needle);
    });
    return APP_HOTKEY_GROUP_ORDER.map((group) => ({
      group,
      items: rows.filter((item) => (item.appHotkey.meta?.group ?? 'navigation') === group),
    })).filter((section) => section.items.length > 0);
  });

  return (
    <div data-keybindings-settings="true">
      <Show when={props.store.lastError()}>
        <div class="pb-4">
          <PrimitiveErrorNote message={t('settings.keybindings.saveFailed')} />
        </div>
      </Show>
      <PropertyPage
        tabsLabel={t('settings.sectionTabs', { page: t('shell.settings.keybindings') })}
        tabs={APP_HOTKEY_GROUP_ORDER.map((group) => ({
          id: group,
          label: t(APP_HOTKEY_GROUP_I18N[group]),
        }))}
        // A section may be filtered away; bring everything back before jumping to it.
        onSelect={() => {
          setQuery('');
          flush();
        }}
        tools={
          <ExpandingSearch
            label={t('settings.keybindings.search')}
            placeholder={t('settings.keybindings.searchPlaceholder')}
            value={query()}
            onInput={setQuery}
          />
        }
      >
        <Show when={sections().length === 0}>
          <p class="ura-keybindings-empty" role="status">
            {t('settings.keybindings.searchEmpty', { query: query() })}
          </p>
        </Show>
        <For each={sections()} keyed={(section) => section.group}>
          {(section) => (
            <PropertySection
              id={section().group}
              title={t(APP_HOTKEY_GROUP_I18N[section().group])}
              note={
                section().group === 'browser' ? t('settings.keybindings.browserNote') : undefined
              }
            >
              <PropertyGroup label={t(APP_HOTKEY_GROUP_I18N[section().group])}>
                <For each={section().items} keyed={(item) => item.appHotkey.id}>
                  {(item) => ShortcutRow(() => item())}
                </For>
              </PropertyGroup>
            </PropertySection>
          )}
        </For>
        <Show when={query().trim() === ''}>
          <PropertySection id="keybindings-reset" title={t('settings.keybindings.defaults')}>
            <PropertyGroup label={t('settings.keybindings.defaults')}>
              <PropertyRow
                label={t('settings.keybindings.resetAll')}
                description={
                  <span role="status">
                    {changed() === 0
                      ? t('settings.keybindings.resetNone')
                      : t('settings.keybindings.resetCount', { count: changed() })}
                  </span>
                }
                leading={<PropertyIcon glyph={RotateCcw} />}
              >
                <HoldToConfirmButton
                  variant="secondary"
                  label={t('settings.hold.reset')}
                  ariaLabel={`${t('settings.hold.reset')}: ${t('settings.keybindings.resetAll')}`}
                  holdingLabel={t('settings.hold.holding')}
                  confirmedLabel={t('settings.hold.done')}
                  resetAfterMs={1200}
                  disabled={locked() || changed() === 0}
                  onConfirm={() => {
                    recorder.cancelRecording();
                    setClash(null);
                    custom.resetCustomHotkeys();
                  }}
                />
              </PropertyRow>
            </PropertyGroup>
          </PropertySection>
        </Show>
      </PropertyPage>
    </div>
  );

  function ShortcutRow(item: () => ReturnType<typeof list>[number]): JSX.Element {
    const id = (): UsagiiHotkeyId => item().appHotkey.id as UsagiiHotkeyId;
    const chords = (): string[] => chordsOf(item().appHotkey.hotkey);
    const recording = (): boolean => recordingId() === id();
    const rowClash = (): Clash | null => {
      const current = clash();
      return current?.id === id() ? current : null;
    };
    const resetText = (): string =>
      t('settings.keybindings.resetTo', {
        keys: listOf(
          'disjunction',
          chordsOf(item().appHotkey.defaultHotkey as AppHotkey['hotkey']),
        ),
      });
    const reset = (): void => {
      const target = id();
      const primary = primaryBinding(item().appHotkey);
      if (primary === null) custom.resetCustomHotkey(target);
      else tryApply(target, primary, undefined, () => custom.resetCustomHotkey(target));
    };
    return (
      <PropertyRow
        label={labelOf(id())}
        settingId={`keybindings.${id()}`}
        leading={<PropertyIcon glyph={GLYPHS[id()]} />}
        description={
          <span role="status">
            <Show
              when={rowClash()}
              fallback={t(
                recording() ? 'settings.keybindings.recordHint' : APP_HOTKEY_DESCRIPTION_I18N[id()],
              )}
            >
              {(current) => (
                <span class="ura-keybindings-clash">
                  {t('settings.keybindings.conflict', {
                    keys: current().keys,
                    name: listOf('conjunction', current().others.map(labelOf)),
                  })}
                </span>
              )}
            </Show>
          </span>
        }
      >
        <Show
          when={rowClash()}
          fallback={
            <>
              <Show when={item().isCustom && !recording()}>
                <button
                  type="button"
                  class="ura-prop-reset-btn"
                  aria-label={`${resetText()}: ${labelOf(id())}`}
                  data-tooltip={resetText()}
                  disabled={locked()}
                  onClick={reset}
                >
                  <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
                </button>
              </Show>
              <button
                type="button"
                class="ura-keys-button"
                data-recording={recording() ? 'true' : undefined}
                data-unset={chords().length === 0 ? 'true' : undefined}
                disabled={locked()}
                aria-label={
                  recording()
                    ? t('settings.keybindings.recordingFor', { name: labelOf(id()) })
                    : t('settings.keybindings.change', {
                        name: labelOf(id()),
                        keys: listOf('disjunction', chords()) || t('settings.keybindings.unbound'),
                      })
                }
                onClick={() => toggleRecording(id())}
                onBlur={() => {
                  if (recording()) recorder.cancelRecording();
                }}
              >
                <Show when={chords().length === 0 && !recording()}>
                  <DashedOutline />
                </Show>
                <Show
                  when={!recording()}
                  fallback={<span>{t('settings.keybindings.recording')}</span>}
                >
                  <Show
                    when={chords().length > 0}
                    fallback={<span>{t('settings.keybindings.unbound')}</span>}
                  >
                    <For each={chords()}>
                      {(chord, index) => (
                        <>
                          <Show when={index() > 0}>
                            <span class="ura-key-or">{t('settings.keybindings.or')}</span>
                          </Show>
                          <For each={splitKeys(chord)}>
                            {(key) => <kbd class="ura-key">{key}</kbd>}
                          </For>
                        </>
                      )}
                    </For>
                  </Show>
                </Show>
              </button>
            </>
          }
        >
          {(current) => (
            <>
              <Button variant="ghost" onClick={() => setClash(null)}>
                {t('settings.keybindings.cancel')}
              </Button>
              <Button variant="secondary" onClick={() => replace(current())}>
                {t('settings.keybindings.replace')}
              </Button>
            </>
          )}
        </Show>
      </PropertyRow>
    );
  }
}
