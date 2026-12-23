/**
 * Appearance redesign mock: scroll-spy section tabs over one page (Theme, Text, Code, Layout, Accessibility), grouped
 * property rows on the left and a live preview on the right. Themes live only behind "Browse" (a sub-page),
 * shared by the app theme and the independent code theme. Mock state only; nothing persists.
 */
import type { AlloStylisticSet } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Button, SegmentedControl, Select, Switch } from '../../components/primitives';
import { ChoiceCardGrid, type ChoiceCardItem, NumberStepper } from '../../primitives/controls';
import { ThemeSwatchPreview } from '../../primitives/display';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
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
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { useIndexSubpage } from '../../primitives/tabs';
import { AnchorTabs } from './AnchorTabs';
import { LivePreview, type ResolvedMode } from './LivePreview';
import {
  HIGH_CONTRAST_PALETTE,
  MOCK_FONTS,
  MOCK_PARAMS,
  MOCK_THEMES,
  type MockSettingsApi,
  type ThemeKind,
  themeById,
  themesOf,
} from './mock-state';
import { type RowGlyph, rowIcon } from './row-icon';

type GalleryTarget = 'app' | 'code';

const TABS = [
  { id: 'theme', label: 'Theme' },
  { id: 'text', label: 'Text' },
  { id: 'code', label: 'Code' },
  { id: 'layout', label: 'Layout' },
  { id: 'a11y', label: 'Accessibility' },
] as const;

const sectionId = (id: string) => `ura-set-section-${id}`;

/**
 * Allo roundness as three named steps instead of a 0-100 slider. Round is the app default (85), so a fresh profile
 * shows it selected; a stored in-between value shows the nearest step until one is picked.
 */
const ROUNDNESS_STEPS = [
  { id: 'sharp', label: 'Sharp', value: 0 },
  { id: 'friendly', label: 'Friendly', value: 50 },
  { id: 'round', label: 'Round', value: 85 },
] as const;

type RoundnessStep = (typeof ROUNDNESS_STEPS)[number]['id'];

function roundnessStep(value: number): RoundnessStep {
  let best: (typeof ROUNDNESS_STEPS)[number] = ROUNDNESS_STEPS[2];
  for (const step of ROUNDNESS_STEPS) {
    if (Math.abs(step.value - value) < Math.abs(best.value - value)) best = step;
  }
  return best.id;
}

const ALLO_SETS: readonly { id: AlloStylisticSet; label: string; info: string }[] = [
  { id: 'ss01', label: 'Single-story a', info: 'An a with one bowl, like handwriting.' },
  {
    id: 'ss02',
    label: 'Clearer look-alikes',
    info: 'Serifed I, tailed l, footed 1 and slashed zero, so they never look alike.',
  },
  { id: 'ss03', label: 'Open figures', info: 'Open 4, 6 and 9.' },
  { id: 'ss05', label: 'Round dots', info: 'Dots and commas stay round at any roundness.' },
];

export function AppearancePage(props: {
  readonly api: MockSettingsApi;
  readonly mode: ResolvedMode;
  readonly systemDark: boolean;
}) {
  const s = props.api.state;
  const set = props.api.set;
  const seed = MOCK_PARAMS.get('gallery');
  const [gallery, setGallery] = createSignal<GalleryTarget | null>(
    seed === 'app' || seed === 'code' ? seed : null,
  );
  const announce = useIndexSubpage();

  createEffect(
    () => gallery(),
    (target) => {
      announce(
        target
          ? {
              title: target === 'app' ? 'Browse themes' : 'Code themes',
              description:
                target === 'app'
                  ? 'Pick the light and dark themes. Color mode decides which one is on screen.'
                  : 'Themes for code blocks, diffs and the terminal, chosen apart from the app theme.',
              onBack: () => setGallery(null),
            }
          : null,
      );
    },
  );

  const hcLocked = () => s.highContrastOn;
  const polarity = (): ThemeKind =>
    s.mode === 'system' ? (props.systemDark ? 'dark' : 'light') : s.mode;

  return (
    <Show when={gallery()} fallback={<MainPage />}>
      {(target) => (
        <ThemeGallery target={target()} api={props.api} polarity={polarity()} locked={hcLocked()} />
      )}
    </Show>
  );

  function MainPage() {
    return (
      <div class="ura-set-appearance">
        <AnchorTabs ariaLabel="Appearance sections" tabs={TABS} sectionId={sectionId} />
        <div class="ura-set-columns">
          <div class="ura-set-sections">
            {/* ---------------- Theme ---------------- */}
            <section
              id={sectionId('theme')}
              class="ura-set-section"
              aria-labelledby="ura-set-h-theme"
            >
              <h3 id="ura-set-h-theme" class="ura-set-section-title">
                Theme
              </h3>
              <PropertyGroup label="Theme">
                <PropertyRow
                  label="Color mode"
                  description={
                    hcLocked()
                      ? 'Locked while High contrast is on.'
                      : 'Light, dark, or follow your system.'
                  }
                  settingId="appearance.mode"
                  leading={rowIcon(Sun)}
                  disabled={hcLocked()}
                >
                  <SegmentedControl
                    ariaLabel="Color mode"
                    value={s.mode}
                    disabled={hcLocked()}
                    options={[
                      { value: 'light', label: 'Light' },
                      { value: 'dark', label: 'Dark' },
                      { value: 'system', label: 'System' },
                    ]}
                    onChange={(mode) => set('mode', mode)}
                  />
                </PropertyRow>
                <PropertyRow
                  label="App theme"
                  description={
                    hcLocked()
                      ? 'Locked while High contrast is on.'
                      : `${MOCK_THEMES.length} themes. Preview, apply or import.`
                  }
                  settingId="appearance.theme"
                  leading={rowIcon(Palette)}
                  disabled={hcLocked()}
                >
                  <div class="ura-set-row-actions">
                    <ActiveTheme
                      themeId={polarity() === 'dark' ? s.darkSlot : s.lightSlot}
                      kind={polarity()}
                      hc={hcLocked()}
                    />
                    <Button
                      variant="secondary"
                      disabled={hcLocked()}
                      trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                      ariaLabel="Browse themes"
                      onClick={() => setGallery('app')}
                    >
                      Browse
                    </Button>
                  </div>
                </PropertyRow>
                <PropertyRow
                  label="More contrast"
                  description="Clearer borders and text in your theme."
                  settingId="appearance.increasedContrast"
                  leading={rowIcon(SlidersHorizontal)}
                  disabled={hcLocked()}
                >
                  <Switch
                    ariaLabel="More contrast"
                    checked={s.increasedContrast && !hcLocked()}
                    disabled={hcLocked()}
                    onChange={(on) => set('increasedContrast', on)}
                  />
                </PropertyRow>
                <PropertyRow
                  label="High contrast"
                  description="Pure black and white. Locks color mode and theme."
                  settingId="appearance.highContrast"
                  leading={rowIcon(Eye)}
                >
                  <Switch
                    ariaLabel="High contrast"
                    checked={s.highContrastOn}
                    onChange={(on) => set('highContrastOn', on)}
                  />
                </PropertyRow>
              </PropertyGroup>
            </section>

            {/* ---------------- Text ---------------- */}
            <section
              id={sectionId('text')}
              class="ura-set-section"
              aria-labelledby="ura-set-h-text"
            >
              <h3 id="ura-set-h-text" class="ura-set-section-title">
                Text
              </h3>
              <PropertyGroup label="Text">
                <PropertyRow
                  label="Interface font"
                  description="Menus, labels and buttons."
                  settingId="appearance.interfaceFont"
                  leading={rowIcon(Type)}
                >
                  <Select
                    label="Interface font"
                    hideLabel
                    value={s.interfaceFont}
                    menuMinWidth={220}
                    search={{ placeholder: 'Search fonts', emptyLabel: 'No matching fonts' }}
                    options={MOCK_FONTS.map((font) => ({
                      value: font.id,
                      label: font.label,
                      group: font.group,
                    }))}
                    onChange={(v) => set('interfaceFont', v)}
                  />
                </PropertyRow>
                {/* Allo's own options open right under the font that owns them, and close when another is picked. */}
                <Collapse open={s.interfaceFont === 'allo'} fade class="ura-set-allo-options">
                  <PropertyRow
                    label="Roundness"
                    description="How round the corners of letters are."
                    settingId="appearance.alloRoundness"
                  >
                    <SegmentedControl
                      ariaLabel="Roundness"
                      value={roundnessStep(s.alloRoundness)}
                      options={ROUNDNESS_STEPS.map((step) => ({
                        value: step.id,
                        label: step.label,
                      }))}
                      onChange={(id) =>
                        set(
                          'alloRoundness',
                          ROUNDNESS_STEPS.find((step) => step.id === id)?.value ?? 85,
                        )
                      }
                    />
                  </PropertyRow>
                  <For each={ALLO_SETS}>
                    {(entry) => (
                      <PropertyRow
                        label={entry.label}
                        description={entry.info}
                        settingId={`appearance.allo.${entry.id}`}
                      >
                        <Switch
                          ariaLabel={entry.label}
                          checked={s.alloStylisticSets.includes(entry.id)}
                          onChange={(on) =>
                            set(
                              'alloStylisticSets',
                              on
                                ? [...s.alloStylisticSets, entry.id]
                                : s.alloStylisticSets.filter((x) => x !== entry.id),
                            )
                          }
                        />
                      </PropertyRow>
                    )}
                  </For>
                </Collapse>
                <PropertyRow
                  label="Interface font size"
                  description="Menus, sidebars and settings. Chat has its own size."
                  settingId="appearance.interfaceFontSize"
                  leading={rowIcon(ALargeSmall)}
                >
                  <NumberStepper
                    ariaLabel="Interface font size"
                    value={s.interfaceFontSize}
                    min={80}
                    max={150}
                    step={5}
                    unit="%"
                    defaultValue={100}
                    onChange={(v) => set('interfaceFontSize', v)}
                  />
                </PropertyRow>
                <PropertyRow
                  label="Chat font size"
                  description="Messages and replies in the chat."
                  settingId="appearance.chatFontSize"
                  leading={rowIcon(TextSmallcaps)}
                >
                  <NumberStepper
                    ariaLabel="Chat font size"
                    value={s.chatFontSize}
                    min={80}
                    max={150}
                    step={5}
                    unit="%"
                    defaultValue={100}
                    onChange={(v) => set('chatFontSize', v)}
                  />
                </PropertyRow>
                <PropertyRow
                  label="Font weight"
                  description="How bold labels look on controls, tabs and settings."
                  settingId="appearance.interfaceFontWeight"
                  leading={rowIcon(TextBold)}
                >
                  <SegmentedControl
                    ariaLabel="Font weight"
                    value={s.interfaceFontWeight}
                    options={[
                      { value: 'regular', label: 'Regular' },
                      { value: 'balanced', label: 'Balanced' },
                      { value: 'strong', label: 'Strong' },
                    ]}
                    onChange={(v) => set('interfaceFontWeight', v)}
                  />
                </PropertyRow>
              </PropertyGroup>
            </section>

            {/* ---------------- Code ---------------- */}
            <section
              id={sectionId('code')}
              class="ura-set-section"
              aria-labelledby="ura-set-h-code"
            >
              <h3 id="ura-set-h-code" class="ura-set-section-title">
                Code
              </h3>
              <PropertyGroup label="Code">
                <PropertyRow
                  label="Code theme"
                  description="Code blocks, diffs and the terminal."
                  settingId="appearance.codeTheme"
                  leading={rowIcon(LaptopProgramming)}
                  disabled={hcLocked()}
                >
                  <div class="ura-set-row-actions">
                    <ActiveTheme
                      themeId={polarity() === 'dark' ? s.codeDarkSlot : s.codeLightSlot}
                      kind={polarity()}
                      hc={hcLocked()}
                    />
                    <Button
                      variant="secondary"
                      disabled={hcLocked()}
                      trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                      ariaLabel="Browse code themes"
                      onClick={() => setGallery('code')}
                    >
                      Browse
                    </Button>
                  </div>
                </PropertyRow>
                <PropertyRow
                  label="Code font"
                  description="Used wherever code is shown."
                  settingId="appearance.codeFont"
                  leading={rowIcon(Type)}
                >
                  <Select
                    label="Code font"
                    hideLabel
                    value={s.codeFont}
                    options={[
                      { value: 'jetbrains-mono', label: 'JetBrains Mono' },
                      { value: 'cascadia-code', label: 'Cascadia Code' },
                      { value: 'consolas', label: 'Consolas' },
                    ]}
                    onChange={(v) => set('codeFont', v)}
                  />
                </PropertyRow>
                <PropertyRow
                  label="Terminal font size"
                  description="Text in the terminal only."
                  settingId="appearance.terminalFontSize"
                  leading={rowIcon(SquareTerminal)}
                >
                  <NumberStepper
                    ariaLabel="Terminal font size"
                    value={s.terminalFontSize}
                    min={10}
                    max={24}
                    unit="px"
                    defaultValue={14}
                    onChange={(v) => set('terminalFontSize', v)}
                  />
                </PropertyRow>
              </PropertyGroup>
            </section>

            {/* ---------------- Layout ---------------- */}
            <section
              id={sectionId('layout')}
              class="ura-set-section"
              aria-labelledby="ura-set-h-layout"
            >
              <h3 id="ura-set-h-layout" class="ura-set-section-title">
                Layout
              </h3>
              <PropertyGroup label="Layout">
                <PropertyRow
                  label="Chat width"
                  description="How wide messages can get before they wrap."
                  settingId="appearance.chatWidth"
                  leading={rowIcon(FitToScreen)}
                >
                  <SegmentedControl
                    ariaLabel="Chat width"
                    value={s.chatWidth}
                    options={[
                      { value: 'default', label: 'Default' },
                      { value: 'wider', label: 'Wider' },
                      { value: 'full', label: 'Full' },
                    ]}
                    onChange={(v) => set('chatWidth', v)}
                  />
                </PropertyRow>
                <PropertyRow
                  label="Spacing"
                  description="Room between chat messages and settings rows. Lower fits more."
                  settingId="appearance.spacingDensity"
                  leading={rowIcon(ExpandParagraph)}
                >
                  <NumberStepper
                    ariaLabel="Spacing"
                    value={s.spacingDensity}
                    min={80}
                    max={120}
                    step={5}
                    unit="%"
                    defaultValue={100}
                    onChange={(v) => set('spacingDensity', v)}
                  />
                </PropertyRow>
              </PropertyGroup>
            </section>

            {/* ---------------- Accessibility ---------------- */}
            <section
              id={sectionId('a11y')}
              class="ura-set-section"
              aria-labelledby="ura-set-h-a11y"
            >
              <h3 id="ura-set-h-a11y" class="ura-set-section-title">
                Accessibility
              </h3>
              <PropertyGroup label="Accessibility">
                <PropertyRow
                  label="Reduce motion"
                  description="Cut animations. System follows your device's setting."
                  settingId="appearance.reduceMotion"
                  leading={rowIcon(Zap)}
                >
                  <SegmentedControl
                    ariaLabel="Reduce motion"
                    value={s.reduceMotion}
                    options={[
                      { value: 'system', label: 'System' },
                      { value: 'on', label: 'Always on' },
                    ]}
                    onChange={(v) => set('reduceMotion', v)}
                  />
                </PropertyRow>
                <ToggleRow
                  label="Reduce transparency"
                  glyph={Transparency}
                  description="Solid backgrounds instead of frosted glass."
                  checked={s.reduceTransparency}
                  onChange={(v) => set('reduceTransparency', v)}
                />
                <ToggleRow
                  label="Button ripple"
                  glyph={CursorPointer}
                  description="Show a ring where you click a button."
                  checked={s.buttonRipple}
                  onChange={(v) => set('buttonRipple', v)}
                />
              </PropertyGroup>
            </section>
          </div>

          <LivePreview state={s} mode={props.mode} />
        </div>
      </div>
    );
  }
}

function ToggleRow(props: {
  readonly glyph: RowGlyph;
  readonly label: string;
  readonly description: string;
  readonly checked: boolean;
  readonly onChange: (v: boolean) => void;
}) {
  return (
    <PropertyRow label={props.label} description={props.description} leading={rowIcon(props.glyph)}>
      <Switch ariaLabel={props.label} checked={props.checked} onChange={props.onChange} />
    </PropertyRow>
  );
}

/**
 * The theme on screen now, under the row's actions: swatch, "Warm Light", "Light". Only the active one; switching color
 * mode swaps it. Under High contrast it names the locked built-in instead.
 */
function ActiveTheme(props: {
  readonly themeId: string;
  readonly kind: ThemeKind;
  readonly hc: boolean;
}) {
  const theme = createMemo(() => themeById(props.themeId));
  const palette = () => (props.hc ? HIGH_CONTRAST_PALETTE : theme().palette);
  return (
    <span class="ura-set-active-theme">
      <span
        class="ura-set-active-theme-swatch"
        aria-hidden="true"
        style={{ '--sm-a': palette().canvas, '--sm-b': palette().accent }}
      />
      <span class="ura-set-active-theme-name">{props.hc ? 'High Contrast' : theme().label}</span>
      <Show when={props.hc}>
        <span class="ura-set-active-theme-kind">Locked</span>
      </Show>
    </span>
  );
}
/** Sub-page shared by the app theme and the code theme: light/dark tabs over one card grid. */
function ThemeGallery(props: {
  readonly target: GalleryTarget;
  readonly api: MockSettingsApi;
  readonly polarity: ThemeKind;
  readonly locked: boolean;
}) {
  const s = props.api.state;
  const [kind, setKind] = createSignal<ThemeKind>(props.polarity);
  const slotKey = () =>
    props.target === 'app'
      ? kind() === 'light'
        ? ('lightSlot' as const)
        : ('darkSlot' as const)
      : kind() === 'light'
        ? ('codeLightSlot' as const)
        : ('codeDarkSlot' as const);
  const value = () => s[slotKey()];

  const items = createMemo((): ChoiceCardItem[] =>
    themesOf(kind()).map((theme) => ({
      id: theme.id,
      label: theme.label,
      description: theme.description,
      badges:
        theme.id === value() && kind() === props.polarity
          ? [{ label: 'On screen', tone: 'success' as const }]
          : undefined,
      media: () => <ThemeSwatchPreview palette={theme.palette} size="compact" tag={theme.source} />,
    })),
  );

  return (
    <div class="ura-set-gallery">
      <div class="ura-appearance-toolbar">
        <SegmentedControl
          variant="accent"
          compact
          ariaLabel="Theme list"
          value={kind()}
          options={[
            { value: 'light', label: 'Light', icon: () => <Sun class="stroke-icon w-4 h-4" /> },
            { value: 'dark', label: 'Dark', icon: () => <Moon class="stroke-icon w-4 h-4" /> },
          ]}
          onChange={setKind}
        />
        <div class="ura-appearance-toolbar-actions">
          <Button variant="secondary">Rescan themes</Button>
          <Button variant="primary">Import theme file</Button>
        </div>
      </div>
      <Show when={props.target === 'code'}>
        <p class="ura-set-gallery-note">
          Same catalogue as the app themes. Changing a code theme leaves the app theme as it is.
        </p>
      </Show>
      <Show when={props.target === 'app' && kind() !== props.polarity}>
        <p class="ura-set-gallery-note">
          You're choosing the {kind()} theme. It shows when color mode is {kind()}.
        </p>
      </Show>
      <ChoiceCardGrid
        ariaLabel={kind() === 'light' ? 'Light theme' : 'Dark theme'}
        value={value()}
        items={items()}
        disabled={props.locked}
        onChange={(id) => props.api.set(slotKey(), id)}
      />
    </div>
  );
}
