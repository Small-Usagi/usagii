/**
 * Keybindings redesign mock over the real `appHotkeys` manifest, recorder and conflict check. The keys themselves are
 * the control: click them to record, Backspace to unset, Escape to cancel. A clash is settled in the row it happened in.
 * Overrides live in an in-memory `createHotkeySettings()` store, so nothing persists.
 */
import { createMemo, createSignal, For, flush, Show } from 'solid-js';
import { Button, Input } from '../../components/primitives';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  type AppHotkey,
  createAppHotkeyList,
  createFormatForDisplay,
  createHotkeyRecorder,
  resolveHotkeys,
  useCustomHotkeys,
} from '../../primitives/hotkeys';
import {
  ArrowLeft,
  ArrowRight,
  Brain,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExternalLink,
  FullScreen,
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
  X,
} from '../../primitives/icon';
import {
  APP_HOTKEY_GROUP_ORDER,
  type AppHotkeyGroupId,
  type UsagiiHotkeyId,
} from '../../registries/appHotkeys';
import { AnchorTabs } from './AnchorTabs';
import { ResetSection } from './ResetSection';
import { type RowGlyph, rowIcon } from './row-icon';

const GROUPS: Record<AppHotkeyGroupId, { label: string; note?: string }> = {
  navigation: { label: 'Navigation' },
  layout: { label: 'Workspace' },
  threads: { label: 'Sessions' },
  composer: { label: 'Composer' },
  browser: { label: 'Browser', note: 'These only work while a browser pane is showing.' },
};

const COPY: Record<UsagiiHotkeyId, { label: string; description: string; glyph: RowGlyph }> = {
  'palette.toggle': {
    label: 'Command palette',
    description: 'Search every action from one box.',
    glyph: Search,
  },
  'settings.open': {
    label: 'Open settings',
    description: 'Opens this window.',
    glyph: Settings,
  },
  'layout.toggleSidebar': {
    label: 'Toggle sidebar',
    description: 'Show or hide the session list.',
    glyph: PanelLeft,
  },
  'layout.toggleTerminal': {
    label: 'Toggle terminal',
    description: 'Show or hide the terminal under the chat.',
    glyph: SquareTerminal,
  },
  'layout.toggleInspector': {
    label: 'Toggle side panes',
    description: 'Hide the side panes without closing them, or bring them back.',
    glyph: PanelRight,
  },
  'layout.toggleSplit': {
    label: 'Toggle split view',
    description: 'Open or close the split beside the chat.',
    glyph: Columns2,
  },
  'layout.toggleSplitExpand': {
    label: 'Expand split view',
    description: 'Give an open split more of the window, or restore it.',
    glyph: FullScreen,
  },
  'detached.closeTab': {
    label: 'Close detached tab',
    description: 'Closes the tab in a window you pulled out.',
    glyph: ExternalLink,
  },
  'thread.new': {
    label: 'New session',
    description: 'Start a fresh chat.',
    glyph: SquarePen,
  },
  'composer.effort': {
    label: 'Reasoning effort',
    description: 'Opens the effort menu. Press again to step to the next level.',
    glyph: Brain,
  },
  'browser.newTab': { label: 'New tab', description: 'Open an empty tab.', glyph: Plus },
  'browser.reopenTab': {
    label: 'Reopen closed tab',
    description: 'Bring back the tab you closed last.',
    glyph: History,
  },
  'browser.closeTab': { label: 'Close tab', description: 'Close the current tab.', glyph: X },
  'browser.focusAddress': {
    label: 'Focus address bar',
    description: 'Jump to the address bar to type a URL.',
    glyph: Globe,
  },
  'browser.find': {
    label: 'Find in page',
    description: 'Search the text on the page.',
    glyph: Search,
  },
  'browser.reload': { label: 'Reload', description: 'Load the page again.', glyph: RotateCw },
  'browser.hardReload': {
    label: 'Hard reload',
    description: 'Load the page again without its cached files.',
    glyph: RefreshCw,
  },
  'browser.nextTab': {
    label: 'Next tab',
    description: 'Switch to the tab on the right.',
    glyph: ChevronRight,
  },
  'browser.prevTab': {
    label: 'Previous tab',
    description: 'Switch to the tab on the left.',
    glyph: ChevronLeft,
  },
  'browser.back': {
    label: 'Back',
    description: 'Go back one page.',
    glyph: ArrowLeft,
  },
  'browser.forward': {
    label: 'Forward',
    description: 'Go forward one page.',
    glyph: ArrowRight,
  },
  'browser.stopOrCloseFind': {
    label: 'Stop or close find',
    description: 'Stop a loading page. Otherwise, close the find bar.',
    glyph: Square,
  },
};

const sectionId = (id: string) => `sm-keys-${id}`;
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

export function KeybindingsPage() {
  const list = createAppHotkeyList();
  const custom = useCustomHotkeys();
  const format = createFormatForDisplay();
  const [recordingId, setRecordingId] = createSignal<UsagiiHotkeyId | null>(null);
  const [clash, setClash] = createSignal<Clash | null>(null);
  const [query, setQuery] = createSignal('');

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
  ) => {
    const others = custom.findConflicts(id, binding, context);
    if (others.length === 0) {
      setClash(null);
      apply();
      return;
    }
    setClash({
      id,
      others: others.map((other) => other.id as UsagiiHotkeyId),
      keys: chordsOf(binding as AppHotkey['hotkey']).join(' or '),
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

  const toggleRecording = (id: UsagiiHotkeyId) => {
    const same = recordingId() === id;
    recorder.cancelRecording();
    setClash(null);
    if (same) return;
    setRecordingId(id);
    recorder.startRecording();
  };

  const replace = (current: Clash) => {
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
      const copy = COPY[item.appHotkey.id as UsagiiHotkeyId];
      const text = [copy.label, copy.description, ...chordsOf(item.appHotkey.hotkey)].join('\n');
      return text.toLowerCase().includes(needle);
    });
    return APP_HOTKEY_GROUP_ORDER.map((group) => ({
      group,
      items: rows.filter((item) => item.appHotkey.meta?.group === group),
    })).filter((section) => section.items.length > 0);
  });

  return (
    <div class="sm-appearance">
      <AnchorTabs
        ariaLabel="Keybinding sections"
        tabs={APP_HOTKEY_GROUP_ORDER.map((group) => ({ id: group, label: GROUPS[group].label }))}
        sectionId={sectionId}
        // A section may be filtered away; bring everything back before jumping to it.
        onSelect={() => {
          setQuery('');
          flush();
        }}
        trailing={
          <div class="sm-kb-tools">
            <Input
              label="Search shortcuts"
              hideLabel
              type="text"
              clearable
              autocomplete="off"
              spellcheck={false}
              placeholder="Search names or keys"
              value={query()}
              onInput={setQuery}
            />
          </div>
        }
      />
      <div class="sm-sections sm-sections-single">
        <Show when={sections().length === 0}>
          <p class="sm-kb-empty" role="status">
            No shortcut matches "{query()}".
          </p>
        </Show>
        <For each={sections()} keyed={(section) => section.group}>
          {(section) => (
            <section
              id={sectionId(section().group)}
              class="sm-section"
              aria-labelledby={`sm-h-keys-${section().group}`}
            >
              <div class="sm-section-head">
                <h3 id={`sm-h-keys-${section().group}`} class="sm-section-title">
                  {GROUPS[section().group].label}
                </h3>
                <Show when={GROUPS[section().group].note}>
                  {(note) => <p class="sm-section-note">{note()}</p>}
                </Show>
              </div>
              <PropertyGroup label={GROUPS[section().group].label}>
                <For each={section().items} keyed={(item) => item.appHotkey.id}>
                  {(item) => (
                    <ShortcutRow
                      id={item().appHotkey.id as UsagiiHotkeyId}
                      chords={chordsOf(item().appHotkey.hotkey)}
                      defaults={chordsOf(item().appHotkey.defaultHotkey as AppHotkey['hotkey'])}
                      isCustom={item().isCustom}
                      recording={recordingId() === item().appHotkey.id}
                      clash={clash()?.id === item().appHotkey.id ? clash() : null}
                      onToggleRecording={() =>
                        toggleRecording(item().appHotkey.id as UsagiiHotkeyId)
                      }
                      onBlur={() => recorder.cancelRecording()}
                      onReset={() => {
                        const id = item().appHotkey.id as UsagiiHotkeyId;
                        const primary = primaryBinding(item().appHotkey);
                        if (primary === null) custom.resetCustomHotkey(id);
                        else tryApply(id, primary, undefined, () => custom.resetCustomHotkey(id));
                      }}
                      onReplace={replace}
                      onKeep={() => setClash(null)}
                    />
                  )}
                </For>
              </PropertyGroup>
            </section>
          )}
        </For>
        <Show when={query().trim() === ''}>
          <ResetSection
            id="keybindings"
            label="Reset all shortcuts"
            description={
              changed() === 0
                ? 'Every shortcut is at its default.'
                : changed() === 1
                  ? "You've changed 1 shortcut."
                  : `You've changed ${changed()} shortcuts.`
            }
            ariaLabel="Hold to reset all shortcuts to their defaults"
            disabled={changed() === 0}
            onConfirm={() => {
              recorder.cancelRecording();
              setClash(null);
              custom.resetCustomHotkeys();
            }}
          />
        </Show>
      </div>
    </div>
  );
}

function ShortcutRow(props: {
  readonly id: UsagiiHotkeyId;
  readonly chords: readonly string[];
  readonly defaults: readonly string[];
  readonly isCustom: boolean;
  readonly recording: boolean;
  readonly clash: Clash | null;
  readonly onToggleRecording: () => void;
  readonly onBlur: () => void;
  readonly onReset: () => void;
  readonly onReplace: (clash: Clash) => void;
  readonly onKeep: () => void;
}) {
  const copy = () => COPY[props.id];
  const current = () => props.chords.join(' or ') || 'not set';
  const resetText = () => `Reset to ${props.defaults.join(' or ')}`;

  return (
    <PropertyRow
      label={copy().label}
      settingId={`keybindings.${props.id}`}
      leading={rowIcon(copy().glyph)}
      description={
        <span role="status">
          <Show
            when={props.clash}
            fallback={
              props.recording ? 'Backspace to unset, Escape to cancel.' : copy().description
            }
          >
            {(clash) => (
              <span class="sm-kb-clash">
                {clash().keys} is already used by{' '}
                {clash()
                  .others.map((id) => COPY[id].label)
                  .join(' and ')}
                .
              </span>
            )}
          </Show>
        </span>
      }
    >
      <Show
        when={props.clash}
        fallback={
          <>
            <Show when={props.isCustom && !props.recording}>
              <button
                type="button"
                class="ura-prop-reset-btn"
                aria-label={`${resetText()}: ${copy().label}`}
                data-tooltip={resetText()}
                onClick={() => props.onReset()}
              >
                <RotateCcw class="ura-prop-reset-icon stroke-icon" aria-hidden="true" />
              </button>
            </Show>
            <button
              type="button"
              class="sm-kb-keys"
              data-recording={props.recording ? 'true' : undefined}
              data-unset={props.chords.length === 0 ? 'true' : undefined}
              aria-label={
                props.recording
                  ? `Press the new keys for ${copy().label}`
                  : `Change ${copy().label}, now ${current()}`
              }
              onClick={() => props.onToggleRecording()}
              onBlur={() => {
                if (props.recording) props.onBlur();
              }}
            >
              <Show when={!props.recording} fallback={<span>Press keys…</span>}>
                <Show when={props.chords.length > 0} fallback={<span>Not set</span>}>
                  <For each={props.chords}>
                    {(chord, index) => (
                      <>
                        <Show when={index() > 0}>
                          <span class="sm-kb-or">or</span>
                        </Show>
                        <For each={splitKeys(chord)}>
                          {(key) => <kbd class="sm-kb-key">{key}</kbd>}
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
        {(clash) => (
          <>
            <Button variant="ghost" onClick={() => props.onKeep()}>
              Cancel
            </Button>
            <Button variant="secondary" onClick={() => props.onReplace(clash())}>
              Use here instead
            </Button>
          </>
        )}
      </Show>
    </PropertyRow>
  );
}
