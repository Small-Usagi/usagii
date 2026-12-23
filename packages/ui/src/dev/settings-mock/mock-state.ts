/**
 * Dev-only state for the Settings redesign mock (`?dev=settings`). Mirrors `AppearanceSettings` and adds the
 * mock-only fields the redesign proposes (increased contrast, a high-contrast switch and an independent code theme),
 * so the mock can be judged before any schema change. Never imported by production code.
 */
import {
  type AppearanceSettings,
  BUILTIN_THEMES,
  type BuiltinThemeId,
  DEFAULT_APPEARANCE_SETTINGS,
} from '@usagii/shared';
import { createStore } from 'solid-js';
import type { SwatchPalette } from '../../primitives/display';

export type ThemeKind = 'light' | 'dark';

/** One entry of the mock theme catalogue: the three built-ins plus palettes standing in for imported themes. */
export interface MockTheme {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly kind: ThemeKind;
  readonly source: 'Built-in' | 'VS Code' | 'Cursor' | 'Local file';
  readonly palette: SwatchPalette;
  /** Built-ins resolve through `[data-mode]` tokens; imported ones paint these eight tokens inline. */
  readonly builtin?: BuiltinThemeId;
}

function builtinPalette(id: BuiltinThemeId): SwatchPalette {
  const t = BUILTIN_THEMES[id];
  return {
    shell: t['--ura-bg-subtle'],
    canvas: t['--ura-bg-canvas'],
    surface: t['--ura-bg-surface'],
    border: t['--ura-border-subtle'],
    fg: t['--ura-fg-primary'],
    fgMuted: t['--ura-fg-muted'],
    accent: t['--ura-accent-solid'],
    accentFg: t['--ura-accent-on-solid'],
  };
}

const p = (
  shell: string,
  canvas: string,
  surface: string,
  border: string,
  fg: string,
  fgMuted: string,
  accent: string,
  accentFg: string,
): SwatchPalette => ({ shell, canvas, surface, border, fg, fgMuted, accent, accentFg });

export const MOCK_THEMES: readonly MockTheme[] = [
  {
    id: 'usagii-warm-light',
    label: 'Warm Light',
    description: 'Warm oat cream + amber',
    kind: 'light',
    source: 'Built-in',
    palette: builtinPalette('usagii-warm-light'),
    builtin: 'usagii-warm-light',
  },
  {
    id: 'mock-paper',
    label: 'Paper',
    description: 'Cool white + ink blue',
    kind: 'light',
    source: 'VS Code',
    palette: p(
      '#E9EDF2',
      '#FBFCFE',
      '#F1F4F8',
      '#D9DFE7',
      '#1C2430',
      '#5A6676',
      '#2F6FEB',
      '#FFFFFF',
    ),
  },
  {
    id: 'mock-dawn',
    label: 'Dawn',
    description: 'Blush linen + rose',
    kind: 'light',
    source: 'Cursor',
    palette: p(
      '#EFE6E4',
      '#FCF8F7',
      '#F6EEEC',
      '#E6D8D5',
      '#2B1F22',
      '#6E5A5E',
      '#C2416B',
      '#FFFFFF',
    ),
  },
  {
    id: 'mock-sage',
    label: 'Sage',
    description: 'Pale sage + forest',
    kind: 'light',
    source: 'Local file',
    palette: p(
      '#E4EBE4',
      '#F9FBF8',
      '#EFF4EE',
      '#D5DFD4',
      '#1D2A1F',
      '#55665A',
      '#2E7D4F',
      '#FFFFFF',
    ),
  },
  {
    id: 'usagii-dark',
    label: 'Dark',
    description: 'Espresso charcoal + soft gold',
    kind: 'dark',
    source: 'Built-in',
    palette: builtinPalette('usagii-dark'),
    builtin: 'usagii-dark',
  },
  {
    id: 'mock-midnight',
    label: 'Midnight',
    description: 'Deep navy + periwinkle',
    kind: 'dark',
    source: 'VS Code',
    palette: p(
      '#0B0F19',
      '#121826',
      '#182033',
      '#273149',
      '#E4E9F5',
      '#97A3BD',
      '#8EA2FF',
      '#0B0F19',
    ),
  },
  {
    id: 'mock-ember',
    label: 'Ember',
    description: 'Charcoal + burnt orange',
    kind: 'dark',
    source: 'Cursor',
    palette: p(
      '#121010',
      '#1A1716',
      '#221E1C',
      '#36302C',
      '#F1E9E4',
      '#A89A92',
      '#F08A4B',
      '#1A1716',
    ),
  },
  {
    id: 'mock-moss',
    label: 'Moss',
    description: 'Night green + lichen',
    kind: 'dark',
    source: 'VS Code',
    palette: p(
      '#0D1210',
      '#131A17',
      '#1A231F',
      '#2A3631',
      '#E3EDE7',
      '#93A69C',
      '#7FD1A3',
      '#0D1210',
    ),
  },
  {
    id: 'mock-plum',
    label: 'Plum',
    description: 'Aubergine + orchid',
    kind: 'dark',
    source: 'Local file',
    palette: p(
      '#120D14',
      '#1A141D',
      '#221A26',
      '#352A3A',
      '#F0E6F3',
      '#A595AB',
      '#D88BEA',
      '#120D14',
    ),
  },
];

export const HIGH_CONTRAST_PALETTE = builtinPalette('high-contrast');

export function themeById(id: string): MockTheme {
  return MOCK_THEMES.find((theme) => theme.id === id) ?? (MOCK_THEMES[0] as MockTheme);
}

export function themesOf(kind: ThemeKind): MockTheme[] {
  return MOCK_THEMES.filter((theme) => theme.kind === kind);
}

/** Mock-only additions on top of the real schema. */
export interface MockExtras {
  readonly increasedContrast: boolean;
  /** The redesign turns the `system | on` override into a switch; `false` keeps following the OS. */
  readonly highContrastOn: boolean;
  readonly codeLightSlot: string;
  readonly codeDarkSlot: string;
  /** Start with Windows, hidden in the tray (no window). Needs an autostart entry; nothing in `src-tauri` does this yet. */
  readonly openAtStartup: boolean;
  /** Closing the window hides it. The tray icon exists; today the close button still quits. */
  readonly closeToTray: boolean;
}

/** The schema's four fonts plus device fonts the redesign proposes; the mock keeps the id as a free string. */
export type MockSettings = Omit<AppearanceSettings, 'interfaceFont'> &
  MockExtras & { readonly interfaceFont: string };

/** URL seeds for reviewing states directly, e.g. `?dev=settings&mode=light&hc=1&ic=1&gallery=app`. */
export const MOCK_PARAMS = new URLSearchParams(
  typeof window === 'undefined' ? '' : window.location.search,
);

export function createMockSettings() {
  const seedMode = MOCK_PARAMS.get('mode');
  const defaults = (): MockSettings => ({
    ...DEFAULT_APPEARANCE_SETTINGS,
    mode: seedMode === 'light' || seedMode === 'dark' ? seedMode : 'system',
    alloStylisticSets: [...DEFAULT_APPEARANCE_SETTINGS.alloStylisticSets],
    increasedContrast: MOCK_PARAMS.get('ic') === '1',
    highContrastOn: MOCK_PARAMS.get('hc') === '1',
    codeLightSlot: 'usagii-warm-light',
    codeDarkSlot: 'mock-midnight',
    openAtStartup: false,
    closeToTray: false,
  });
  const [state, setState] = createStore<MockSettings>(defaults());
  const set = <K extends keyof MockSettings>(key: K, value: MockSettings[K]) =>
    setState((draft) => {
      (draft as MockSettings)[key] = value;
    });
  const reset = () =>
    setState((draft) => {
      Object.assign(draft, defaults());
    });
  return { state, set, reset };
}

export type MockSettingsApi = ReturnType<typeof createMockSettings>;

/** One interface font choice: bundled with Usagii (in the schema today) or found on this device (proposed). */
export interface MockFont {
  readonly id: string;
  readonly label: string;
  readonly group: 'Installed with Usagii' | 'On this device';
  readonly stack: string;
}

export const MOCK_FONTS: readonly MockFont[] = [
  {
    id: 'allo',
    label: 'Custom (Allo)',
    group: 'Installed with Usagii',
    stack: 'var(--ura-font-ui)',
  },
  {
    id: 'inter',
    label: 'Inter',
    group: 'Installed with Usagii',
    stack: "'Inter', var(--ura-font-ui)",
  },
  {
    id: 'system',
    label: 'System UI',
    group: 'Installed with Usagii',
    stack: 'system-ui, sans-serif',
  },
  {
    id: 'segoe',
    label: 'Segoe UI Variable',
    group: 'Installed with Usagii',
    stack: "'Segoe UI Variable Text', 'Segoe UI', sans-serif",
  },
  { id: 'device:aptos', label: 'Aptos', group: 'On this device', stack: "'Aptos', sans-serif" },
  {
    id: 'device:bahnschrift',
    label: 'Bahnschrift',
    group: 'On this device',
    stack: "'Bahnschrift', sans-serif",
  },
  {
    id: 'device:calibri',
    label: 'Calibri',
    group: 'On this device',
    stack: "'Calibri', sans-serif",
  },
  {
    id: 'device:candara',
    label: 'Candara',
    group: 'On this device',
    stack: "'Candara', sans-serif",
  },
  { id: 'device:corbel', label: 'Corbel', group: 'On this device', stack: "'Corbel', sans-serif" },
  { id: 'device:georgia', label: 'Georgia', group: 'On this device', stack: "'Georgia', serif" },
  { id: 'device:tahoma', label: 'Tahoma', group: 'On this device', stack: "'Tahoma', sans-serif" },
  {
    id: 'device:verdana',
    label: 'Verdana',
    group: 'On this device',
    stack: "'Verdana', sans-serif",
  },
];

export function fontById(id: string): MockFont {
  return MOCK_FONTS.find((font) => font.id === id) ?? (MOCK_FONTS[0] as MockFont);
}

export const CODE_FONT_STACK: Record<AppearanceSettings['codeFont'], string> = {
  'jetbrains-mono': "'JetBrains Mono', ui-monospace, monospace",
  'cascadia-code': "'Cascadia Code', ui-monospace, monospace",
  consolas: 'Consolas, ui-monospace, monospace',
};
