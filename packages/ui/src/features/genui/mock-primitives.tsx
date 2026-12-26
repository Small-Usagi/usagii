/**
 * @feature Neutral Mock* OpenUI App Primitives (render-only legacy compatibility)
 * @invariants
 * - Kept registered in `usagiiOpenUiLibrary` so saved OpenUI programs written against the retired
 *   `MockCanvas(...)` + `Mock*` vocabulary still render. New generation uses `MockHtmlView`; the
 *   engine catalog/prompt never advertises these names.
 * - Layer 3 unbranded, composable app-preview primitives styled strictly via `--mock-*` variables
 *   and `.mock-*` classes inside `.mock-canvas-scope` (zero `--ura-*` chrome).
 * - Local-only interactivity: every interactive control (`MockNav`, `MockSidebar`, `MockTabs`,
 *   `MockForm`, `MockInput`, `MockSelect`, `MockToggle`, `MockButton`) updates local SolidJS
 *   preview state only and NEVER calls `dispatchAction`, `triggerAction`, or `interaction-coordinator`.
 * - `MockCanvas` children render inside `<OpenUiLocalActionScope>` so generated live components
 *   can only change preview-local state.
 * - Defensive streaming safety: filters literal `null` entries from all array props, avoids
 *   destructuring SolidJS props, and uses `<For>` / `<Show>` exclusively.
 * @consumers `openui-library.tsx`, `packages/ui/test/`
 */
import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import { createEffect, createSignal, For, Show, useContext } from 'solid-js';
import { z } from 'zod';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { DeviceViewport } from '../../primitives/display';
import { Badge } from '../../primitives/display/Badge';
import { defineComponent, OpenUiLocalActionScope } from '../../primitives/genui/openui-solid';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { applyScopedCssVars, filterNonNull, sanitizeCssColor } from './css-sanitizer';
import { GenUiOpenUiHostContext } from './openui-host-context';

const MockToneSchema = z.enum(['neutral', 'accent', 'success', 'warning', 'error']);
const MockSizeSchema = z.enum(['sm', 'md', 'lg']);
const MockGapSchema = z.enum(['none', 'sm', 'md', 'lg']);
const MockPaddingSchema = z.enum(['none', 'sm', 'md', 'lg']);

function gapClass(gap: z.infer<typeof MockGapSchema> | undefined): string {
  return gap ? `mock-gap-${gap}` : '';
}

function padClass(padding: z.infer<typeof MockPaddingSchema> | undefined): string {
  return padding ? `mock-pad-${padding}` : '';
}

const MANAGED_MOCK_VARS = ['--mock-accent', '--mock-bg', '--mock-surface'] as const;

const LEGACY_VIEWPORT_OPTIONS = [
  { value: 'desktop', label: 'Desktop' },
  { value: 'mobile', label: 'Mobile' },
] as const;

interface LegacyMockCanvasProps {
  readonly title?: string;
  readonly mode?: 'light' | 'dark';
  readonly accent?: string;
  readonly canvas?: string;
  readonly surface?: string;
  readonly radius?: 'none' | 'sm' | 'md' | 'lg' | 'full';
  readonly font?: 'sans' | 'serif' | 'mono';
  readonly density?: 'compact' | 'comfortable' | 'spacious';
  readonly viewport?: 'desktop' | 'mobile';
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
  readonly children: JSX.Element;
}

/** Render-only host for saved `MockCanvas(...)` programs; new mocks use `MockHtmlView`. */
function LegacyMockCanvas(props: LegacyMockCanvasProps): JSX.Element {
  const [viewport, setViewport] = createSignal<'desktop' | 'mobile'>('desktop');
  const [scopeEl, setScopeEl] = createSignal<HTMLDivElement | null>(null);

  createEffect(
    () => props.viewport,
    (nextViewport) => {
      if (nextViewport === 'desktop' || nextViewport === 'mobile') {
        setViewport(nextViewport);
      }
    },
  );

  createEffect(
    () => ({
      el: scopeEl(),
      accent: sanitizeCssColor(props.accent),
      canvas: sanitizeCssColor(props.canvas),
      surface: sanitizeCssColor(props.surface),
    }),
    ({ el, accent, canvas, surface }) => {
      if (!el) return;
      applyScopedCssVars(
        el,
        {
          '--mock-accent': accent,
          '--mock-bg': canvas,
          '--mock-surface': surface,
        },
        MANAGED_MOCK_VARS,
      );
    },
  );

  const resolvedTitle = (): string => props.title?.trim() || 'App Preview';

  return (
    <EmbeddedSection
      ariaLabel={`App mock preview: ${resolvedTitle()}`}
      title={resolvedTitle()}
      badge={
        <Badge tone="neutral" size="xs" showIcon={false}>
          Mock
        </Badge>
      }
      actions={
        <SegmentedControl
          ariaLabel="Preview viewport"
          compact
          value={viewport()}
          options={[...LEGACY_VIEWPORT_OPTIONS]}
          onChange={(next) => {
            if (next === 'desktop' || next === 'mobile') {
              setViewport(next);
            }
          }}
        />
      }
      onQuote={props.onQuote}
    >
      <div class="ura-mock-host-stage" data-mock-canvas="true">
        <DeviceViewport mode={viewport()}>
          <div
            ref={setScopeEl}
            class="mock-canvas-scope"
            data-mock-mode={props.mode ?? 'light'}
            data-mock-radius={props.radius ?? 'md'}
            data-mock-font={props.font ?? 'sans'}
            data-mock-density={props.density ?? 'comfortable'}
          >
            {props.children}
          </div>
        </DeviceViewport>
      </div>
    </EmbeddedSection>
  );
}

export const OpenUiMockCanvasComponent = defineComponent({
  name: 'MockCanvas',
  description: 'Isolated app preview canvas with viewport toggle and --mock-* theme tokens.',
  props: z.object({
    title: z.string().optional(),
    mode: z.enum(['light', 'dark']).optional(),
    accent: z.string().optional(),
    canvas: z.string().optional(),
    surface: z.string().optional(),
    radius: z.enum(['none', 'sm', 'md', 'lg', 'full']).optional(),
    font: z.enum(['sans', 'serif', 'mono']).optional(),
    density: z.enum(['compact', 'comfortable', 'spacious']).optional(),
    viewport: z.enum(['desktop', 'mobile']).optional(),
    children: z.array(z.any()),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <LegacyMockCanvas
        title={ctx.props.title}
        mode={ctx.props.mode}
        accent={ctx.props.accent}
        canvas={ctx.props.canvas}
        surface={ctx.props.surface}
        radius={ctx.props.radius}
        font={ctx.props.font}
        density={ctx.props.density}
        viewport={ctx.props.viewport}
        onQuote={host.makeQuoteHandler?.('MockCanvas', ctx.props.title ?? 'App Mock')}
      >
        {/* Generated children (even live components) can only change preview-local state. */}
        <OpenUiLocalActionScope>
          {ctx.renderNode(filterNonNull(ctx.props.children))}
        </OpenUiLocalActionScope>
      </LegacyMockCanvas>
    );
  },
});

export const OpenUiMockScreenComponent = defineComponent({
  name: 'MockScreen',
  description: 'Top-level app screen container inside MockCanvas.',
  props: z.object({
    layout: z.enum(['stack', 'sidebar-left', 'sidebar-right']).optional(),
    gap: MockGapSchema.optional(),
    padding: MockPaddingSchema.optional(),
    children: z.array(z.any()),
  }),
  component: (ctx): JSX.Element => (
    <div
      class={`mock-screen ${gapClass(ctx.props.gap)} ${padClass(ctx.props.padding)}`.trim()}
      data-layout={ctx.props.layout ?? 'stack'}
    >
      {ctx.renderNode(filterNonNull(ctx.props.children))}
    </div>
  ),
});

export const OpenUiMockNavComponent = defineComponent({
  name: 'MockNav',
  description: 'Top navigation bar with brand, local-active links, and optional trailing button.',
  props: z.object({
    brand: z.string(),
    items: z.array(z.string()).optional(),
    active: z.string().optional(),
    actionLabel: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const items = () => filterNonNull(ctx.props.items);
    const [activeItem, setActiveItem] = createSignal<string>('');
    const [actionClicked, setActionClicked] = createSignal(false);

    createEffect(
      () => ctx.props.active ?? items()[0] ?? '',
      (initial) => {
        if (!activeItem() && initial) setActiveItem(initial);
      },
    );

    return (
      <nav class="mock-nav" aria-label={ctx.props.brand ?? 'Navigation'}>
        <span class="mock-nav-brand">{ctx.props.brand ?? ''}</span>
        <div class="mock-nav-items">
          <For each={items()}>
            {(item) => (
              <Dynamic
                component="button"
                type="button"
                class="mock-nav-link"
                data-active={activeItem() === item ? 'true' : 'false'}
                onClick={() => setActiveItem(item)}
              >
                {item}
              </Dynamic>
            )}
          </For>
        </div>
        <Show when={ctx.props.actionLabel}>
          {(label) => (
            <Dynamic
              component="button"
              type="button"
              class="mock-btn"
              data-variant="primary"
              data-size="sm"
              onClick={() => setActionClicked((v) => !v)}
            >
              {actionClicked() ? `${label()} ✓` : label()}
            </Dynamic>
          )}
        </Show>
      </nav>
    );
  },
});

export const OpenUiMockSidebarComponent = defineComponent({
  name: 'MockSidebar',
  description: 'Vertical sidebar navigation list with local active selection.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(z.string()),
    active: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const items = () => filterNonNull(ctx.props.items);
    const [activeItem, setActiveItem] = createSignal<string>('');

    createEffect(
      () => ctx.props.active ?? items()[0] ?? '',
      (initial) => {
        if (!activeItem() && initial) setActiveItem(initial);
      },
    );

    return (
      <aside class="mock-sidebar" aria-label={ctx.props.title ?? 'Sidebar'}>
        <Show when={ctx.props.title}>
          {(title) => <h5 class="mock-sidebar-title">{title()}</h5>}
        </Show>
        <For each={items()}>
          {(item) => (
            <Dynamic
              component="button"
              type="button"
              class="mock-sidebar-item"
              data-active={activeItem() === item ? 'true' : 'false'}
              onClick={() => setActiveItem(item)}
            >
              {item}
            </Dynamic>
          )}
        </For>
      </aside>
    );
  },
});

export const OpenUiMockSectionComponent = defineComponent({
  name: 'MockSection',
  description: 'Titled content section inside a mock screen.',
  props: z.object({
    title: z.string().optional(),
    subtitle: z.string().optional(),
    gap: MockGapSchema.optional(),
    padding: MockPaddingSchema.optional(),
    children: z.array(z.any()),
  }),
  component: (ctx): JSX.Element => (
    <section
      class={`mock-section ${gapClass(ctx.props.gap)} ${padClass(ctx.props.padding)}`.trim()}
    >
      <Show when={ctx.props.title || ctx.props.subtitle}>
        <div class="mock-section-header">
          <Show when={ctx.props.title}>
            {(title) => <h4 class="mock-section-title">{title()}</h4>}
          </Show>
          <Show when={ctx.props.subtitle}>
            {(subtitle) => <p class="mock-section-subtitle">{subtitle()}</p>}
          </Show>
        </div>
      </Show>
      {ctx.renderNode(filterNonNull(ctx.props.children))}
    </section>
  ),
});

export const OpenUiMockGridComponent = defineComponent({
  name: 'MockGrid',
  description: 'Multi-column grid inside a mock preview.',
  props: z.object({
    columns: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    gap: MockGapSchema.optional(),
    children: z.array(z.any()),
  }),
  component: (ctx): JSX.Element => (
    <div
      class={`mock-grid ${gapClass(ctx.props.gap)}`.trim()}
      data-cols={String(ctx.props.columns ?? 2)}
    >
      {ctx.renderNode(filterNonNull(ctx.props.children))}
    </div>
  ),
});

export const OpenUiMockCardComponent = defineComponent({
  name: 'MockCard',
  description: 'Neutral surface card inside a mock preview.',
  props: z.object({
    title: z.string().optional(),
    subtitle: z.string().optional(),
    variant: z.enum(['elevated', 'outlined', 'subtle']).optional(),
    padding: MockPaddingSchema.optional(),
    children: z.array(z.any()).optional(),
  }),
  component: (ctx): JSX.Element => (
    <div
      class={`mock-card ${padClass(ctx.props.padding)}`.trim()}
      data-variant={ctx.props.variant ?? 'elevated'}
    >
      <Show when={ctx.props.title}>{(title) => <h5 class="mock-card-title">{title()}</h5>}</Show>
      <Show when={ctx.props.subtitle}>
        {(subtitle) => <p class="mock-card-subtitle">{subtitle()}</p>}
      </Show>
      {ctx.renderNode(filterNonNull(ctx.props.children))}
    </div>
  ),
});

export const OpenUiMockTabsComponent = defineComponent({
  name: 'MockTabs',
  description: 'Local-state tabbed panel switcher inside a mock preview.',
  props: z.object({
    items: z.array(z.object({ label: z.string(), content: z.string() })),
    defaultIndex: z.number().optional(),
    variant: z.enum(['underline', 'pill']).optional(),
  }),
  component: (ctx): JSX.Element => {
    const items = () => filterNonNull(ctx.props.items);
    const [selectedIndex, setSelectedIndex] = createSignal(0);
    const [initialized, setInitialized] = createSignal(false);

    createEffect(
      () => ctx.props.defaultIndex,
      (def) => {
        if (!initialized() && typeof def === 'number' && def >= 0) {
          setSelectedIndex(def);
          setInitialized(true);
        }
      },
    );

    // One effective index drives both the panel and the selected tab: an out-of-range or
    // non-integer `defaultIndex` falls back to the first tab instead of leaving none selected.
    const activeIndex = () => {
      const index = selectedIndex();
      return Number.isInteger(index) && index >= 0 && index < items().length ? index : 0;
    };
    const activePanel = () => items()[activeIndex()];

    return (
      <div class="mock-tabs" data-variant={ctx.props.variant ?? 'underline'}>
        <div class="mock-tabs-list" role="tablist">
          <For each={items()}>
            {(item, idx) => (
              <Dynamic
                component="button"
                type="button"
                role="tab"
                class="mock-tab-btn"
                aria-selected={activeIndex() === idx() ? 'true' : 'false'}
                data-active={activeIndex() === idx() ? 'true' : 'false'}
                onClick={() => setSelectedIndex(idx())}
              >
                {item.label}
              </Dynamic>
            )}
          </For>
        </div>
        <Show when={activePanel()}>
          {(panel) => (
            <div class="mock-tab-panel" role="tabpanel">
              {panel().content}
            </div>
          )}
        </Show>
      </div>
    );
  },
});

export const OpenUiMockStatComponent = defineComponent({
  name: 'MockStat',
  description: 'Single KPI metric block with optional delta and tone.',
  props: z.object({
    label: z.string(),
    value: z.string(),
    delta: z.string().optional(),
    tone: MockToneSchema.optional(),
  }),
  component: (ctx): JSX.Element => (
    <div class="mock-stat" data-tone={ctx.props.tone ?? 'neutral'}>
      <span class="mock-stat-label">{ctx.props.label ?? ''}</span>
      <span class="mock-stat-value">{ctx.props.value ?? ''}</span>
      <Show when={ctx.props.delta}>
        {(delta) => <span class="mock-stat-delta">{delta()}</span>}
      </Show>
    </div>
  ),
});

export const OpenUiMockTableComponent = defineComponent({
  name: 'MockTable',
  description: 'Neutral data table inside a mock preview.',
  props: z.object({
    columns: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    striped: z.boolean().optional(),
    compact: z.boolean().optional(),
  }),
  component: (ctx): JSX.Element => {
    const columns = () => filterNonNull(ctx.props.columns);
    const rows = () => filterNonNull(ctx.props.rows);
    return (
      <div class="mock-table-wrap">
        <table
          class="mock-table"
          data-striped={ctx.props.striped ? 'true' : 'false'}
          data-compact={ctx.props.compact ? 'true' : 'false'}
        >
          <thead>
            <tr>
              <For each={columns()}>{(col) => <th>{col}</th>}</For>
            </tr>
          </thead>
          <tbody>
            <For each={rows()}>
              {(row) => (
                <tr>
                  <For each={filterNonNull(row)}>{(cell) => <td>{cell}</td>}</For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    );
  },
});

export const OpenUiMockListComponent = defineComponent({
  name: 'MockList',
  description: 'Vertical list of items with optional secondary text and badge.',
  props: z.object({
    items: z.array(
      z.object({
        title: z.string(),
        subtitle: z.string().optional(),
        badge: z.string().optional(),
        tone: MockToneSchema.optional(),
      }),
    ),
    divided: z.boolean().optional(),
  }),
  component: (ctx): JSX.Element => (
    <ul class="mock-list" data-divided={ctx.props.divided ? 'true' : 'false'}>
      <For each={filterNonNull(ctx.props.items)}>
        {(item) => (
          <li class="mock-list-item">
            <div>
              <div class="mock-list-title">{item.title}</div>
              <Show when={item.subtitle}>
                {(sub) => <div class="mock-list-subtitle">{sub()}</div>}
              </Show>
            </div>
            <Show when={item.badge}>
              {(badge) => (
                <span class="mock-badge" data-tone={item.tone ?? 'neutral'}>
                  {badge()}
                </span>
              )}
            </Show>
          </li>
        )}
      </For>
    </ul>
  ),
});

export const OpenUiMockBadgeComponent = defineComponent({
  name: 'MockBadge',
  description: 'Compact status or category badge inside a mock preview.',
  props: z.object({
    label: z.string(),
    tone: MockToneSchema.optional(),
    variant: z.enum(['soft', 'solid', 'outline']).optional(),
  }),
  component: (ctx): JSX.Element => (
    <span
      class="mock-badge"
      data-tone={ctx.props.tone ?? 'neutral'}
      data-variant={ctx.props.variant ?? 'soft'}
    >
      {ctx.props.label ?? ''}
    </span>
  ),
});

export const OpenUiMockFormComponent = defineComponent({
  name: 'MockForm',
  description: 'Local-only preview form container (never submits to engine).',
  props: z.object({
    title: z.string().optional(),
    submitLabel: z.string().optional(),
    children: z.array(z.any()),
  }),
  component: (ctx): JSX.Element => {
    const [submittedCount, setSubmittedCount] = createSignal(0);
    return (
      <form
        class="mock-form"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmittedCount((c) => c + 1);
        }}
      >
        <Show when={ctx.props.title}>{(title) => <h5 class="mock-card-title">{title()}</h5>}</Show>
        {ctx.renderNode(filterNonNull(ctx.props.children))}
        <Dynamic component="button" type="submit" class="mock-btn" data-variant="primary">
          {ctx.props.submitLabel ?? 'Submit'}
        </Dynamic>
        <Show when={submittedCount() > 0}>
          <p class="mock-form-feedback" role="status">
            Preview submitted locally ({submittedCount()}×) — no chat turn sent.
          </p>
        </Show>
      </form>
    );
  },
});

export const OpenUiMockInputComponent = defineComponent({
  name: 'MockInput',
  description: 'Local-state text input field inside a mock preview.',
  props: z.object({
    label: z.string(),
    placeholder: z.string().optional(),
    value: z.string().optional(),
    type: z.enum(['text', 'email', 'password', 'search', 'number']).optional(),
  }),
  component: (ctx): JSX.Element => {
    const [value, setValue] = createSignal('');
    const [seeded, setSeeded] = createSignal(false);

    createEffect(
      () => ctx.props.value,
      (initial) => {
        if (!seeded() && initial !== undefined) {
          setValue(initial);
          setSeeded(true);
        }
      },
    );

    return (
      <div class="mock-field">
        <span class="mock-field-label">{ctx.props.label ?? ''}</span>
        <Dynamic
          component="input"
          class="mock-input"
          type={ctx.props.type ?? 'text'}
          placeholder={ctx.props.placeholder}
          value={value()}
          onInput={(event) => setValue(event.currentTarget.value)}
        />
      </div>
    );
  },
});

export const OpenUiMockSelectComponent = defineComponent({
  name: 'MockSelect',
  description: 'Local-state select dropdown inside a mock preview.',
  props: z.object({
    label: z.string(),
    options: z.array(z.string()),
    value: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const options = () => filterNonNull(ctx.props.options);
    const [selected, setSelected] = createSignal('');
    const [seeded, setSeeded] = createSignal(false);

    createEffect(
      () => ctx.props.value ?? options()[0] ?? '',
      (initial) => {
        if (!seeded() && initial) {
          setSelected(initial);
          setSeeded(true);
        }
      },
    );

    return (
      <div class="mock-field">
        <span class="mock-field-label">{ctx.props.label ?? ''}</span>
        <Dynamic
          component="select"
          class="mock-select"
          value={selected()}
          onChange={(event) => setSelected(event.currentTarget.value)}
        >
          <For each={options()}>{(opt) => <option value={opt}>{opt}</option>}</For>
        </Dynamic>
      </div>
    );
  },
});

export const OpenUiMockToggleComponent = defineComponent({
  name: 'MockToggle',
  description: 'Local-state boolean switch inside a mock preview.',
  props: z.object({
    label: z.string(),
    description: z.string().optional(),
    checked: z.boolean().optional(),
  }),
  component: (ctx): JSX.Element => {
    const [checked, setChecked] = createSignal(false);
    const [seeded, setSeeded] = createSignal(false);

    createEffect(
      () => ctx.props.checked,
      (initial) => {
        if (!seeded() && initial !== undefined) {
          setChecked(initial);
          setSeeded(true);
        }
      },
    );

    return (
      <div class="mock-toggle">
        <div>
          <div class="mock-field-label">{ctx.props.label ?? ''}</div>
          <Show when={ctx.props.description}>
            {(desc) => <div class="mock-list-subtitle">{desc()}</div>}
          </Show>
        </div>
        <Dynamic
          component="button"
          type="button"
          role="switch"
          class="mock-toggle-btn"
          aria-label={ctx.props.label ?? 'Toggle'}
          aria-checked={checked() ? 'true' : 'false'}
          onClick={() => setChecked((v) => !v)}
        >
          <span class="mock-toggle-thumb" />
        </Dynamic>
      </div>
    );
  },
});

export const OpenUiMockButtonComponent = defineComponent({
  name: 'MockButton',
  description: 'Local-only preview button with transient feedback (never triggers chat turns).',
  props: z.object({
    label: z.string(),
    variant: z.enum(['primary', 'secondary', 'ghost', 'danger']).optional(),
    size: MockSizeSchema.optional(),
    weight: z.enum(['normal', 'medium', 'semibold']).optional(),
    fullWidth: z.boolean().optional(),
  }),
  component: (ctx): JSX.Element => {
    const [clicks, setClicks] = createSignal(0);
    return (
      <Dynamic
        component="button"
        type="button"
        class="mock-btn"
        data-variant={ctx.props.variant ?? 'secondary'}
        data-size={ctx.props.size ?? 'md'}
        data-weight={ctx.props.weight ?? 'medium'}
        data-full-width={ctx.props.fullWidth ? 'true' : 'false'}
        onClick={() => setClicks((c) => c + 1)}
      >
        <span>{ctx.props.label ?? 'Button'}</span>
        <Show when={clicks() > 0}>
          <span data-mock-click-feedback="true">({clicks()})</span>
        </Show>
      </Dynamic>
    );
  },
});

/** Render-only legacy `Mock*` components kept registered so saved `MockCanvas(...)` programs still render. */
export const LEGACY_MOCK_OPENUI_COMPONENTS = [
  OpenUiMockCanvasComponent,
  OpenUiMockScreenComponent,
  OpenUiMockNavComponent,
  OpenUiMockSidebarComponent,
  OpenUiMockSectionComponent,
  OpenUiMockGridComponent,
  OpenUiMockCardComponent,
  OpenUiMockTabsComponent,
  OpenUiMockStatComponent,
  OpenUiMockTableComponent,
  OpenUiMockListComponent,
  OpenUiMockBadgeComponent,
  OpenUiMockFormComponent,
  OpenUiMockInputComponent,
  OpenUiMockSelectComponent,
  OpenUiMockToggleComponent,
  OpenUiMockButtonComponent,
] as const;
