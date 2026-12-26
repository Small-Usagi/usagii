import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, onCleanup } from 'solid-js';
import {
  type ProviderUsageMeterEntry,
  UsageLimitRings,
  UsageProviderCard,
} from '../../../features/usage';
import {
  ActionCardGrid,
  Badge,
  Button,
  RangeSlider,
  Switch,
  UsageMeter,
  UsageMeterBar,
  type UsageMeterBilling,
  UsageMeterSparkbar,
} from '../../../primitives';
import { DashedOutline } from '../../../primitives/display/DashedOutline';
import type { ComponentDocEntry } from '../types';

const caption = (text: string): JSX.Element => (
  <span class="text-caption text-fg-muted">{text}</span>
);

/** The floating glass the rail's popover gives the card, drawn statically for the docs. */
const cardSurface = (card: JSX.Element): JSX.Element => (
  <div class="w-fit rounded-floating border border-solid border-border-subtle bg-bg-elevated p-3 shadow-floating">
    {card}
  </div>
);

const GEMINI: ProviderUsageMeterEntry = {
  id: 'kit-gemini',
  providerId: 'gemini-subscription',
  label: 'Gemini',
  billing: 'quota',
  shortLimit: { label: '5-hour', pctLeft: 34, resetLabel: 'resets 1h 42m' },
  weeklyLimit: { label: 'Weekly', pctLeft: 42, resetLabel: 'resets 4d 09h' },
  monthlyLimit: { label: 'Monthly', pctLeft: 65, resetLabel: 'resets 18d' },
  overflowEnabled: true,
};

const CLAUDE: ProviderUsageMeterEntry = {
  id: 'kit-claude',
  providerId: 'claude-subscription',
  label: 'Claude',
  billing: 'quota',
  shortLimit: { label: '5-hour', pctLeft: 82, resetLabel: 'resets 3h 10m' },
  weeklyLimit: { label: 'Weekly', pctLeft: 74, resetLabel: 'resets 5d 02h' },
};

const OPENAI_CREDIT: ProviderUsageMeterEntry = {
  id: 'kit-openai',
  providerId: 'openai',
  label: 'OpenAI',
  billing: 'credit',
  creditBalance: { label: 'Prepaid credit', pctLeft: 38, resetLabel: '$7.60 of $20 left' },
};

const ANTHROPIC_API: ProviderUsageMeterEntry = {
  id: 'kit-anthropic',
  providerId: 'anthropic',
  label: 'Anthropic API',
  billing: 'unbounded',
  sessionSpend: '$2.14',
  monthSpend: '$41.20',
  sevenDaySpend: [3.1, 5.4, 2.2, 6.8, 4.9, 7.3, 2.1],
};

const OVERFLOWING: ProviderUsageMeterEntry = {
  ...GEMINI,
  id: 'kit-gemini-overflow',
  monthlyLimit: { label: 'Monthly', pctLeft: 0, resetLabel: 'resets 18d' },
  overflowSpend: '$3.80',
};

const RAIL_METERS: readonly ProviderUsageMeterEntry[] = [
  GEMINI,
  CLAUDE,
  OPENAI_CREDIT,
  ANTHROPIC_API,
];

/** The color scale and the overflow ring, as every meter and bar draws them. */
function UsageLegend(): JSX.Element {
  const dot = (fill: string): JSX.Element => (
    <span class={`inline-block h-2 w-2 shrink-0 rounded-full ${fill}`} />
  );
  const item = (mark: JSX.Element, label: string): JSX.Element => (
    <span class="inline-flex items-center gap-1.5 text-caption text-fg-secondary">
      {mark}
      {label}
    </span>
  );
  return (
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {item(dot('bg-status-success-fg'), '≥ 50% left')}
      {item(dot('bg-safety-warning-fg'), '21–49%')}
      {item(dot('bg-safety-error-fg'), '≤ 20%')}
      {item(
        <span class="inline-block h-2.5 w-2.5 shrink-0 rounded-full ura-kit-usage-overflow-dot">
          <DashedOutline dash={2} gap={2} />
        </span>,
        'Pay-as-you-go / overflow active',
      )}
    </div>
  );
}

interface LabState {
  readonly billing: UsageMeterBilling;
  readonly short: number | null;
  readonly weekly: number;
  readonly monthly: number | null;
  readonly credit: number;
  readonly overflow: boolean;
}

interface GalleryState {
  readonly id: string;
  readonly label: string;
  readonly caption: string;
  readonly state: LabState;
}

const GALLERY: readonly GalleryState[] = [
  {
    id: 'short-weekly',
    label: '5-hour + weekly',
    caption: '82% 5h · 74% weekly',
    state: { billing: 'quota', short: 82, weekly: 74, monthly: null, credit: 0, overflow: false },
  },
  {
    id: 'monthly-overflow-ready',
    label: 'Monthly + overflow on',
    caption: 'Solid monthly ring until 0%',
    state: { billing: 'quota', short: 44, weekly: 42, monthly: 73, credit: 0, overflow: true },
  },
  {
    id: 'monthly-overflowing',
    label: 'Monthly 0% → overflow',
    caption: 'Outer ring turns blue dashed',
    state: { billing: 'quota', short: 44, weekly: 42, monthly: 0, credit: 0, overflow: true },
  },
  {
    id: 'weekly-only',
    label: 'Weekly only (no 5h)',
    caption: 'Top arc omitted · 18% red',
    state: { billing: 'quota', short: null, weekly: 18, monthly: null, credit: 0, overflow: false },
  },
  {
    id: 'credit',
    label: 'Prepaid credit',
    caption: 'Full ring · 38% yellow',
    state: { billing: 'credit', short: null, weekly: 0, monthly: null, credit: 38, overflow: true },
  },
  {
    id: 'credit-overflowing',
    label: 'Credit 0% → overflow',
    caption: 'Blue dashed outer ring',
    state: { billing: 'credit', short: null, weekly: 0, monthly: null, credit: 0, overflow: true },
  },
  {
    id: 'payg-api',
    label: 'Pay-as-you-go API',
    caption: 'Unbounded · blue dashed',
    state: {
      billing: 'unbounded',
      short: null,
      weekly: 0,
      monthly: null,
      credit: 0,
      overflow: false,
    },
  },
  {
    id: 'quota-hit-no-overflow',
    label: 'Cap hit, overflow off',
    caption: 'Weekly 0% · red, no ring',
    state: { billing: 'quota', short: 0, weekly: 0, monthly: null, credit: 0, overflow: false },
  },
];

const START_STATE: LabState = {
  billing: 'quota',
  short: 44,
  weekly: 42,
  monthly: 73,
  credit: 0,
  overflow: true,
};

function labMeter(state: LabState, size: 'sm' | 'md' | 'lg', cls?: string): JSX.Element {
  return (
    <UsageMeter
      billing={state.billing}
      shortPctLeft={state.short}
      weeklyPctLeft={state.weekly}
      creditPctLeft={state.credit}
      monthlyPctLeft={state.monthly}
      overflowEnabled={state.overflow}
      size={size}
      class={cls}
    />
  );
}

function labEntry(state: LabState): ProviderUsageMeterEntry {
  if (state.billing === 'unbounded') return ANTHROPIC_API;
  if (state.billing === 'credit') {
    return {
      ...OPENAI_CREDIT,
      overflowEnabled: state.overflow,
      creditBalance: { label: 'Prepaid credit', pctLeft: state.credit, resetLabel: 'of $20' },
      overflowSpend: state.overflow && state.credit <= 0 ? '$1.25' : undefined,
    };
  }
  return {
    ...GEMINI,
    overflowEnabled: state.overflow,
    shortLimit:
      state.short == null
        ? undefined
        : { label: '5-hour', pctLeft: state.short, resetLabel: 'resets 1h 42m' },
    weeklyLimit: { label: 'Weekly', pctLeft: state.weekly, resetLabel: 'resets 4d 09h' },
    monthlyLimit:
      state.monthly == null
        ? undefined
        : { label: 'Monthly', pctLeft: state.monthly, resetLabel: 'resets 18d' },
    overflowSpend: state.overflow && quotaExhausted(state) ? '$3.80' : undefined,
  };
}

/**
 * A quota plan is out by the same rule `UsageMeter` uses: the monthly window decides when there is one,
 * otherwise the short 5-hour window and then the weekly one.
 */
function quotaExhausted(state: LabState): boolean {
  if (state.monthly != null) return state.monthly <= 0;
  if (state.short != null && state.short <= 0) return true;
  return state.weekly <= 0;
}

function statusLabel(state: LabState): string {
  if (state.billing === 'unbounded') return 'Unbounded pay-as-you-go';
  const out = state.billing === 'credit' ? state.credit <= 0 : quotaExhausted(state);
  if (out) return state.overflow ? 'Overflow active' : 'Cap reached';
  if (state.billing === 'credit') return 'Credit balance active';
  return state.monthly != null ? 'Monthly limit active' : 'Weekly limit active';
}

function UsageLab(): JSX.Element {
  const [state, setState] = createSignal<LabState>(START_STATE);
  const patch = (next: Partial<LabState>) => setState((prev) => ({ ...prev, ...next }));
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  onCleanup(stop);

  const deplete = () => {
    stop();
    const current = state();
    if (current.billing === 'unbounded') return;
    const key: 'credit' | 'monthly' | 'weekly' =
      current.billing === 'credit' ? 'credit' : current.monthly != null ? 'monthly' : 'weekly';
    patch({ overflow: true });
    timer = setInterval(() => {
      const now = state();
      // Stop if the plan changed or the draining window was switched off mid-run.
      if (now.billing !== current.billing || now[key] == null) {
        stop();
        return;
      }
      const value = now[key] ?? 0;
      const next = Math.max(0, value - 3);
      patch({ [key]: next } as Partial<LabState>);
      if (next <= 0) stop();
    }, 40);
  };
  const pick = (id: string) => {
    stop();
    const found = GALLERY.find((entry) => entry.id === id);
    if (found) setState(found.state);
  };

  const quota = () => state().billing === 'quota';
  const entry = createMemo(() => labEntry(state()));

  return (
    <div class="flex flex-col gap-5">
      <div class="flex flex-wrap items-start gap-6">
        <div class="flex flex-col items-center gap-3">
          {labMeter(state(), 'lg', 'ura-kit-usage-hero')}
          <div class="flex items-center gap-2">
            {labMeter(state(), 'md')}
            {caption('1:1 rail size (36px)')}
          </div>
          <Badge size="xs" tone="info" showIcon={false}>
            {statusLabel(state())}
          </Badge>
        </div>
        <div class="flex ura-kit-usage-meters flex-1 flex-col gap-3">
          <div class="flex flex-wrap gap-x-4 gap-y-2">
            <Switch
              label="5h short bar"
              checked={quota() && state().short != null}
              onChange={(on) => patch({ short: on ? 44 : null })}
            />
            <Switch
              label="Monthly outer ring"
              checked={quota() && state().monthly != null}
              onChange={(on) => patch({ monthly: on ? 73 : null })}
            />
            <Switch
              label="Overflow enabled"
              checked={state().overflow}
              onChange={(on) => patch({ overflow: on })}
            />
          </div>
          {quota() ? (
            <>
              <RangeSlider
                ariaLabel="5-hour remaining"
                label="5-hour remaining"
                value={state().short ?? 0}
                valueText={`${state().short ?? 0}%`}
                disabled={state().short == null}
                onChange={(value) => patch({ short: value })}
              />
              <RangeSlider
                ariaLabel="Weekly remaining"
                label="Weekly remaining"
                value={state().weekly}
                valueText={`${state().weekly}%`}
                onChange={(value) => patch({ weekly: value })}
              />
              <RangeSlider
                ariaLabel="Monthly remaining"
                label="Monthly remaining (drag to 0% for the overflow ring)"
                value={state().monthly ?? 0}
                valueText={`${state().monthly ?? 0}%`}
                disabled={state().monthly == null}
                onChange={(value) => patch({ monthly: value })}
              />
            </>
          ) : state().billing === 'credit' ? (
            <RangeSlider
              ariaLabel="Credit remaining"
              label="Prepaid credit remaining"
              value={state().credit}
              valueText={`${state().credit}%`}
              onChange={(value) => patch({ credit: value })}
            />
          ) : (
            caption('Unbounded spend has no cap, so there is nothing to drain.')
          )}
          <div>
            <Button
              size="sm"
              variant="secondary"
              disabled={state().billing === 'unbounded'}
              onClick={deplete}
            >
              Animate deplete → blue overflow
            </Button>
          </div>
        </div>
        {cardSurface(<UsageProviderCard entry={entry()} />)}
      </div>
      <div class="flex flex-col gap-2">
        <span class="text-body font-heading text-fg-primary">Every state, one visual grammar</span>
        {caption('Click a card to load it into the lab above.')}
        <ActionCardGrid
          ariaLabel="Usage meter states"
          items={GALLERY.map((item) => ({
            id: item.id,
            label: item.label,
            description: item.caption,
            leading: () => (
              <span class="inline-flex items-center gap-1.5">
                {labMeter(item.state, 'lg')}
                {labMeter(item.state, 'sm')}
              </span>
            ),
          }))}
          onOpen={pick}
        />
      </div>
      <UsageLegend />
    </div>
  );
}

export const usageDocs: readonly ComponentDocEntry[] = [
  {
    id: 'usage-limit-rings',
    name: 'UsageLimitRings (rail)',
    section: 'usage',
    status: 'canonical',
    summary:
      'The activity rail’s stack of provider rings. Hovering or focusing a ring opens that provider’s UsageProviderCard in a glass popover to the side.',
    importStatement: "import { UsageLimitRings } from '../features/usage';",
    sourcePath: 'packages/ui/src/features/usage/UsageLimitRings.tsx',
    keywords: ['usage', 'rail', 'quota', 'limit', 'rings', 'popover', 'provider'],
    guidelines: {
      doUse: [
        'Pass real meters only, already ordered and filtered by resolveRailUsageMeters.',
        'Pass onCustomize so the card offers a button to its settings (opens Settings › Usage).',
      ],
      avoid: [
        'Fabricating quota values for a source with no data: leave it out of the rail.',
        'Placing the rail anywhere but the lower-left activity rail.',
      ],
    },
    props: [
      {
        name: 'meters',
        type: 'Accessor<readonly ProviderUsageMeterEntry[]>',
        description: 'Meters to show, in order. With none, the rail renders nothing.',
      },
      {
        name: 'onCustomize',
        type: '() => void',
        description: 'Shows the settings button in the card and closes the popover before running.',
      },
    ],
    playground: () => (
      <div class="flex flex-col gap-4">
        {caption(
          'Hover or focus a ring to open its card. The first card is drawn open beside the rail.',
        )}
        <div class="flex flex-wrap items-start gap-5">
          <div class="flex ura-kit-usage-rail flex-col items-center rounded-floating border border-solid border-border-subtle bg-bg-subtle py-3">
            <UsageLimitRings meters={() => RAIL_METERS} onCustomize={() => undefined} />
          </div>
          {cardSurface(<UsageProviderCard entry={GEMINI} onCustomize={() => undefined} />)}
        </div>
        <UsageLegend />
      </div>
    ),
  },
  {
    id: 'usage-provider-card',
    name: 'UsageProviderCard',
    section: 'usage',
    status: 'canonical',
    summary:
      'One provider’s usage breakdown: its name and settings button, a threshold bar per window with what is left and its reset time, the overflow banner, or spend and a 7-day sparkbar for unbounded APIs.',
    guidelines: {
      doUse: [
        "Use it for one provider's usage breakdown in the activity rail's usage popover, which links to Settings for meter setup.",
        'Show reset times so people know when limits clear.',
      ],
      avoid: [
        'Inventing windows the provider does not report.',
        'Putting several providers in one card.',
      ],
    },
    importStatement: "import { UsageProviderCard } from '../features/usage';",
    sourcePath: 'packages/ui/src/features/usage/UsageProviderCard.tsx',
    keywords: ['usage', 'card', 'popover', 'quota', 'credit', 'overflow', 'spend'],
    props: [
      {
        name: 'entry',
        type: 'ProviderUsageMeterEntry',
        description:
          'providerId, label, billing, and the windows (shortLimit, weeklyLimit, monthlyLimit, creditBalance) each with pctLeft and resetLabel.',
      },
      {
        name: 'entry.overflowEnabled / overflowSpend',
        type: 'boolean / string',
        description:
          'Once the outer cap reaches 0%, shows the blue overflow banner with the spend so far.',
      },
      {
        name: 'entry.sessionSpend / monthSpend / sevenDaySpend',
        type: 'string / string / readonly number[]',
        description: 'Unbounded billing only: the spend pair and the 7-day sparkbar.',
      },
      {
        name: 'onCustomize',
        type: '() => void',
        description: 'Adds the settings button in the head.',
      },
    ],
    playground: () => (
      <div class="flex flex-wrap items-start gap-4">
        <div class="flex flex-col gap-1.5">
          {caption('Subscription: 5-hour, weekly and monthly')}
          {cardSurface(<UsageProviderCard entry={GEMINI} />)}
        </div>
        <div class="flex flex-col gap-1.5">
          {caption('Monthly at 0%: overflow active')}
          {cardSurface(<UsageProviderCard entry={OVERFLOWING} />)}
        </div>
      </div>
    ),
    examples: [
      {
        title: 'Weekly and 5-hour only',
        render: () => cardSurface(<UsageProviderCard entry={CLAUDE} />),
      },
      {
        title: 'Prepaid credit',
        render: () => cardSurface(<UsageProviderCard entry={OPENAI_CREDIT} />),
      },
      {
        title: 'Unbounded API spend',
        render: () => cardSurface(<UsageProviderCard entry={ANTHROPIC_API} />),
      },
    ],
  },
  {
    id: 'usage-meter-lab',
    name: 'Usage states lab',
    section: 'usage',
    status: 'canonical',
    summary:
      'Drive one meter and its card through every billing state: toggle the 5-hour arc, monthly ring and overflow, drain any window, and compare all eight states side by side.',
    importStatement:
      "import { UsageMeter } from '../primitives';\nimport { UsageProviderCard } from '../features/usage';",
    sourcePath: 'packages/ui/src/primitives/display/UsageMeter.tsx',
    keywords: ['usage', 'lab', 'states', 'overflow', 'deplete', 'gallery', 'monthly'],
    guidelines: {
      doUse: [
        'Read color from remaining percentage only: ≥ 50% green, 21–49% yellow, ≤ 20% red.',
        'Use the blue dashed ring only for unbounded spend or an active overflow.',
      ],
      avoid: ['Inventing a 5-hour arc for providers that report no short window.'],
    },
    playground: () => <UsageLab />,
  },
  {
    id: 'usage-meter',
    name: 'UsageMeter',
    section: 'usage',
    status: 'canonical',
    summary:
      'Quota/credit ring meters, linear threshold bars, and sparkbars (≥50% success, 21–49% warning, ≤20% error).',
    guidelines: {
      doUse: [
        'Pick the ring, bar or sparkbar by the kind of figure: quota, threshold or spend over time.',
        'Colour quota and credit meters by remaining share. Overflow and unbounded usage show a blue ring instead.',
        'Show one figure as a ring and a bar in different places when each suits its spot, like the weekly quota in the activity rail and its popover.',
      ],
      avoid: ['Two meter kinds for the same figure side by side.', 'Custom colours for meters.'],
    },
    importStatement:
      "import { UsageMeter, UsageMeterBar, UsageMeterSparkbar } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/display/UsageMeter.tsx',
    props: [
      {
        name: 'billing',
        type: '"quota" | "credit" | "unbounded"',
        defaultValue: '"quota"',
        description: 'Meter display model. "unbounded" draws a dashed overflow ring with no cap.',
      },
      {
        name: 'shortPctLeft / weeklyPctLeft',
        type: 'number | null',
        description: 'Remaining quota percentages (0–100).',
      },
      {
        name: 'monthlyPctLeft',
        type: 'number | null',
        description: 'Quota only: adds an outer monthly ring.',
      },
      {
        name: 'creditPctLeft',
        type: 'number',
        description: 'Credit only: remaining prepaid credit (0–100).',
      },
      {
        name: 'overflowEnabled',
        type: 'boolean',
        description: 'Shows the dashed pay-as-you-go ring once the cap is reached.',
      },
      {
        name: 'size',
        type: '"sm" | "md" | "lg"',
        defaultValue: '"md"',
        description: 'Ring diameter: 26px / 36px / 44px.',
      },
      {
        name: 'UsageMeterBar · pctLeft',
        type: 'number',
        description: 'Linear bar with the 50% and 20% threshold ticks.',
      },
      {
        name: 'UsageMeterSparkbar · values',
        type: 'readonly number[]',
        description: 'Tiny daily-usage bars, e.g. the last 7 days.',
      },
    ],
    playground: () => {
      const caption = (text: string) => <span class="text-caption text-fg-muted">{text}</span>;
      const meter = (label: string, el: JSX.Element) => (
        <div class="flex flex-col items-center gap-1.5">
          {el}
          {caption(label)}
        </div>
      );
      return (
        <div class="flex flex-col gap-5">
          <div class="flex flex-col gap-2">
            {caption('Quota (5-hour and weekly rings)')}
            <div class="flex flex-wrap items-end gap-6">
              {meter(
                '82% / 64%',
                <UsageMeter billing="quota" shortPctLeft={82} weeklyPctLeft={64} />,
              )}
              {meter(
                '34% / 48%',
                <UsageMeter billing="quota" shortPctLeft={34} weeklyPctLeft={48} />,
              )}
              {meter(
                '12% / 18%',
                <UsageMeter billing="quota" shortPctLeft={12} weeklyPctLeft={18} />,
              )}
              {meter(
                '+ monthly',
                <UsageMeter
                  billing="quota"
                  shortPctLeft={70}
                  weeklyPctLeft={55}
                  monthlyPctLeft={40}
                />,
              )}
              {meter(
                'cap hit, overflow on',
                <UsageMeter billing="quota" shortPctLeft={0} weeklyPctLeft={0} overflowEnabled />,
              )}
            </div>
          </div>
          <div class="flex flex-col gap-2">
            {caption('Credit and unbounded')}
            <div class="flex flex-wrap items-end gap-6">
              {meter('credit 72%', <UsageMeter billing="credit" creditPctLeft={72} />)}
              {meter('credit 9%', <UsageMeter billing="credit" creditPctLeft={9} />)}
              {meter('unbounded', <UsageMeter billing="unbounded" />)}
            </div>
          </div>
          <div class="flex flex-col gap-2">
            {caption('Sizes: sm / md / lg')}
            <div class="flex flex-wrap items-end gap-6">
              <UsageMeter billing="quota" shortPctLeft={60} weeklyPctLeft={45} size="sm" />
              <UsageMeter billing="quota" shortPctLeft={60} weeklyPctLeft={45} size="md" />
              <UsageMeter billing="quota" shortPctLeft={60} weeklyPctLeft={45} size="lg" />
            </div>
          </div>
          <div class="flex flex-col gap-2">
            {caption('UsageMeterBar: 76% left')}
            <UsageMeterBar pctLeft={76} />
          </div>
          <div class="flex flex-col gap-2">
            {caption('UsageMeterSparkbar: usage over the last 7 days')}
            <UsageMeterSparkbar values={[24, 38, 62, 48, 84, 71, 56]} tone="info" />
          </div>
        </div>
      );
    },
  },
];
