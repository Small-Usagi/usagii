import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Badge } from '../components/primitives';
import { PrimitiveErrorNote } from '../components/primitives/shared';
import { translate } from '../i18n/catalog';
import type { SupportedLocale } from '../i18n/types';
import type { HotkeySettingsStore } from '../lib/hotkey-settings';
import { Button } from '../primitives/controls';
import { PropertyGroup, PropertyRow } from '../primitives/form';
import {
  type AppHotkey,
  createAppHotkeyList,
  createFormatForDisplay,
  createHotkeyRecorder,
  useCustomHotkeys,
} from '../primitives/hotkeys';
import {
  APP_HOTKEY_GROUP_I18N,
  APP_HOTKEY_GROUP_ORDER,
  APP_HOTKEY_I18N,
  type AppHotkeyGroupId,
  type UsagiiHotkeyId,
} from '../registries/appHotkeys';

export interface KeybindingsSettingsPanelProps {
  readonly store: HotkeySettingsStore;
  readonly locale: SupportedLocale;
}

/**
 * Settings › Keybindings panel.
 * - Lists every canonical shortcut from `appHotkeys` grouped by `APP_HOTKEY_GROUP_ORDER`,
 *   with `data-setting-id="keybindings.<id>"` on each row for SettingsRegistry search.
 * - Supports live shortcut recording (`createHotkeyRecorder`), live conflict rejection
 *   (`findConflicts`), unbinding, per-row reset, and Reset All Defaults.
 * - Persists overrides strictly through `HotkeySettingsStore` (SQLite `hotkeys.settings.*`,
 *   never `localStorage`) via `<HotkeysProvider onCustomHotkeysChange={...} />`.
 */
export function KeybindingsSettingsPanel(props: KeybindingsSettingsPanelProps): JSX.Element {
  const t = (
    key: Parameters<typeof translate>[1],
    params?: Parameters<typeof translate>[2],
  ): string => translate(props.locale, key, params);

  const list = createAppHotkeyList();
  const custom = useCustomHotkeys();
  const formatForDisplay = createFormatForDisplay();

  const [recordingId, setRecordingId] = createSignal<UsagiiHotkeyId | null>(null);
  const [conflictMessage, setConflictMessage] = createSignal<string | null>(null);

  const labelForId = (id: string): string => {
    const key = APP_HOTKEY_I18N[id as UsagiiHotkeyId];
    return key ? t(key) : id;
  };

  const recorder = createHotkeyRecorder({
    onRecord: (hotkey, context) => {
      const targetId = recordingId();
      if (!targetId) return;
      const conflicts = custom.findConflicts(targetId, hotkey, context);
      if (conflicts.length > 0) {
        const first = conflicts[0];
        setConflictMessage(
          t('settings.keybindings.conflict', { name: first ? labelForId(first.id) : '' }),
        );
        return;
      }
      setConflictMessage(null);
      custom.setCustomHotkey(targetId, hotkey, context);
      setRecordingId(null);
    },
    onCancel: () => {
      setRecordingId(null);
      setConflictMessage(null);
    },
  });

  const startRecording = (id: UsagiiHotkeyId): void => {
    setConflictMessage(null);
    setRecordingId(id);
    recorder.startRecording();
  };

  const cancelRecording = (): void => {
    recorder.cancelRecording();
    setRecordingId(null);
    setConflictMessage(null);
  };

  const formatBinding = (entry: AppHotkey): string => {
    if (entry.hotkey === null) return t('settings.keybindings.unbound');
    return formatForDisplay(entry.hotkey);
  };

  const hasCustomOverrides = createMemo(() => Object.keys(custom.customHotkeys()).length > 0);
  const hydrated = (): boolean => props.store.hydrated();

  const groupedRows = createMemo(() => {
    const items = list();
    const byGroup = new Map<AppHotkeyGroupId, typeof items>();
    for (const group of APP_HOTKEY_GROUP_ORDER) {
      byGroup.set(group, []);
    }
    for (const item of items) {
      const group = (item.appHotkey.meta?.group as AppHotkeyGroupId | undefined) ?? 'navigation';
      const bucket = byGroup.get(group);
      if (bucket) bucket.push(item);
    }
    return APP_HOTKEY_GROUP_ORDER.map((group) => ({
      group,
      items: byGroup.get(group) ?? [],
    })).filter((entry) => entry.items.length > 0);
  });

  return (
    <div class="flex flex-col gap-4" data-keybindings-settings="true">
      <div class="flex items-center justify-between gap-3">
        <p class="m-0 text-caption text-fg-secondary">{t('settings.description.keybindings')}</p>
        <Button
          variant="secondary"
          size="sm"
          disabled={!hydrated() || !hasCustomOverrides()}
          onClick={() => {
            cancelRecording();
            custom.resetCustomHotkeys();
          }}
        >
          {t('settings.keybindings.resetAll')}
        </Button>
      </div>

      <Show when={conflictMessage()}>{(msg) => <PrimitiveErrorNote message={msg()} />}</Show>

      <Show when={props.store.lastError()}>
        <PrimitiveErrorNote message={t('settings.keybindings.saveFailed')} />
      </Show>

      <For each={groupedRows()}>
        {(section) => (
          <PropertyGroup label={t(APP_HOTKEY_GROUP_I18N[section.group])}>
            <For each={section.items}>
              {(item) => {
                const id = () => item.appHotkey.id as UsagiiHotkeyId;
                const isRecordingThis = (): boolean =>
                  recorder.isRecording() && recordingId() === id();
                return (
                  <PropertyRow settingId={`keybindings.${id()}`} label={labelForId(id())}>
                    <div class="flex items-center gap-2">
                      <Badge tone={isRecordingThis() ? 'accent' : 'neutral'}>
                        <span class="font-code">
                          {isRecordingThis()
                            ? t('settings.keybindings.recording')
                            : formatBinding(item.appHotkey)}
                        </span>
                      </Badge>
                      <Show
                        when={isRecordingThis()}
                        fallback={
                          <>
                            <Button
                              variant="secondary"
                              size="xs"
                              disabled={!hydrated()}
                              onClick={() => startRecording(id())}
                            >
                              {t('settings.keybindings.record')}
                            </Button>
                            <Show when={item.appHotkey.hotkey !== null}>
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={!hydrated()}
                                onClick={() => {
                                  setConflictMessage(null);
                                  custom.setCustomHotkey(id(), null);
                                }}
                              >
                                {t('settings.keybindings.clear')}
                              </Button>
                            </Show>
                            <Show when={item.isCustom}>
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={!hydrated()}
                                onClick={() => {
                                  const defaultBinding = item.appHotkey.defaultHotkey;
                                  const resolvedDefault =
                                    typeof defaultBinding === 'string' ||
                                    Array.isArray(defaultBinding)
                                      ? defaultBinding
                                      : defaultBinding &&
                                          typeof defaultBinding === 'object' &&
                                          'default' in defaultBinding
                                        ? defaultBinding.default
                                        : null;
                                  if (resolvedDefault !== null && resolvedDefault !== undefined) {
                                    const conflicts = custom.findConflicts(id(), resolvedDefault);
                                    if (conflicts.length > 0) {
                                      const first = conflicts[0];
                                      setConflictMessage(
                                        t('settings.keybindings.conflict', {
                                          name: first ? labelForId(first.id) : '',
                                        }),
                                      );
                                      return;
                                    }
                                  }
                                  setConflictMessage(null);
                                  custom.resetCustomHotkey(id());
                                }}
                              >
                                {t('settings.keybindings.reset')}
                              </Button>
                            </Show>
                          </>
                        }
                      >
                        <Button variant="ghost" size="xs" onClick={cancelRecording}>
                          {t('settings.keybindings.cancel')}
                        </Button>
                      </Show>
                    </div>
                  </PropertyRow>
                );
              }}
            </For>
          </PropertyGroup>
        )}
      </For>
    </div>
  );
}
