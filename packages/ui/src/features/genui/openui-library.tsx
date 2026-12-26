/**
 * @feature Usagii OpenUI GenUI Library
 * @invariants
 * - Binds Usagii's embedded `--ura-*` SolidJS GenUI components (`Choice`, `Form`, `Table`, `Tabs`,
 *   `Diagram`, `KeyValueCard`, `ArchitectureStack`, `Steps`, `MetricBars`, `StatusCards`,
 *   `SecretInput`, `PagedPrompt`, `StatRow`, `Chart`, `BarChart`, `LineChart`, `InfoCardGrid`,
 *   `MediaCards`, `CodeSnippet`), live `$variable` controls (`Slider`, `Segmented`, `Checkbox`,
 *   `Input`, `TextArea`, `Stepper`, `DatePicker`, `ColorPicker`, legacy `Toggle`), live read-outs
 *   (`Badge`, `Progress`), `Calculator`, layout wrappers (`Stack`, `Grid`, `Card`), Tier 1
 *   `MockHtmlView`, and the retired `MockCanvas` + `Mock*` vocabulary (render-only replay of saved
 *   programs) into `@openuidev/lang-core`.
 * - Layer 2 per-widget styling props (`accent`, `tone`, `variant`, `density`, `striped`, `bordered`)
 *   are scoped strictly inside `.genui-block-content` via `<GenUiStyleScope />` and sanitized with
 *   `sanitizeCssColor`, never leaking onto `<InlineBlockHost />` or Usagii app chrome.
 * - Preserves `EmbeddedSectionContext` around composed children (`Card`, `Stack`, `Grid`) to prevent
 *   double-boxing, and filters literal `null` entries from streamed array props.
 * - Zero layout chrome (`position: fixed`, custom modal backdrops, resize handles, or raw literals).
 * @consumers `<GenUiBlock />`, `packages/ui/test/openui-solid.test.tsx`, `packages/ui/test/mock-canvas.test.tsx`
 */

import type { JSX } from '@solidjs/web';
import type { JsonPatchOp } from '@usagii/shared';
import { Show, useContext } from 'solid-js';
import { z } from 'zod';
import { cn } from '../../lib/cn';
import { Button } from '../../primitives/controls/Button';
import { RangeSlider } from '../../primitives/controls/RangeSlider';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { Badge } from '../../primitives/display/Badge';
import {
  action,
  defineComponent,
  defineLibrary,
  reactive,
  type SolidLibrary,
} from '../../primitives/genui/openui-solid';
import {
  EmbeddedSection,
  EmbeddedSectionContext,
} from '../../primitives/inline-block/EmbeddedSection';
import { filterNonNull } from './css-sanitizer';
import { GenUiArchitectureStack } from './GenUiArchitectureStack';
import { GenUiChart } from './GenUiChart';
import { GenUiChoice } from './GenUiChoice';
import { GenUiCodeSnippet } from './GenUiCodeSnippet';
import { GenUiDiagram } from './GenUiDiagram';
import { GenUiForm } from './GenUiForm';
import { GenUiInfoCardGrid } from './GenUiInfoCardGrid';
import { GenUiKeyValueCard } from './GenUiKeyValueCard';
import { GenUiMediaCards } from './GenUiMediaCards';
import { GenUiMetricBars } from './GenUiMetricBars';
import { GenUiPagedPrompt } from './GenUiPagedPrompt';
import { GenUiSecretInput } from './GenUiSecretInput';
import { GenUiStatRow } from './GenUiStatRow';
import { GenUiStatusCards } from './GenUiStatusCards';
import { GenUiSteps } from './GenUiSteps';
import { GenUiTable } from './GenUiTable';
import { GenUiTabs } from './GenUiTabs';
import { MockCanvas } from './MockCanvas';
import { LEGACY_MOCK_OPENUI_COMPONENTS } from './mock-primitives';
import { GenUiOpenUiHostContext, type GenUiOpenUiHostContextValue } from './openui-host-context';
import {
  OpenUiBadgeComponent,
  OpenUiCheckboxComponent,
  OpenUiColorPickerComponent,
  OpenUiDatePickerComponent,
  OpenUiInputComponent,
  OpenUiProgressComponent,
  OpenUiStepperComponent,
  OpenUiTextAreaComponent,
  OpenUiToggleComponent,
  pruneCalculatorChildren,
} from './openui-live-controls';
import { GenUiStyleScope, TIMELINE_STYLE_PROPS_SHAPE } from './timeline-style';

export { GenUiOpenUiHostContext, type GenUiOpenUiHostContextValue };

const VisualToneSchema = z.enum(['neutral', 'accent', 'info', 'success', 'warning', 'error']);

const ChoiceOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  desc: z.string().optional(),
});
const ChoiceCardOptionSchema = ChoiceOptionSchema.extend({
  meta: z.string().optional(),
  tag: z.string().optional(),
});

const FormFieldSchema = z.object({
  name: z.string(),
  label: z.string(),
  type: z.enum([
    'text',
    'textarea',
    'number',
    'stepper',
    'range',
    'segmented',
    'checkbox',
    'date',
    'color',
    // Legacy aliases kept so saved forms still parse; they render as segmented and checkbox.
    'select',
    'boolean',
  ]),
  def: z.unknown().optional(),
  opts: z.array(z.string()).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
  placeholder: z.string().optional(),
});

const TabItemSchema = z.object({
  label: z.string(),
  body: z.string(),
});

const KeyValueItemSchema = z.object({
  k: z.string(),
  v: z.string(),
});

const GAP_CLASSES: Readonly<Record<'sm' | 'md' | 'lg', string>> = {
  sm: 'gap-2',
  md: 'gap-3',
  lg: 'gap-4',
};

const GRID_COL_CLASSES: Readonly<Record<1 | 2 | 3, string>> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
};

export const OpenUiChoiceComponent = defineComponent({
  name: 'Choice',
  description:
    'Interactive single-select, multi-select, or card-grid choice that submits the chosen option ID(s).',
  props: z.object({
    q: z.string(),
    opts: z.array(ChoiceCardOptionSchema),
    submitLabel: z.string().optional(),
    multiple: z.boolean().optional(),
    layout: z.enum(['list', 'cards']).optional(),
    allowCustomAnswer: z.boolean().optional(),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiChoice
          question={ctx.props.q ?? ''}
          options={filterNonNull(ctx.props.opts)}
          submitLabel={ctx.props.submitLabel}
          multiple={ctx.props.multiple}
          layout={ctx.props.layout}
          allowCustomAnswer={ctx.props.allowCustomAnswer}
          status={host.childStatus ? host.childStatus(scopeKey) : host.status()}
          submittedValue={
            host.childSubmittedValue ? host.childSubmittedValue(scopeKey) : host.submittedValue()
          }
          rejectionCode={
            host.childRejectionCode ? host.childRejectionCode(scopeKey) : host.rejectionCode()
          }
          turnActive={host.turnActive()}
          onSubmit={async (value) => {
            const payloadValue =
              scopeKey && typeof value === 'object' && value !== null && !Array.isArray(value)
                ? { ...(value as Record<string, unknown>), componentKey: scopeKey }
                : value;
            ctx.dispatchAction('submit', { component: 'Choice', value: payloadValue });
          }}
          onQuote={host.makeQuoteHandler?.('Choice', ctx.props.q ?? 'Choice')}
        />
      </GenUiStyleScope>
    );
  },
});

export const OpenUiFormComponent = defineComponent({
  name: 'Form',
  description:
    'Interactive structured input form supporting text, textarea, number, stepper, range, segmented, checkbox, date, and color fields.',
  props: z.object({
    title: z.string(),
    fields: z.array(FormFieldSchema),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiForm
          wrapValues
          title={ctx.props.title ?? ''}
          fields={filterNonNull(ctx.props.fields)}
          status={host.childStatus ? host.childStatus(scopeKey) : host.status()}
          submittedValue={
            host.childSubmittedValue ? host.childSubmittedValue(scopeKey) : host.submittedValue()
          }
          rejectionCode={
            host.childRejectionCode ? host.childRejectionCode(scopeKey) : host.rejectionCode()
          }
          turnActive={host.turnActive()}
          onSubmit={async (values) => {
            const payloadValue =
              scopeKey && typeof values === 'object' && values !== null && !Array.isArray(values)
                ? { ...(values as Record<string, unknown>), componentKey: scopeKey }
                : values;
            ctx.dispatchAction('submit', { component: 'Form', value: payloadValue });
          }}
          onQuote={host.makeQuoteHandler?.('Form', ctx.props.title ?? 'Form')}
        />
      </GenUiStyleScope>
    );
  },
});

function openUiScopeKey(componentId?: string, statementId?: string): string | null {
  const raw = componentId ?? statementId;
  if (!raw) return null;
  // Escape the escape marker and the state-key separator as well as punctuation.
  return raw.replace(
    /[^a-zA-Z0-9]/g,
    (char) => `-${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function scopedBlockState(
  state: Readonly<Record<string, unknown>>,
  scopeKey: string | null,
): Readonly<Record<string, unknown>> {
  if (!scopeKey) return state;
  const prefix = `c_${scopeKey}_`;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(state)) {
    if (k.startsWith(prefix)) {
      out[k.slice(prefix.length)] = v;
    }
  }
  return out;
}

function scopeLocalPatches(
  patches: readonly JsonPatchOp[],
  scopeKey: string | null,
): readonly JsonPatchOp[] {
  if (!scopeKey) return patches;
  const prefix = `c_${scopeKey}_`;
  return patches.map((op) => {
    if (op.path.startsWith('/state/') && !op.path.startsWith(`/state/${prefix}`)) {
      const rest = op.path.slice('/state/'.length);
      return { ...op, path: `/state/${prefix}${rest}` };
    }
    return op;
  });
}

export const OpenUiTableComponent = defineComponent({
  name: 'Table',
  description:
    'Sortable, optionally paginated structured data table rendered with Usagii DataTable.',
  props: z.object({
    cols: z.array(z.string()),
    rows: z.array(z.array(z.string())),
    sortable: z.boolean().optional(),
    title: z.string().optional(),
    pageSize: z.number().optional(),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiTable
          title={ctx.props.title}
          cols={filterNonNull(ctx.props.cols)}
          // A null cell (still streaming) becomes an empty cell in place, so later values keep their column.
          rows={filterNonNull(ctx.props.rows).map((row) => row.map((cell) => cell ?? ''))}
          sortable={ctx.props.sortable}
          pageSize={ctx.props.pageSize}
          blockState={scopedBlockState(host.blockState(), scopeKey)}
          onLocalPatch={(patches: readonly JsonPatchOp[]) => {
            ctx.dispatchAction('local_patch', {
              component: 'Table',
              patches: scopeLocalPatches(patches, scopeKey),
            });
          }}
          onQuote={host.makeQuoteHandler?.('Table', ctx.props.title ?? 'Table')}
        />
      </GenUiStyleScope>
    );
  },
});

export const OpenUiTabsComponent = defineComponent({
  name: 'Tabs',
  description: 'Quiet hairline-underlined tabbed markdown panels with local active-tab state.',
  props: z.object({
    items: z.array(TabItemSchema),
    title: z.string().optional(),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    const items = () => filterNonNull(ctx.props.items);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiTabs
          items={items()}
          blockState={scopedBlockState(host.blockState(), scopeKey)}
          onLocalPatch={(patches: readonly JsonPatchOp[]) => {
            ctx.dispatchAction('local_patch', {
              component: 'Tabs',
              patches: scopeLocalPatches(patches, scopeKey),
            });
          }}
          onQuote={host.makeQuoteHandler?.('Tabs', ctx.props.title ?? 'Tabs')}
        />
      </GenUiStyleScope>
    );
  },
});

export const OpenUiDiagramComponent = defineComponent({
  name: 'Diagram',
  description:
    'Synchronous themed SVG diagram (flowchart, sequence, or er) rendered via Pele, with an optional title. In node labels, <br/> adds a muted mono detail line, and `class X accent` highlights one node.',
  props: z.object({
    kind: z.enum(['flowchart', 'sequence', 'er']),
    code: z.string(),
    title: z.string().optional(),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const kind = () => ctx.props.kind ?? 'flowchart';
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiDiagram
          kind={kind()}
          code={ctx.props.code ?? ''}
          title={ctx.props.title}
          onQuote={host.makeQuoteHandler?.('Diagram', ctx.props.title ?? `${kind()} diagram`)}
        />
      </GenUiStyleScope>
    );
  },
});

export const OpenUiKeyValueCardComponent = defineComponent({
  name: 'KeyValueCard',
  description: 'Embedded key-value summary list with copy action.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(KeyValueItemSchema),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiKeyValueCard
          title={ctx.props.title}
          items={filterNonNull(ctx.props.items)}
          onQuote={host.makeQuoteHandler?.('KeyValueCard', ctx.props.title ?? 'Key-Value Summary')}
        />
      </GenUiStyleScope>
    );
  },
});

export const OpenUiArchitectureStackComponent = defineComponent({
  name: 'ArchitectureStack',
  description: 'Layered system architecture diagram with columns, chips, and connectors.',
  props: z.object({
    title: z.string().optional(),
    layers: z.array(
      z.object({
        title: z.string(),
        subtitle: z.string().optional(),
        tone: VisualToneSchema.optional(),
        chips: z.array(z.string()).optional(),
        bullets: z.array(z.string()).optional(),
        columns: z
          .array(
            z.object({
              title: z.string(),
              subtitle: z.string().optional(),
              tone: VisualToneSchema.optional(),
            }),
          )
          .optional(),
        connector: z.enum(['down', 'both', 'none']).optional(),
      }),
    ),
    caption: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiArchitectureStack
        title={ctx.props.title}
        layers={Array.isArray(ctx.props.layers) ? ctx.props.layers : []}
        caption={ctx.props.caption}
        onQuote={host.makeQuoteHandler?.('ArchitectureStack', ctx.props.title ?? 'Architecture')}
      />
    );
  },
});

export const OpenUiStepsComponent = defineComponent({
  name: 'Steps',
  description: 'Numbered vertical step timeline with optional badges and tones.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(
      z.object({
        title: z.string(),
        description: z.string().optional(),
        badge: z.string().optional(),
        tone: VisualToneSchema.optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiSteps
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('Steps', ctx.props.title ?? 'Steps')}
      />
    );
  },
});

export const OpenUiMetricBarsComponent = defineComponent({
  name: 'MetricBars',
  description: 'Horizontal percentage metric bars with optional display labels and caption.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(
      z.object({
        label: z.string(),
        value: z.number(),
        display: z.string().optional(),
        tone: VisualToneSchema.optional(),
      }),
    ),
    caption: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiMetricBars
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        caption={ctx.props.caption}
        onQuote={host.makeQuoteHandler?.('MetricBars', ctx.props.title ?? 'Metrics')}
      />
    );
  },
});

export const OpenUiStatusCardsComponent = defineComponent({
  name: 'StatusCards',
  description: 'Responsive grid of status summary cards with optional bullets and links.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(
      z.object({
        title: z.string(),
        badge: z.string().optional(),
        tone: VisualToneSchema.optional(),
        description: z.string().optional(),
        bullets: z.array(z.string()).optional(),
        linkLabel: z.string().optional(),
        linkUrl: z.string().optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiStatusCards
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('StatusCards', ctx.props.title ?? 'Status')}
      />
    );
  },
});

export const OpenUiSecretInputComponent = defineComponent({
  name: 'SecretInput',
  description: 'Ephemeral masked credential/API key prompt scrubbed immediately after submission.',
  props: z.object({
    title: z.string(),
    envVar: z.string().optional(),
    description: z.string().optional(),
    placeholder: z.string().optional(),
    submitLabel: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    return (
      <GenUiSecretInput
        title={ctx.props.title ?? ''}
        envVar={ctx.props.envVar}
        description={ctx.props.description}
        placeholder={ctx.props.placeholder}
        submitLabel={ctx.props.submitLabel}
        status={host.childStatus ? host.childStatus(scopeKey) : host.status()}
        submittedValue={
          host.childSubmittedValue ? host.childSubmittedValue(scopeKey) : host.submittedValue()
        }
        rejectionCode={
          host.childRejectionCode ? host.childRejectionCode(scopeKey) : host.rejectionCode()
        }
        turnActive={host.turnActive()}
        onSubmit={async (value) => {
          const payloadValue =
            scopeKey && typeof value === 'object' && value !== null && !Array.isArray(value)
              ? { ...(value as Record<string, unknown>), componentKey: scopeKey }
              : value;
          ctx.dispatchAction('submit', { component: 'SecretInput', value: payloadValue });
        }}
        onQuote={host.makeQuoteHandler?.('SecretInput', ctx.props.title ?? 'Secret')}
      />
    );
  },
});

export const OpenUiPagedPromptComponent = defineComponent({
  name: 'PagedPrompt',
  description: 'Multi-step wizard prompt for structured Q&A or grill sessions.',
  props: z
    .object({
      title: z.string(),
      pages: z.array(
        z.object({
          id: z.string(),
          question: z.string(),
          kind: z.enum(['choice', 'multi-choice', 'text']),
          opts: z.array(ChoiceOptionSchema).optional(),
          placeholder: z.string().optional(),
        }),
      ),
    })
    .superRefine((val, ctx) => {
      const seen = new Set<string>();
      for (let i = 0; i < val.pages.length; i += 1) {
        const pageId = val.pages[i]?.id;
        if (pageId === undefined) continue;
        if (seen.has(pageId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['pages', i, 'id'],
            message: `Duplicate page id "${pageId}"`,
          });
        } else {
          seen.add(pageId);
        }
      }
    }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const scopeKey = openUiScopeKey(ctx.componentId, ctx.statementId);
    const rawPages = () => (Array.isArray(ctx.props.pages) ? ctx.props.pages : []);
    const hasDuplicatePageIds = (): boolean => {
      const seenIds = new Set<string>();
      for (const p of rawPages()) {
        if (seenIds.has(p.id)) return true;
        seenIds.add(p.id);
      }
      return false;
    };
    return (
      <Show
        when={!hasDuplicatePageIds()}
        fallback={
          <EmbeddedSection title={ctx.props.title ?? 'Prompt'}>
            <p class="text-caption text-safety-error-fg m-0" role="alert">
              Invalid prompt: page IDs must be unique.
            </p>
          </EmbeddedSection>
        }
      >
        <GenUiPagedPrompt
          title={ctx.props.title ?? ''}
          pages={rawPages()}
          status={host.childStatus ? host.childStatus(scopeKey) : host.status()}
          submittedValue={
            host.childSubmittedValue ? host.childSubmittedValue(scopeKey) : host.submittedValue()
          }
          rejectionCode={
            host.childRejectionCode ? host.childRejectionCode(scopeKey) : host.rejectionCode()
          }
          turnActive={host.turnActive()}
          onSubmit={async (value) => {
            const payloadValue =
              scopeKey && typeof value === 'object' && value !== null && !Array.isArray(value)
                ? { ...(value as Record<string, unknown>), componentKey: scopeKey }
                : value;
            ctx.dispatchAction('submit', { component: 'PagedPrompt', value: payloadValue });
          }}
          onQuote={host.makeQuoteHandler?.('PagedPrompt', ctx.props.title ?? 'Prompt')}
        />
      </Show>
    );
  },
});

export const OpenUiStatRowComponent = defineComponent({
  name: 'StatRow',
  description: 'Horizontal KPI stat strip with optional trend deltas.',
  props: z.object({
    title: z.string().optional(),
    items: z.array(
      z.object({
        value: z.string(),
        label: z.string(),
        delta: z.string().optional(),
        deltaDir: z.enum(['up', 'down', 'flat']).optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiStatRow
        title={ctx.props.title}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('StatRow', ctx.props.title ?? 'Summary')}
      />
    );
  },
});

const ChartSeriesSchema = z.object({
  name: z.string(),
  values: z.array(z.number()),
  tone: VisualToneSchema.optional(),
});

export const OpenUiChartComponent = defineComponent({
  name: 'Chart',
  description: 'Pure-SVG bar, line, donut, or radar chart with interactive hover readout.',
  props: z
    .object({
      title: z.string().optional(),
      kind: z.enum(['bar', 'line', 'donut', 'radar']),
      labels: z.array(z.string()),
      series: z.array(ChartSeriesSchema),
      caption: z.string().optional(),
      valuePrefix: z.string().optional(),
      valueSuffix: z.string().optional(),
      totalLabel: z.string().optional(),
      itemsLabel: z.string().optional(),
      ...TIMELINE_STYLE_PROPS_SHAPE,
      // After the style props, so charts saved before these existed keep their argument positions.
      max: z.number().positive().optional(),
      scaleLabel: z.string().optional(),
    })
    .superRefine((val, ctx) => {
      if (val.kind !== 'donut' && val.kind !== 'radar') return;
      for (let sIdx = 0; sIdx < val.series.length; sIdx += 1) {
        const series = val.series[sIdx];
        if (!series) continue;
        for (let vIdx = 0; vIdx < series.values.length; vIdx += 1) {
          const v = series.values[vIdx];
          if (v !== undefined && v < 0) {
            ctx.addIssue({
              code: 'custom',
              path: ['series', sIdx, 'values', vIdx],
              message: `${val.kind} charts require non-negative values`,
            });
          }
        }
      }
    }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const kind = () => ctx.props.kind ?? 'bar';
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiChart
          title={ctx.props.title}
          kind={kind()}
          labels={filterNonNull(ctx.props.labels)}
          series={filterNonNull(ctx.props.series)}
          caption={ctx.props.caption}
          valuePrefix={ctx.props.valuePrefix}
          valueSuffix={ctx.props.valueSuffix}
          totalLabel={ctx.props.totalLabel}
          itemsLabel={ctx.props.itemsLabel}
          max={ctx.props.max}
          scaleLabel={ctx.props.scaleLabel}
          onQuote={host.makeQuoteHandler?.('Chart', ctx.props.title ?? `${kind()} chart`)}
        />
      </GenUiStyleScope>
    );
  },
});

const DirectChartPropsSchema = z.object({
  title: z.string().optional(),
  labels: z.array(z.string()),
  series: z.array(ChartSeriesSchema),
  caption: z.string().optional(),
  valuePrefix: z.string().optional(),
  valueSuffix: z.string().optional(),
  ...TIMELINE_STYLE_PROPS_SHAPE,
});

export const OpenUiBarChartComponent = defineComponent({
  name: 'BarChart',
  description: 'Pure-SVG bar chart supporting incremental swaps (e.g. BarChart -> LineChart).',
  props: DirectChartPropsSchema,
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiChart
          title={ctx.props.title}
          kind="bar"
          labels={filterNonNull(ctx.props.labels)}
          series={filterNonNull(ctx.props.series)}
          caption={ctx.props.caption}
          valuePrefix={ctx.props.valuePrefix}
          valueSuffix={ctx.props.valueSuffix}
          onQuote={host.makeQuoteHandler?.('BarChart', ctx.props.title ?? 'Bar chart')}
        />
      </GenUiStyleScope>
    );
  },
});

export const OpenUiLineChartComponent = defineComponent({
  name: 'LineChart',
  description: 'Pure-SVG line chart supporting incremental swaps (e.g. BarChart -> LineChart).',
  props: DirectChartPropsSchema,
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <GenUiChart
          title={ctx.props.title}
          kind="line"
          labels={filterNonNull(ctx.props.labels)}
          series={filterNonNull(ctx.props.series)}
          caption={ctx.props.caption}
          valuePrefix={ctx.props.valuePrefix}
          valueSuffix={ctx.props.valueSuffix}
          onQuote={host.makeQuoteHandler?.('LineChart', ctx.props.title ?? 'Line chart')}
        />
      </GenUiStyleScope>
    );
  },
});

export const OpenUiInfoCardGridComponent = defineComponent({
  name: 'InfoCardGrid',
  description:
    'Snapshot grid: optional summary chips above 2–3 column info cards, each with an optional tinted icon (grid, clock, shield, zap, sparkles, branch, bot, gauge, lock, package, terminal, code, globe, layers, activity, star, check, flask, palette, cpu), title, subtitle and a bold metric with context.',
  props: z.object({
    title: z.string().optional(),
    subtitle: z.string().optional(),
    chips: z.array(z.string()).optional(),
    items: z.array(
      z.object({
        title: z.string(),
        subtitle: z.string().optional(),
        metric: z.string().optional(),
        metricContext: z.string().optional(),
        tone: VisualToneSchema.optional(),
        icon: z
          .enum([
            'grid',
            'clock',
            'shield',
            'zap',
            'sparkles',
            'branch',
            'bot',
            'gauge',
            'lock',
            'package',
            'terminal',
            'code',
            'globe',
            'layers',
            'activity',
            'star',
            'check',
            'flask',
            'palette',
            'cpu',
          ])
          .optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiInfoCardGrid
        title={ctx.props.title}
        subtitle={ctx.props.subtitle}
        chips={ctx.props.chips}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('InfoCardGrid', ctx.props.title ?? 'Snapshot')}
      />
    );
  },
});

export const OpenUiMediaCardsComponent = defineComponent({
  name: 'MediaCards',
  description:
    'Composable media card gallery (overlay, split, or compact) with CSP-safe image sources.',
  props: z.object({
    title: z.string().optional(),
    subtitle: z.string().optional(),
    layout: z.enum(['carousel', 'stack', 'grid']).optional(),
    items: z.array(
      z.object({
        variant: z.enum(['overlay', 'split', 'compact']).optional(),
        src: z.string().optional(),
        alt: z.string().optional(),
        title: z.string(),
        subtitle: z.string().optional(),
        badge: z.string().optional(),
        chips: z.array(z.string()).optional(),
        href: z.string().optional(),
      }),
    ),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiMediaCards
        title={ctx.props.title}
        subtitle={ctx.props.subtitle}
        layout={ctx.props.layout}
        items={Array.isArray(ctx.props.items) ? ctx.props.items : []}
        onQuote={host.makeQuoteHandler?.('MediaCards', ctx.props.title ?? 'Media')}
      />
    );
  },
});

export const OpenUiCodeSnippetComponent = defineComponent({
  name: 'CodeSnippet',
  description:
    'Embedded code snippet with filename, syntax colors, line numbers, optional highlighted lines, wrap toggle, and copy button.',
  props: z.object({
    filename: z.string().optional(),
    language: z.string().optional(),
    code: z.string(),
    highlightLines: z.array(z.number()).optional(),
    startLine: z.number().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiCodeSnippet
        startLine={ctx.props.startLine}
        filename={ctx.props.filename}
        language={ctx.props.language}
        code={ctx.props.code ?? ''}
        highlightLines={ctx.props.highlightLines}
        onQuote={host.makeQuoteHandler?.(
          'CodeSnippet',
          ctx.props.filename ?? ctx.props.language ?? 'Code',
        )}
      />
    );
  },
});

/** Splits a trailing "(...)" off a Slider label so it renders as the muted hint, e.g. "Temperature (continuous)". */
function splitSliderLabel(raw: string): { label: string; hint?: string } {
  const match = /^(.*\S)\s*\(([^()]+)\)$/.exec(raw);
  return match?.[1] && match[2] ? { label: match[1], hint: match[2] } : { label: raw };
}

export const OpenUiSliderComponent = defineComponent({
  name: 'Slider',
  description:
    'Live two-way reactive slider bound to a $variable (updates dependent stats/charts without an LLM round-trip).',
  props: z.object({
    label: z.string(),
    value: reactive(z.number()),
    min: z.number(),
    max: z.number(),
    step: z.number().optional(),
    unit: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const fieldName = () => ctx.componentId ?? ctx.statementId ?? ctx.props.label ?? 'slider';
    const field = () => ctx.useStateField<number>(fieldName(), ctx.props.value);
    const currentValue = () => {
      const v = Number(field().value);
      return Number.isFinite(v) ? v : (ctx.props.min ?? 0);
    };
    const formatted = () =>
      ctx.props.unit ? `${currentValue()} ${ctx.props.unit}` : String(currentValue());
    const parts = () => splitSliderLabel(ctx.props.label ?? '');
    return (
      <RangeSlider
        min={ctx.props.min ?? 0}
        max={ctx.props.max ?? 100}
        step={ctx.props.step ?? 1}
        value={currentValue()}
        label={parts().label}
        hint={parts().hint}
        ariaLabel={ctx.props.label ?? 'Slider'}
        valueText={formatted()}
        onChange={(next) => {
          field().setValue(next);
        }}
      />
    );
  },
});

export const OpenUiActionButtonComponent = defineComponent({
  name: 'ActionButton',
  description:
    'Interactive button executing OpenUI Lang ActionPlan steps (@Set, @Reset, @ToAssistant, @OpenUrl, Action([...])).',
  props: z.object({
    label: z.string(),
    action: action().optional(),
    variant: z.enum(['primary', 'secondary', 'ghost']).optional(),
  }),
  component: (ctx): JSX.Element => (
    <Button
      variant={ctx.props.variant ?? 'secondary'}
      size="sm"
      disabled={ctx.isStreaming()}
      onClick={() => {
        void ctx.triggerAction(ctx.props.label ?? '', ctx.props.action);
      }}
    >
      {ctx.props.label}
    </Button>
  ),
});

export const OpenUiStackComponent = defineComponent({
  name: 'Stack',
  description: 'Vertical or horizontal flex stack grouping child GenUI components.',
  props: z.object({
    children: z.array(z.any()),
    direction: z.enum(['vertical', 'horizontal']).optional(),
    gap: z.enum(['sm', 'md', 'lg']).optional(),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const isRow = () => ctx.props.direction === 'horizontal';
    const gapClass = () => GAP_CLASSES[ctx.props.gap ?? 'md'];
    const inheritedNested = useContext(EmbeddedSectionContext);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <EmbeddedSectionContext value={inheritedNested}>
          <div
            data-openui-stack={ctx.props.direction ?? 'vertical'}
            class={cn('flex', isRow() ? 'flex-row flex-wrap items-start' : 'flex-col', gapClass())}
          >
            {ctx.renderNode(filterNonNull(ctx.props.children))}
          </div>
        </EmbeddedSectionContext>
      </GenUiStyleScope>
    );
  },
});

export const OpenUiGridComponent = defineComponent({
  name: 'Grid',
  description: 'Multi-column responsive grid arranging child GenUI components.',
  props: z.object({
    children: z.array(z.any()),
    columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    gap: z.enum(['sm', 'md', 'lg']).optional(),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const colClass = () => GRID_COL_CLASSES[ctx.props.columns ?? 2];
    const gapClass = () => GAP_CLASSES[ctx.props.gap ?? 'md'];
    const inheritedNested = useContext(EmbeddedSectionContext);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <EmbeddedSectionContext value={inheritedNested}>
          <div
            data-openui-grid={String(ctx.props.columns ?? 2)}
            class={cn('grid', colClass(), gapClass())}
          >
            {ctx.renderNode(filterNonNull(ctx.props.children))}
          </div>
        </EmbeddedSectionContext>
      </GenUiStyleScope>
    );
  },
});

export const OpenUiCardComponent = defineComponent({
  name: 'Card',
  description: 'Embedded hairline section container wrapping titled child GenUI components.',
  props: z.object({
    title: z.string().optional(),
    children: z.array(z.any()),
    ...TIMELINE_STYLE_PROPS_SHAPE,
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <GenUiStyleScope
        accent={ctx.props.accent}
        tone={ctx.props.tone}
        variant={ctx.props.variant}
        density={ctx.props.density}
        striped={ctx.props.striped}
        bordered={ctx.props.bordered}
      >
        <div data-openui-card="true">
          <EmbeddedSection
            title={ctx.props.title}
            onQuote={host.makeQuoteHandler?.('Card', ctx.props.title ?? 'Card')}
          >
            <EmbeddedSectionContext value={true}>
              <div class="flex flex-col gap-3">
                {ctx.renderNode(filterNonNull(ctx.props.children))}
              </div>
            </EmbeddedSectionContext>
          </EmbeddedSection>
        </div>
      </GenUiStyleScope>
    );
  },
});

export const OpenUiSegmentedComponent = defineComponent({
  name: 'Segmented',
  description:
    'Live two-way reactive segmented picker bound to a $variable; each option value (number or text) is what the $variable holds.',
  props: z.object({
    label: z.string(),
    value: reactive(z.union([z.string(), z.number()])),
    options: z.array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]) })),
  }),
  component: (ctx): JSX.Element => {
    const fieldName = () => ctx.componentId ?? ctx.statementId ?? ctx.props.label ?? 'segmented';
    const field = () => ctx.useStateField<string | number>(fieldName(), ctx.props.value);
    const options = () => filterNonNull(ctx.props.options);
    // Control ids are positional so numeric `1` and text `"1"` stay distinct options.
    const optionId = (index: number): string => `o${index}`;
    // An unmatched bound value shows no selection instead of a fallback the $variable doesn't hold.
    const current = (): string => {
      const value = field().value;
      const index = options().findIndex((option) => option.value === value);
      return index >= 0 ? optionId(index) : '';
    };
    return (
      <div class="flex flex-col gap-1.5">
        <span class="text-caption font-medium text-fg-primary">{ctx.props.label}</span>
        <SegmentedControl
          ariaLabel={ctx.props.label ?? 'Options'}
          value={current()}
          options={options().map((option, index) => ({
            value: optionId(index),
            label: option.label,
          }))}
          onChange={(next) => {
            const picked = options()[Number(next.slice(1))];
            if (picked) field().setValue(picked.value);
          }}
        />
      </div>
    );
  },
});

export const OpenUiCalculatorComponent = defineComponent({
  name: 'Calculator',
  description:
    'Live calculator frame: titled section with a Live badge whose children share $variables and recompute on every change without an LLM round-trip. It renders only Input, TextArea, Checkbox, Segmented, Slider, Stepper, DatePicker, ColorPicker, Badge, Progress, ActionButton and Tabs, laid out with Stack or Grid.',
  props: z.object({
    title: z.string(),
    children: z.array(z.any()),
    badge: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    return (
      <div data-openui-calculator="true">
        <EmbeddedSection
          title={ctx.props.title}
          badge={
            <Badge tone="info" size="xs" showIcon={false}>
              {ctx.props.badge ?? 'Live'}
            </Badge>
          }
          onQuote={host.makeQuoteHandler?.('Calculator', ctx.props.title ?? 'Calculator')}
        >
          <EmbeddedSectionContext value={true}>
            <div class="flex flex-col gap-4">
              {ctx.renderNode(pruneCalculatorChildren(filterNonNull(ctx.props.children)))}
            </div>
          </EmbeddedSectionContext>
        </EmbeddedSection>
      </div>
    );
  },
});

export const OpenUiMockHtmlViewComponent = defineComponent({
  name: 'MockHtmlView',
  description:
    'Tier 1 sandboxed component/widget mock rendered inside a dual-layer CSP-isolated srcdoc iframe with separate mockHtml, mockCss, and optional mockJs statements.',
  props: z.object({
    title: z.string(),
    html: z.string(),
    css: z.string().optional(),
    js: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const host = useContext(GenUiOpenUiHostContext);
    const resolvedTitle = () => ctx.props.title?.trim() || 'Component Preview';
    return (
      <MockCanvas
        title={resolvedTitle()}
        html={ctx.props.html ?? ''}
        css={ctx.props.css}
        js={ctx.props.js}
        tailwindBaseUrl={host.mockPreviewBaseUrl?.() ?? null}
        onQuote={host.makeQuoteHandler?.('MockHtmlView', resolvedTitle())}
        onFixError={host.makeFixMockErrorHandler?.(resolvedTitle())}
      />
    );
  },
});

/**
 * Canonical Usagii OpenUI Lang component library bound to embedded `--ura-*` SolidJS primitives +
 * Tier 1 sandboxed `MockHtmlView`. Also registers the retired `MockCanvas(...)` + `Mock*` vocabulary
 * for render-only replay of saved programs; the engine generation catalog advertises only `MockHtmlView`.
 */
export const usagiiOpenUiLibrary: SolidLibrary = defineLibrary({
  id: 'usagii-genui',
  components: [
    OpenUiChoiceComponent,
    OpenUiFormComponent,
    OpenUiTableComponent,
    OpenUiTabsComponent,
    OpenUiDiagramComponent,
    OpenUiKeyValueCardComponent,
    OpenUiArchitectureStackComponent,
    OpenUiStepsComponent,
    OpenUiMetricBarsComponent,
    OpenUiStatusCardsComponent,
    OpenUiSecretInputComponent,
    OpenUiPagedPromptComponent,
    OpenUiStatRowComponent,
    OpenUiChartComponent,
    OpenUiBarChartComponent,
    OpenUiLineChartComponent,
    OpenUiInfoCardGridComponent,
    OpenUiMediaCardsComponent,
    OpenUiCodeSnippetComponent,
    OpenUiSliderComponent,
    OpenUiToggleComponent,
    OpenUiCheckboxComponent,
    OpenUiInputComponent,
    OpenUiTextAreaComponent,
    OpenUiStepperComponent,
    OpenUiDatePickerComponent,
    OpenUiColorPickerComponent,
    OpenUiBadgeComponent,
    OpenUiProgressComponent,
    OpenUiSegmentedComponent,
    OpenUiActionButtonComponent,
    OpenUiStackComponent,
    OpenUiGridComponent,
    OpenUiCardComponent,
    OpenUiCalculatorComponent,
    OpenUiMockHtmlViewComponent,
    // Render-only compatibility for saved programs; new generation stays on MockHtmlView.
    ...LEGACY_MOCK_OPENUI_COMPONENTS,
  ],
});
