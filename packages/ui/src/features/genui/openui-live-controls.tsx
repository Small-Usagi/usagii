/**
 * @feature OpenUI live controls
 * @invariants
 * - Live two-way `$variable` controls and live read-outs for the GenUI `Calculator` frame: `Input`, `TextArea`,
 *   `Checkbox`, `Stepper`, `DatePicker`, `ColorPicker`, `Badge` and `Progress`. Each control reads and writes
 *   its bound `$variable` through `useStateField`, so dependent expressions recompute with no LLM round-trip.
 * - `Input` and `TextArea` stop at {@link OPENUI_TEXT_MAX_CHARS} characters, with a counter near the cap,
 *   so no single field can outgrow one save.
 * - Read-outs (`Badge`, `Progress`) take plain props; an expression such as `"$" + @Round($a * $b)` is evaluated
 *   by the renderer before it reaches them.
 * - `CALCULATOR_CHILD_TYPES` is the closed set a Calculator renders: these controls, `Segmented`, `Slider`,
 *   `ActionButton` (Button), `Tabs`, the legacy `Toggle` (now a Checkbox), and the `Stack`/`Grid` layouts.
 *   {@link pruneCalculatorChildren} drops every other node, nested layouts included.
 * @consumers `usagiiOpenUiLibrary`, `OpenUiCalculatorComponent`
 */
import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { z } from 'zod';
import { Checkbox } from '../../primitives/controls/Checkbox';
import { ColorPicker } from '../../primitives/controls/ColorPicker';
import { DatePicker } from '../../primitives/controls/DatePicker';
import { Input } from '../../primitives/controls/Input';
import { NumberStepper } from '../../primitives/controls/NumberStepper';
import { Textarea } from '../../primitives/controls/Textarea';
import { Badge } from '../../primitives/display/Badge';
import { ProgressBar } from '../../primitives/display/ProgressBar';
import { defineComponent, reactive } from '../../primitives/genui/openui-solid';

/**
 * Most characters a live `Input` or `TextArea` takes. Each `$variable` saves on its own and a save
 * must stay under the 64 KiB GenUI interaction limit; 16,000 characters fit even at 3 UTF-8 bytes
 * per character (CJK text). The counter shows from {@link OPENUI_TEXT_COUNT_FROM} characters on.
 */
export const OPENUI_TEXT_MAX_CHARS = 16_000;
/** Length at which a live text field starts showing its `used / max` counter. */
export const OPENUI_TEXT_COUNT_FROM = 12_000;

const fieldKey = (
  ctx: { readonly componentId?: string; readonly statementId?: string },
  fallback: string,
): string => ctx.componentId ?? ctx.statementId ?? fallback;

export const OpenUiInputComponent = defineComponent({
  name: 'Input',
  description: 'Live single-line text field bound to a $variable.',
  props: z.object({
    label: z.string(),
    value: reactive(z.string()),
    placeholder: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const field = () =>
      ctx.useStateField<string>(fieldKey(ctx, ctx.props.label ?? 'input'), ctx.props.value);
    return (
      <Input
        label={ctx.props.label ?? ''}
        value={String(field().value ?? '')}
        placeholder={ctx.props.placeholder}
        maxLength={OPENUI_TEXT_MAX_CHARS}
        showCountFrom={OPENUI_TEXT_COUNT_FROM}
        onInput={(next) => field().setValue(next)}
      />
    );
  },
});

export const OpenUiTextAreaComponent = defineComponent({
  name: 'TextArea',
  description: 'Live multi-line text field bound to a $variable.',
  props: z.object({
    label: z.string(),
    value: reactive(z.string()),
    placeholder: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const field = () =>
      ctx.useStateField<string>(fieldKey(ctx, ctx.props.label ?? 'textarea'), ctx.props.value);
    return (
      <Textarea
        label={ctx.props.label ?? ''}
        value={String(field().value ?? '')}
        placeholder={ctx.props.placeholder}
        maxLength={OPENUI_TEXT_MAX_CHARS}
        showCountFrom={OPENUI_TEXT_COUNT_FROM}
        onInput={(next) => field().setValue(next)}
      />
    );
  },
});

/** Renders the shared live Checkbox; also backs the legacy `Toggle` name. */
function LiveCheckbox(props: {
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly onChange: (next: boolean) => void;
}): JSX.Element {
  return (
    <div class="flex flex-col gap-1">
      <Checkbox label={props.label} checked={props.checked} onChange={props.onChange} />
      <Show when={props.description}>
        {(desc) => <p class="text-caption text-fg-muted m-0">{desc()}</p>}
      </Show>
    </div>
  );
}

export const OpenUiCheckboxComponent = defineComponent({
  name: 'Checkbox',
  description: 'Live boolean checkbox bound to a $variable.',
  props: z.object({
    label: z.string(),
    checked: reactive(z.boolean()),
    description: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const field = () =>
      ctx.useStateField<boolean>(fieldKey(ctx, ctx.props.label ?? 'checkbox'), ctx.props.checked);
    return (
      <LiveCheckbox
        label={ctx.props.label ?? ''}
        description={ctx.props.description}
        checked={Boolean(field().value)}
        onChange={(next) => field().setValue(next)}
      />
    );
  },
});

/** Legacy name kept so older messages still render; it draws a Checkbox, not a Switch. */
export const OpenUiToggleComponent = defineComponent({
  name: 'Toggle',
  description: 'Legacy alias of Checkbox: live boolean bound to a $variable.',
  props: z.object({
    label: z.string(),
    checked: reactive(z.boolean()),
    description: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const field = () =>
      ctx.useStateField<boolean>(fieldKey(ctx, ctx.props.label ?? 'toggle'), ctx.props.checked);
    return (
      <LiveCheckbox
        label={ctx.props.label ?? ''}
        description={ctx.props.description}
        checked={Boolean(field().value)}
        onChange={(next) => field().setValue(next)}
      />
    );
  },
});

export const OpenUiStepperComponent = defineComponent({
  name: 'Stepper',
  description: 'Live number stepper with minus and plus buttons, bound to a $variable.',
  props: z.object({
    label: z.string(),
    value: reactive(z.number()),
    min: z.number(),
    max: z.number(),
    step: z.number().optional(),
    unit: z.string().optional(),
  }),
  component: (ctx): JSX.Element => {
    const field = () =>
      ctx.useStateField<number>(fieldKey(ctx, ctx.props.label ?? 'stepper'), ctx.props.value);
    const current = (): number => {
      const v = Number(field().value);
      return Number.isFinite(v) ? v : (ctx.props.min ?? 0);
    };
    return (
      <div class="ura-genui-field-group">
        <span class="ura-genui-field-label">{ctx.props.label}</span>
        <NumberStepper
          ariaLabel={ctx.props.label ?? 'Value'}
          value={current()}
          min={ctx.props.min ?? 0}
          max={ctx.props.max ?? 100}
          step={ctx.props.step ?? 1}
          unit={ctx.props.unit}
          onChange={(next) => field().setValue(next)}
        />
      </div>
    );
  },
});

export const OpenUiDatePickerComponent = defineComponent({
  name: 'DatePicker',
  description: 'Live date picker bound to a $variable holding an ISO date (YYYY-MM-DD).',
  props: z.object({
    label: z.string(),
    value: reactive(z.string()),
  }),
  component: (ctx): JSX.Element => {
    const field = () =>
      ctx.useStateField<string>(fieldKey(ctx, ctx.props.label ?? 'date'), ctx.props.value);
    return (
      <div class="ura-genui-field-group">
        <span class="ura-genui-field-label">{ctx.props.label}</span>
        <DatePicker
          ariaLabel={ctx.props.label ?? 'Date'}
          value={String(field().value ?? '')}
          onChange={(iso) => field().setValue(iso)}
        />
      </div>
    );
  },
});

export const OpenUiColorPickerComponent = defineComponent({
  name: 'ColorPicker',
  description: 'Live colour picker bound to a $variable holding a hex colour.',
  props: z.object({
    label: z.string(),
    value: reactive(z.string()),
  }),
  component: (ctx): JSX.Element => {
    const field = () =>
      ctx.useStateField<string>(fieldKey(ctx, ctx.props.label ?? 'color'), ctx.props.value);
    return (
      <div class="ura-genui-field-group">
        <span class="ura-genui-field-label">{ctx.props.label}</span>
        <ColorPicker
          ariaLabel={ctx.props.label ?? 'Colour'}
          value={String(field().value ?? '')}
          onChange={(hex) => field().setValue(hex)}
        />
      </div>
    );
  },
});

const ToneSchema = z.enum(['neutral', 'accent', 'info', 'success', 'warning', 'error']);

export const OpenUiBadgeComponent = defineComponent({
  name: 'Badge',
  description: 'Live read-out pill; text may be an expression over $variables.',
  props: z.object({
    text: z.union([z.string(), z.number()]),
    tone: ToneSchema.optional(),
  }),
  component: (ctx): JSX.Element => (
    <span data-openui-badge="true" class="inline-flex">
      <Badge tone={ctx.props.tone ?? 'neutral'} showIcon={false}>
        {String(ctx.props.text ?? '')}
      </Badge>
    </span>
  ),
});

export const OpenUiProgressComponent = defineComponent({
  name: 'Progress',
  description: 'Live progress bar (value 0-100) with a label and an optional display text.',
  props: z.object({
    label: z.string(),
    value: z.number(),
    display: z.union([z.string(), z.number()]).optional(),
    tone: ToneSchema.optional(),
  }),
  component: (ctx): JSX.Element => {
    const value = (): number => {
      const v = Number(ctx.props.value);
      return Number.isFinite(v) ? v : 0;
    };
    return (
      <div data-openui-progress="true" class="flex flex-col gap-1.5">
        <div class="flex items-baseline justify-between gap-2 text-caption">
          <span class="text-fg-primary font-medium">{ctx.props.label}</span>
          <span class="text-fg-muted font-ui tabular-nums">
            {ctx.props.display !== undefined
              ? String(ctx.props.display)
              : `${Math.round(value())}%`}
          </span>
        </div>
        <ProgressBar
          value={value()}
          tone={ctx.props.tone ?? 'accent'}
          ariaLabel={ctx.props.label ?? 'Progress'}
        />
      </div>
    );
  },
});

/** Component names a GenUI `Calculator` renders; any other node inside it is dropped. */
export const CALCULATOR_CHILD_TYPES: ReadonlySet<string> = new Set([
  'Input',
  'TextArea',
  'Checkbox',
  'Toggle',
  'Segmented',
  'Slider',
  'Stepper',
  'DatePicker',
  'ColorPicker',
  'Badge',
  'Progress',
  'ActionButton',
  'Tabs',
  'Stack',
  'Grid',
]);

const LAYOUT_TYPES: ReadonlySet<string> = new Set(['Stack', 'Grid']);

interface PrunableNode {
  readonly type: 'element';
  readonly typeName: string;
  readonly props: Record<string, unknown>;
}

function isPrunableNode(value: unknown): value is PrunableNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'element' &&
    typeof (value as { typeName?: unknown }).typeName === 'string'
  );
}

/**
 * Keeps only {@link CALCULATOR_CHILD_TYPES} nodes in a Calculator's children, walking into `Stack` and `Grid`.
 * Plain strings and numbers pass through; other component nodes are dropped.
 */
export function pruneCalculatorChildren(value: unknown): unknown {
  if (Array.isArray(value)) {
    const kept: unknown[] = [];
    for (const item of value) {
      const next = pruneCalculatorChildren(item);
      if (next !== null) kept.push(next);
    }
    return kept;
  }
  if (!isPrunableNode(value)) return value ?? null;
  if (!CALCULATOR_CHILD_TYPES.has(value.typeName)) return null;
  if (!LAYOUT_TYPES.has(value.typeName)) return value;
  return {
    ...value,
    props: { ...value.props, children: pruneCalculatorChildren(value.props.children) },
  };
}
