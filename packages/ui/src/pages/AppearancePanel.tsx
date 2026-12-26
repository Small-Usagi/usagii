import type { JSX } from '@solidjs/web';
import {
  type AlloStylisticSet,
  type AppearanceSettings,
  BUILTIN_THEMES,
  type BuiltinThemeId,
  builtinThemeForSlot,
  DEFAULT_APPEARANCE_SETTINGS,
  type ThemeSlotKind,
  type ThemeSnapshot,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import type { CatalogKey } from '../i18n/types';
import { useAppRpc } from '../lib/app-rpc';
import type { AppearanceSession, SlotTarget, ThemeScanEntry } from '../lib/appearance-session';
import type { FilePickerFn } from '../lib/file-picker';
import { ChoiceCardGrid, type ChoiceCardItem, NumberStepper } from '../primitives/controls';
import { Button } from '../primitives/controls/Button';
import { SegmentedControl } from '../primitives/controls/SegmentedControl';
import { Select } from '../primitives/controls/Select';
import { Switch } from '../primitives/controls/Switch';
import { type SwatchPalette, ThemeSwatchPreview } from '../primitives/display';
import { Badge } from '../primitives/display/Badge';
import {
  PropertyGroup,
  PropertyIcon,
  PropertyPage,
  PropertyRow,
  PropertySection,
} from '../primitives/form';
import {
  ALargeSmall,
  ChevronRight,
  CursorPointer,
  ExpandParagraph,
  Eye,
  FitToScreen,
  LaptopProgramming,
  Moon,
  Palette,
  SlidersHorizontal,
  SquareTerminal,
  Sun,
  TextBold,
  TextSmallcaps,
  Transparency,
  Type,
  Zap,
} from '../primitives/icon';
import { Collapse } from '../primitives/motion';
import { Tooltip } from '../primitives/overlay/Tooltip';
import { usePrimitiveTranslate } from '../primitives/shared';
import { useIndexSubpage } from '../primitives/tabs';
import type { ResolvedAppearance } from '../theme/media-queries';
import { AppearanceLoadError, AppearanceToggle } from './AppearanceControls';
import { AppearancePreview } from './AppearancePreview';
import { type AppearanceFields, createAppearanceFields } from './appearance-fields';
import { themePalette } from './appearance-palette';

/** Props for {@link AppearancePanel}; all ports are injected so tests and the shell share one session. */
export interface AppearancePanelProps {
  readonly session: AppearanceSession;
  readonly resolved: ResolvedAppearance;
  readonly pickFile: FilePickerFn;
}

/** Allo's character options, in the order the settings list them. */
const ALLO_STYLISTIC_SETS: readonly AlloStylisticSet[] = ['ss01', 'ss02', 'ss03', 'ss05'];

/** Allo's roundness as three named steps; a stored value in between shows the nearest one until a step is picked. */
const ROUNDNESS_STEPS = [
  { id: 'sharp', value: 0 },
  { id: 'friendly', value: 50 },
  { id: 'round', value: DEFAULT_APPEARANCE_SETTINGS.alloRoundness },
] as const;
type RoundnessStep = (typeof ROUNDNESS_STEPS)[number];

const nearestRoundness = (value: number): RoundnessStep['id'] =>
  ROUNDNESS_STEPS.reduce<RoundnessStep>(
    (best, step) => (Math.abs(step.value - value) < Math.abs(best.value - value) ? step : best),
    ROUNDNESS_STEPS[2],
  ).id;

const BUILTIN_KEYS: Record<BuiltinThemeId, CatalogKey> = {
  'usagii-warm-light': 'appearance.builtin.warmLight',
  'usagii-dark': 'appearance.builtin.dark',
  'high-contrast': 'appearance.builtin.highContrast',
};

const BUILTIN_DESCRIPTION_KEYS: Record<BuiltinThemeId, CatalogKey> = {
  'usagii-warm-light': 'appearance.builtin.warmLight.description',
  'usagii-dark': 'appearance.builtin.dark.description',
  'high-contrast': 'appearance.builtin.highContrast.description',
};

const SOURCE_KEYS: Record<ThemeSnapshot['sourceApp'], CatalogKey> = {
  vscode: 'appearance.sourceApp.vscode',
  'vscode-insiders': 'appearance.sourceApp.vscodeInsiders',
  cursor: 'appearance.sourceApp.cursor',
  'vscode-oss': 'appearance.sourceApp.vscodeOss',
  file: 'appearance.sourceApp.file',
};

const DISCOVERY_KINDS: Record<ThemeScanEntry['uiTheme'], ThemeSlotKind> = {
  vs: 'light',
  'vs-dark': 'dark',
  'hc-light': 'hc-light',
  'hc-black': 'hc-dark',
};

// Keeps discovery option values disjoint from durable slot theme IDs.
const DISCOVERY_PREFIX = 'discovery:';

const SLOT_KEYS = {
  app: { light: 'lightSlot', dark: 'darkSlot' },
  code: { light: 'codeLightSlot', dark: 'codeDarkSlot' },
} as const;
type GalleryTarget = keyof typeof SLOT_KEYS;

/** The bundled fonts, for telling them from the ones on this computer. */
const isDeviceFont = (font: string): boolean => font.startsWith('device:');

/**
 * Settings › Appearance: theme, text, code, layout and accessibility on one page beside a live preview, with the theme
 * gallery as its sub-page. High contrast (switched on here or by the system) locks the color mode and the themes.
 */
export function AppearancePanel(props: AppearancePanelProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const fields = createAppearanceFields(props.session);
  const { settings, ready, errorFor, save } = fields;
  const rpc = useAppRpc();
  const [browsing, setBrowsing] = createSignal<GalleryTarget | null>(null);
  const [deviceFonts, setDeviceFonts] = createSignal<readonly string[]>([]);
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  // Without the desktop app there is no list; the bundled fonts are always there.
  void rpc.call('appearance.deviceFonts').then(
    ({ fonts }) => {
      if (!closed) setDeviceFonts(fonts);
    },
    () => undefined,
  );
  const announceSubpage = useIndexSubpage();
  createEffect(
    () =>
      browsing() === 'code'
        ? {
            title: t('appearance.codeThemes.title'),
            description: t('appearance.codeThemes.description'),
          }
        : browsing() === 'app'
          ? { title: t('appearance.themes.title'), description: t('appearance.themes.description') }
          : null,
    (subpage) => {
      announceSubpage(subpage ? { ...subpage, onBack: () => setBrowsing(null) } : null);
    },
  );
  onCleanup(() => announceSubpage(null));

  const locked = (): boolean => props.resolved.mode === 'hc';
  const activeBuiltin = (): BuiltinThemeId =>
    builtinThemeForSlot(locked() ? 'hc-light' : props.resolved.underlyingPolarity);
  const activeName = (): string =>
    props.resolved.activeTheme?.label ?? t(BUILTIN_KEYS[activeBuiltin()]);
  const activePalette = (): SwatchPalette =>
    themePalette(props.resolved.activeTheme?.tokens ?? BUILTIN_THEMES[activeBuiltin()]);
  /** The theme code is shown in; the app's own until another one is picked. */
  const code = () => props.resolved.code;
  const codeName = (): string => {
    const own = code();
    if (!own) return activeName();
    return own.activeTheme?.label ?? t(BUILTIN_KEYS[builtinThemeForSlot(own.underlyingPolarity)]);
  };
  const codePalette = (): SwatchPalette => {
    const own = code();
    if (!own) return activePalette();
    return themePalette(
      own.activeTheme?.tokens ?? BUILTIN_THEMES[builtinThemeForSlot(own.underlyingPolarity)],
    );
  };
  const themeCount = (): number =>
    2 +
    props.session
      .state()
      .themes.filter((theme) => theme.slotKind === 'light' || theme.slotKind === 'dark').length;

  const interfaceFonts = createMemo(() => [
    ...(['allo', 'inter', 'system', 'segoe'] as const).map((font) => ({
      value: font as AppearanceSettings['interfaceFont'],
      label: t(`appearance.interfaceFont.${font}`),
      group: t('appearance.interfaceFont.bundled'),
    })),
    // The chosen one stays listed even when it was removed from this computer.
    ...[
      ...new Set([
        ...(isDeviceFont(settings().interfaceFont) ? [settings().interfaceFont.slice(7)] : []),
        ...deviceFonts(),
      ]),
    ]
      .sort((a, b) => a.localeCompare(b))
      .map((family) => ({
        value: `device:${family}` as AppearanceSettings['interfaceFont'],
        label: family,
        group: t('appearance.interfaceFont.device'),
      })),
  ]);
  const codeFonts = createMemo(() => [
    { value: 'jetbrains-mono' as const, label: t('appearance.codeFont.jetbrainsMono') },
    { value: 'cascadia-code' as const, label: t('appearance.codeFont.cascadiaCode') },
    { value: 'consolas' as const, label: t('appearance.codeFont.consolas') },
  ]);
  const labelOf = (options: readonly { value: string; label: string }[], value: string): string =>
    options.find((option) => option.value === value)?.label ?? value;

  /** The numeric settings, all steppers with a way back to the default. */
  const stepper = (
    name: 'interfaceFontSize' | 'chatFontSize' | 'terminalFontSize' | 'spacingDensity',
    glyph: typeof Sun,
    range: { readonly min: number; readonly max: number; readonly step: number; unit: string },
  ) => {
    const label = (): string => t(`appearance.${name}.label`);
    return (
      <PropertyRow
        label={label()}
        description={t(`appearance.${name}.info`)}
        settingId={`appearance.${name}`}
        leading={<PropertyIcon glyph={glyph} />}
      >
        <NumberStepper
          ariaLabel={label()}
          value={settings()[name]}
          min={range.min}
          max={range.max}
          step={range.step}
          unit={range.unit}
          defaultValue={DEFAULT_APPEARANCE_SETTINGS[name]}
          resetLabel={`${t('appearance.resetDefault')}: ${label()}`}
          disabled={!ready()}
          error={errorFor(name)}
          onChange={(value) => save(name, value)}
        />
      </PropertyRow>
    );
  };

  return (
    <div class="flex flex-col text-fg-primary font-ui">
      <AppearanceLoadError session={props.session} />
      <Show
        when={browsing()}
        fallback={
          <PropertyPage
            tabsLabel={t('settings.sectionTabs', { page: t('shell.view.appearance') })}
            tabs={[
              { id: 'theme', label: t('appearance.themeHeading') },
              { id: 'text', label: t('appearance.text.heading') },
              { id: 'code', label: t('appearance.code.heading') },
              { id: 'layout', label: t('appearance.layout.heading') },
              { id: 'a11y', label: t('appearance.a11y.heading') },
            ]}
            aside={
              <AppearancePreview
                settings={settings()}
                themeName={activeName()}
                codeThemeName={codeName()}
                highContrast={locked()}
                interfaceFont={labelOf(interfaceFonts(), settings().interfaceFont)}
                codeFont={labelOf(codeFonts(), settings().codeFont)}
              />
            }
          >
            <PropertySection
              id="theme"
              title={t('appearance.themeHeading')}
              actions={
                <Show when={props.resolved.forcedColors}>
                  <Tooltip content={t('appearance.forcedColorsHelp')}>
                    {(trigger) => (
                      <span
                        role="note"
                        aria-describedby={trigger['aria-describedby']}
                        onMouseEnter={trigger.onMouseEnter}
                        onMouseLeave={trigger.onMouseLeave}
                        onFocusIn={trigger.onFocus}
                        onFocusOut={trigger.onBlur}
                      >
                        <Badge tone="info" interactive>
                          {t('appearance.forcedColorsActive')}
                        </Badge>
                      </span>
                    )}
                  </Tooltip>
                </Show>
              }
            >
              <PropertyGroup label={t('appearance.themeHeading')}>
                <PropertyRow
                  label={t('appearance.mode.label')}
                  description={t(locked() ? 'appearance.locked.info' : 'appearance.mode.info')}
                  settingId="appearance.mode"
                  leading={<PropertyIcon glyph={Sun} />}
                  disabled={locked()}
                >
                  <SegmentedControl
                    ariaLabel={t('appearance.mode.label')}
                    value={settings().mode}
                    options={[
                      { value: 'light', label: t('appearance.mode.light') },
                      { value: 'dark', label: t('appearance.mode.dark') },
                      { value: 'system', label: t('appearance.mode.system') },
                    ]}
                    disabled={!ready() || locked()}
                    error={errorFor('mode')}
                    onChange={(mode) => save('mode', mode)}
                  />
                </PropertyRow>
                <PropertyRow
                  label={t('appearance.theme.label')}
                  description={
                    locked()
                      ? t('appearance.locked.info')
                      : t('appearance.theme.info', { count: themeCount() })
                  }
                  settingId="appearance.theme"
                  leading={<PropertyIcon glyph={Palette} />}
                  disabled={locked()}
                >
                  <ActiveTheme name={activeName()} palette={activePalette()} locked={locked()} />
                  <Button
                    variant="secondary"
                    disabled={locked()}
                    trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                    ariaLabel={t('appearance.browseThemes')}
                    onClick={() => setBrowsing('app')}
                  >
                    {t('appearance.browse')}
                  </Button>
                </PropertyRow>
                <PropertyRow
                  label={t('appearance.increasedContrast.label')}
                  description={t(
                    locked() ? 'appearance.locked.info' : 'appearance.increasedContrast.info',
                  )}
                  settingId="appearance.increasedContrast"
                  leading={<PropertyIcon glyph={SlidersHorizontal} />}
                  disabled={locked()}
                >
                  <Switch
                    ariaLabel={t('appearance.increasedContrast.label')}
                    checked={settings().increasedContrast && !locked()}
                    disabled={!ready() || locked()}
                    error={errorFor('increasedContrast')}
                    onChange={(on) => save('increasedContrast', on)}
                  />
                </PropertyRow>
                <PropertyRow
                  label={t('appearance.highContrast.label')}
                  description={t(
                    locked() && settings().highContrast !== 'on'
                      ? 'appearance.highContrast.bySystem'
                      : 'appearance.highContrast.info',
                  )}
                  settingId="appearance.highContrast"
                  leading={<PropertyIcon glyph={Eye} />}
                >
                  <Switch
                    ariaLabel={t('appearance.highContrast.label')}
                    checked={locked()}
                    disabled={!ready() || (locked() && settings().highContrast !== 'on')}
                    error={errorFor('highContrast')}
                    onChange={(on) => save('highContrast', on ? 'on' : 'system')}
                  />
                </PropertyRow>
              </PropertyGroup>
            </PropertySection>

            <PropertySection id="text" title={t('appearance.text.heading')}>
              <PropertyGroup label={t('appearance.text.heading')}>
                <PropertyRow
                  label={t('appearance.interfaceFont.label')}
                  description={t('appearance.interfaceFont.info')}
                  settingId="appearance.interfaceFont"
                  leading={<PropertyIcon glyph={Type} />}
                >
                  <Select
                    label={t('appearance.interfaceFont.label')}
                    hideLabel
                    value={settings().interfaceFont}
                    options={interfaceFonts()}
                    menuMinWidth={220}
                    search={{
                      placeholder: t('appearance.interfaceFont.search'),
                      emptyLabel: t('appearance.interfaceFont.noMatch'),
                    }}
                    disabled={!ready()}
                    error={errorFor('interfaceFont')}
                    onChange={(font) => save('interfaceFont', font)}
                  />
                </PropertyRow>
                {/* Allo's own options open under the font that owns them, and close when another is picked. */}
                <Collapse open={settings().interfaceFont === 'allo'} fade class="ura-prop-nested">
                  <PropertyRow
                    label={t('appearance.allo.roundness.label')}
                    description={t('appearance.allo.roundness.info')}
                    settingId="appearance.alloRoundness"
                  >
                    <SegmentedControl
                      ariaLabel={t('appearance.allo.roundness.label')}
                      value={nearestRoundness(settings().alloRoundness)}
                      options={ROUNDNESS_STEPS.map((step) => ({
                        value: step.id,
                        label: t(`appearance.allo.roundness.${step.id}`),
                      }))}
                      disabled={!ready()}
                      error={errorFor('alloRoundness')}
                      onChange={(id) => {
                        const step = ROUNDNESS_STEPS.find((entry) => entry.id === id);
                        if (step) save('alloRoundness', step.value);
                      }}
                    />
                  </PropertyRow>
                  <For each={ALLO_STYLISTIC_SETS}>
                    {(set) => (
                      <PropertyRow
                        label={t(`appearance.allo.${set}.label`)}
                        description={t(`appearance.allo.${set}.info`)}
                        settingId={`appearance.allo.${set}`}
                      >
                        <Switch
                          ariaLabel={t(`appearance.allo.${set}.label`)}
                          checked={settings().alloStylisticSets.includes(set)}
                          disabled={!ready()}
                          error={errorFor('alloStylisticSets')}
                          onChange={(on) => {
                            const rest = settings().alloStylisticSets.filter((x) => x !== set);
                            save('alloStylisticSets', on ? [...rest, set] : rest);
                          }}
                        />
                      </PropertyRow>
                    )}
                  </For>
                </Collapse>
                {stepper('interfaceFontSize', ALargeSmall, {
                  min: 80,
                  max: 150,
                  step: 5,
                  unit: '%',
                })}
                {stepper('chatFontSize', TextSmallcaps, { min: 80, max: 150, step: 5, unit: '%' })}
                <PropertyRow
                  label={t('appearance.interfaceFontWeight.label')}
                  description={t('appearance.interfaceFontWeight.info')}
                  settingId="appearance.interfaceFontWeight"
                  leading={<PropertyIcon glyph={TextBold} />}
                >
                  <SegmentedControl
                    ariaLabel={t('appearance.interfaceFontWeight.label')}
                    value={settings().interfaceFontWeight}
                    options={[
                      { value: 'regular', label: t('appearance.interfaceFontWeight.regular') },
                      { value: 'balanced', label: t('appearance.interfaceFontWeight.balanced') },
                      { value: 'strong', label: t('appearance.interfaceFontWeight.strong') },
                    ]}
                    disabled={!ready()}
                    error={errorFor('interfaceFontWeight')}
                    onChange={(weight) => save('interfaceFontWeight', weight)}
                  />
                </PropertyRow>
              </PropertyGroup>
            </PropertySection>

            <PropertySection id="code" title={t('appearance.code.heading')}>
              <PropertyGroup label={t('appearance.code.heading')}>
                <PropertyRow
                  label={t('appearance.codeTheme.label')}
                  description={t(locked() ? 'appearance.locked.info' : 'appearance.codeTheme.info')}
                  settingId="appearance.codeTheme"
                  leading={<PropertyIcon glyph={LaptopProgramming} />}
                  disabled={locked()}
                >
                  <ActiveTheme name={codeName()} palette={codePalette()} locked={locked()} />
                  <Button
                    variant="secondary"
                    disabled={locked()}
                    trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                    ariaLabel={t('appearance.browseCodeThemes')}
                    onClick={() => setBrowsing('code')}
                  >
                    {t('appearance.browse')}
                  </Button>
                </PropertyRow>
                <PropertyRow
                  label={t('appearance.codeFont.label')}
                  description={t('appearance.codeFont.info')}
                  settingId="appearance.codeFont"
                  leading={<PropertyIcon glyph={Type} />}
                >
                  <Select
                    label={t('appearance.codeFont.label')}
                    hideLabel
                    value={settings().codeFont}
                    options={codeFonts()}
                    disabled={!ready()}
                    error={errorFor('codeFont')}
                    onChange={(font) => save('codeFont', font)}
                  />
                </PropertyRow>
                {stepper('terminalFontSize', SquareTerminal, {
                  min: 10,
                  max: 24,
                  step: 1,
                  unit: 'px',
                })}
              </PropertyGroup>
            </PropertySection>

            <PropertySection id="layout" title={t('appearance.layout.heading')}>
              <PropertyGroup label={t('appearance.layout.heading')}>
                <PropertyRow
                  label={t('appearance.chatWidth.label')}
                  description={t('appearance.chatWidth.info')}
                  settingId="appearance.chatWidth"
                  leading={<PropertyIcon glyph={FitToScreen} />}
                >
                  <SegmentedControl
                    ariaLabel={t('appearance.chatWidth.label')}
                    value={settings().chatWidth}
                    options={[
                      { value: 'default', label: t('appearance.chatWidth.default') },
                      { value: 'wider', label: t('appearance.chatWidth.wider') },
                      { value: 'full', label: t('appearance.chatWidth.full') },
                    ]}
                    disabled={!ready()}
                    error={errorFor('chatWidth')}
                    onChange={(width) => save('chatWidth', width)}
                  />
                </PropertyRow>
                {stepper('spacingDensity', ExpandParagraph, {
                  min: 80,
                  max: 120,
                  step: 5,
                  unit: '%',
                })}
              </PropertyGroup>
            </PropertySection>

            <PropertySection id="a11y" title={t('appearance.a11y.heading')}>
              <PropertyGroup label={t('appearance.a11y.heading')}>
                <PropertyRow
                  label={t('appearance.reduceMotion.label')}
                  description={t('appearance.reduceMotion.info')}
                  settingId="appearance.reduceMotion"
                  leading={<PropertyIcon glyph={Zap} />}
                >
                  <SegmentedControl
                    ariaLabel={t('appearance.reduceMotion.label')}
                    value={settings().reduceMotion}
                    options={[
                      { value: 'system', label: t('appearance.reduceMotion.system') },
                      { value: 'on', label: t('appearance.reduceMotion.on') },
                    ]}
                    disabled={!ready()}
                    error={errorFor('reduceMotion')}
                    onChange={(motion) => save('reduceMotion', motion)}
                  />
                </PropertyRow>
                <AppearanceToggle
                  fields={fields}
                  name="reduceTransparency"
                  glyph={Transparency}
                  settingId="appearance.reduceTransparency"
                  label={t('appearance.reduceTransparency.label')}
                  description={t('appearance.reduceTransparency.info')}
                />
                <AppearanceToggle
                  fields={fields}
                  name="buttonRipple"
                  glyph={CursorPointer}
                  settingId="appearance.buttonRipple"
                  label={t('appearance.buttonRipple.label')}
                  description={t('appearance.buttonRipple.info')}
                />
              </PropertyGroup>
            </PropertySection>
          </PropertyPage>
        }
      >
        <ThemeGallery
          target={browsing() ?? 'app'}
          session={props.session}
          fields={fields}
          polarity={props.resolved.underlyingPolarity}
          locked={locked()}
          activeName={browsing() === 'code' ? codeName() : activeName()}
          pickFile={props.pickFile}
        />
      </Show>
    </div>
  );
}

/** The theme on screen now: swatch and name. */
function ActiveTheme(props: {
  readonly name: string;
  readonly palette: SwatchPalette;
  readonly locked: boolean;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <span class="ura-appearance-active">
      <span
        class="ura-appearance-active-swatch"
        aria-hidden="true"
        style={{ '--ura-swatch-a': props.palette.canvas, '--ura-swatch-b': props.palette.accent }}
      />
      <span class="ura-appearance-active-name">{props.name}</span>
      <Show when={props.locked}>
        <span class="ura-appearance-active-locked">{t('appearance.locked')}</span>
      </Show>
    </span>
  );
}

/** Browse themes sub-page, for the app or for code: the light and dark lists, with rescan and import. */
function ThemeGallery(props: {
  readonly target: GalleryTarget;
  readonly session: AppearanceSession;
  readonly fields: AppearanceFields;
  readonly polarity: SlotTarget;
  readonly locked: boolean;
  readonly activeName: string;
  readonly pickFile: FilePickerFn;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  // Opens on the list that is on screen now.
  const [slot, setSlot] = createSignal<SlotTarget>(untrack(() => props.polarity));
  const slotKey = () => SLOT_KEYS[props.target][slot()];
  const [picking, setPicking] = createSignal(false);
  const [pickerFailed, setPickerFailed] = createSignal(false);
  // The card whose save is in flight, so its spinner shows instead of the still-checked one.
  const [pendingId, setPendingId] = createSignal<string | null>(null);
  const ready = (): boolean => props.fields.ready();

  // The corner tag names the theme's origin (Built-in / VS Code / file).
  const swatch = (palette: SwatchPalette | null, tag: string) => () => (
    <ThemeSwatchPreview palette={palette} size="compact" tag={tag} />
  );
  const options = createMemo((): ChoiceCardItem[] => {
    const kind = slot();
    const builtin = builtinThemeForSlot(kind);
    return [
      {
        id: builtin,
        label: t(BUILTIN_KEYS[builtin]),
        description: t(BUILTIN_DESCRIPTION_KEYS[builtin]),
        media: swatch(themePalette(BUILTIN_THEMES[builtin]), t('appearance.builtin.label')),
      },
      ...props.session
        .state()
        .themes.filter((theme) => theme.slotKind === kind)
        .map((theme) => ({
          id: theme.themeId,
          label: theme.label,
          media: swatch(themePalette(theme.tokens), t(SOURCE_KEYS[theme.sourceApp])),
        })),
      ...props.session
        .discoveries()
        .filter((entry) => DISCOVERY_KINDS[entry.uiTheme] === kind)
        .map((entry) => ({
          id: `${DISCOVERY_PREFIX}${entry.id}`,
          label: entry.label,
          badges: [{ label: t('appearance.previewAfterImport'), tone: 'info' as const }],
          media: swatch(null, t(SOURCE_KEYS[entry.sourceApp])),
        })),
    ];
  });
  // Shows the effective fallback without overwriting the persisted ID.
  const value = (): string => {
    // Code without a theme of its own shows the app's.
    const persisted =
      props.fields.settings()[slotKey()] ?? props.fields.settings()[SLOT_KEYS.app[slot()]];
    return options().some((option) => option.id === persisted)
      ? persisted
      : (options()[0]?.id ?? persisted);
  };
  const items = (): ChoiceCardItem[] =>
    options().map((item) =>
      item.id === value() && slot() === props.polarity && !props.locked
        ? { ...item, badges: [{ label: t('appearance.themes.active'), tone: 'success' as const }] }
        : item,
    );

  const choose = (id: string): void => {
    setPendingId(id);
    const target = slot();
    const key = slotKey();
    if (id.startsWith(DISCOVERY_PREFIX)) {
      const entry = props.session
        .discoveries()
        .find((candidate) => `${DISCOVERY_PREFIX}${candidate.id}` === id);
      if (entry === undefined) return;
      props.fields.setField(key);
      void props.session.selectDiscovery(entry, target, key);
      return;
    }
    props.fields.save(key, id as AppearanceSettings['lightSlot']);
  };

  const importFile = async (): Promise<void> => {
    if (picking()) return;
    props.fields.setField('import');
    setPickerFailed(false);
    setPicking(true);
    let path: string | null;
    try {
      path = await props.pickFile(t('appearance.importFile'), t('appearance.pickerFilter'));
    } catch {
      setPickerFailed(true);
      return;
    } finally {
      setPicking(false);
    }
    if (path !== null) await props.session.importFile(path);
  };
  const importError = (): string | undefined => {
    if (pickerFailed()) return t('appearance.error.operationFailed');
    const cause = props.fields.errorFor('import');
    return cause && `${cause} ${t('appearance.unchangedTheme', { theme: props.activeName })}`;
  };

  return (
    <div class="ura-appearance-themes">
      <div class="ura-appearance-toolbar">
        <SegmentedControl
          variant="accent"
          compact
          ariaLabel={t('appearance.themes.listTabs')}
          value={slot()}
          options={[
            {
              value: 'light',
              label: t('appearance.mode.light'),
              icon: () => <Sun class="stroke-icon w-4 h-4" />,
            },
            {
              value: 'dark',
              label: t('appearance.mode.dark'),
              icon: () => <Moon class="stroke-icon w-4 h-4" />,
            },
          ]}
          onChange={setSlot}
        />
        <div class="ura-appearance-toolbar-actions">
          <Button
            variant="secondary"
            disabled={!ready()}
            loading={props.session.busy() === 'scan'}
            loadingLabel={t('appearance.scanning')}
            error={props.fields.errorFor('scan')}
            onClick={() => {
              props.fields.setField('scan');
              void props.session.rescan();
            }}
          >
            {t('appearance.rescan')}
          </Button>
          <Button
            variant="primary"
            disabled={!ready() || picking()}
            loading={props.fields.busyFor('import') && props.session.busy() === 'import'}
            error={importError()}
            onClick={() => void importFile()}
          >
            {t('appearance.importFile')}
          </Button>
        </div>
      </div>
      <Show when={props.target === 'code'}>
        <p class="ura-appearance-note">{t('appearance.codeThemes.note')}</p>
      </Show>
      <Show when={props.target === 'app' && slot() !== props.polarity}>
        <p class="ura-appearance-note">
          {t(slot() === 'light' ? 'appearance.themes.otherLight' : 'appearance.themes.otherDark')}
        </p>
      </Show>
      <ChoiceCardGrid
        ariaLabel={t(
          slot() === 'light' ? 'appearance.lightSlot.label' : 'appearance.darkSlot.label',
        )}
        value={value()}
        items={items()}
        disabled={!ready() || props.locked}
        busyId={props.fields.busyFor(slotKey()) ? (pendingId() ?? value()) : null}
        onChange={choose}
      />
      <Show when={props.fields.errorFor(slotKey())}>
        {(message) => (
          <p role="alert" class="ura-appearance-slot-error">
            {message()}
          </p>
        )}
      </Show>
    </div>
  );
}
