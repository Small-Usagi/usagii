import type { JSX } from '@solidjs/web';
import { Switch as Choose, createMemo, Match, Show } from 'solid-js';
import {
  DatePicker,
  HeadlineField,
  NumberStepper,
  PillButton,
  QuickPicks,
  SegmentedControl,
  SpanBand,
  StackedChoice,
  TimeField,
  TimeRuler,
  ToggleGrid,
  usePrimitiveTranslate,
} from '../../primitives';
import { Bot, Clock, Zap } from '../../primitives/icon';
import { AutomationEvents } from './AutomationEvents';
import { AutomationHooks } from './AutomationHooks';
import { type AutomationForm, toggled, withTrigger } from './form';
import { type FormProblems, previewRuns } from './form-rule';
import { dayText, intervalText, WEEK, weekdayText } from './labels';
import { useAutomations } from './useAutomationsStore';

const KINDS = ['schedule', 'event', 'hook'] as const;
const KIND_ICONS = { schedule: Clock, event: Zap, hook: Bot } as const;
const REPEATS = ['once', 'interval', 'daily', 'weekly', 'monthly'] as const;
const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => ({
  value: index + 1,
  label: String(index + 1),
}));
/** What the last day of the month is in the grid of days. */
const LAST_DAY = 0;
const WEEKDAYS = [1, 2, 3, 4, 5];
const WEEKEND = [0, 6];
const INTERVALS = [15, 30, 60, 120, 360, 720];
const today = (): string => new Date().toLocaleDateString('sv-SE');

export interface FieldsProps {
  readonly form: AutomationForm;
  readonly problems: FormProblems;
  readonly onEdit: (change: (form: AutomationForm) => AutomationForm) => void;
}

/** Changes plain fields; the ones that affect others go through `withTrigger` and the like. */
export const patcher =
  (props: FieldsProps) =>
  (patch: Partial<AutomationForm>): void =>
    props.onEdit((form) => ({ ...form, ...patch }));

export function Problem(props: { readonly text: string | null }): JSX.Element {
  return (
    <Show when={props.text}>
      {(text) => (
        <p class="ura-auto-problem" role="alert">
          {text()}
        </p>
      )}
    </Show>
  );
}

function ScheduleFields(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const patch = patcher(props);
  const preview = createMemo(() => {
    const now = Date.now();
    return { now, runs: previewRuns(props.form, now) };
  });
  const usesCron = (): boolean => props.form.cron.trim() !== '';
  const lowest = (unit: AutomationForm['unit']): number => (unit === 'minutes' ? 5 : 1);
  const time = (): JSX.Element => (
    <TimeField
      size="lg"
      value={props.form.time}
      ariaLabel={t('automation.time')}
      hourLabel={t('automation.hour')}
      minuteLabel={t('automation.minute')}
      onChange={(next) => patch({ time: next })}
    />
  );
  const problem = (): string | null => {
    const key = props.problems.schedule ?? props.problems.cron;
    return key ? t(key) : null;
  };

  return (
    <>
      <div class="ura-auto-stage">
        <div class="ura-auto-stage-main">
          <SegmentedControl
            ariaLabel={t('automation.repeat')}
            look="text"
            options={REPEATS.map((value) => ({ value, label: t(`automation.repeat.${value}`) }))}
            value={props.form.repeat}
            onChange={(repeat) => patch({ repeat, cron: '' })}
          />
          <Choose>
            <Match when={usesCron()}>
              <div class="ura-auto-cond-actions">
                <span class="ura-auto-hint">
                  {t('automation.usesCron', { expression: props.form.cron.trim() })}
                </span>
                <PillButton size="xs" variant="secondary" onClick={() => patch({ cron: '' })}>
                  {t('automation.useSimple')}
                </PillButton>
              </div>
            </Match>
            <Match when={props.form.repeat === 'once'}>
              <div class="ura-auto-time-hero is-split">
                <HeadlineField label={t('automation.time')}>{time()}</HeadlineField>
                <HeadlineField label={t('automation.date')}>
                  <DatePicker
                    size="lg"
                    value={props.form.date}
                    displayValue={dayText(new Date(`${props.form.date}T12:00`))}
                    min={today()}
                    ariaLabel={t('automation.date')}
                    onChange={(date) => patch({ date })}
                  />
                </HeadlineField>
              </div>
            </Match>
            <Match when={props.form.repeat === 'interval'}>
              <div class="ura-auto-time-hero is-split">
                <HeadlineField label={t('automation.every')}>
                  <NumberStepper
                    size="lg"
                    ariaLabel={t('automation.every')}
                    value={props.form.every}
                    min={lowest(props.form.unit)}
                    max={props.form.unit === 'minutes' ? 1_440 : 720}
                    step={lowest(props.form.unit)}
                    onChange={(every) => patch({ every })}
                    aside={
                      <StackedChoice
                        ariaLabel={t('automation.unit')}
                        options={(['minutes', 'hours'] as const).map((value) => ({
                          value,
                          label: t(`automation.unit.${value}`),
                        }))}
                        value={props.form.unit}
                        onChange={(unit) =>
                          patch({
                            unit,
                            every: Math.min(
                              unit === 'minutes' ? 1_440 : 720,
                              Math.max(lowest(unit), props.form.every),
                            ),
                          })
                        }
                      />
                    }
                  />
                </HeadlineField>
                <HeadlineField label={t('primitive.quickPicks')}>
                  <QuickPicks
                    ariaLabel={t('primitive.quickPicks')}
                    columns={3}
                    options={INTERVALS.map((value) => ({ value, label: intervalText(value) }))}
                    value={props.form.every * (props.form.unit === 'hours' ? 60 : 1)}
                    onPick={(minutes) =>
                      patch(
                        minutes < 60
                          ? { every: minutes, unit: 'minutes' }
                          : { every: minutes / 60, unit: 'hours' },
                      )
                    }
                  />
                </HeadlineField>
              </div>
            </Match>
            <Match when={props.form.repeat === 'daily'}>
              <div class="ura-auto-time-hero is-split">
                <HeadlineField label={t('automation.time')}>{time()}</HeadlineField>
                <HeadlineField label={t('automation.days')}>
                  <StackedChoice
                    ariaLabel={t('automation.days')}
                    options={[
                      { value: 'everyDay', label: t('automation.when.everyDay') },
                      { value: 'weekdays', label: t('automation.when.weekdays') },
                    ]}
                    value={props.form.weekdaysOnly ? 'weekdays' : 'everyDay'}
                    onChange={(days) => patch({ weekdaysOnly: days === 'weekdays' })}
                  />
                  <SpanBand
                    labels={WEEK.map((day) => weekdayText(day, 'narrow'))}
                    count={props.form.weekdaysOnly ? 5 : 7}
                  />
                </HeadlineField>
              </div>
            </Match>
            <Match when={props.form.repeat === 'weekly'}>
              <div class="ura-auto-time-hero is-split">
                <HeadlineField label={t('automation.time')}>{time()}</HeadlineField>
                <HeadlineField label={t('automation.days')}>
                  <div class="ura-auto-week">
                    <ToggleGrid
                      ariaLabel={t('automation.days')}
                      columns={7}
                      options={WEEK.map((day) => ({
                        value: day,
                        label: weekdayText(day).slice(0, 2),
                        ariaLabel: weekdayText(day, 'long'),
                      }))}
                      selected={props.form.daysOfWeek}
                      onToggle={(day) => patch({ daysOfWeek: toggled(props.form.daysOfWeek, day) })}
                    />
                    <QuickPicks
                      tone="quiet"
                      ariaLabel={t('primitive.quickPicks')}
                      options={[
                        { value: WEEKDAYS.join(), label: t('automation.when.weekdays') },
                        { value: WEEKEND.join(), label: t('automation.weekends') },
                      ]}
                      value={props.form.daysOfWeek.toSorted((a, b) => a - b).join()}
                      onPick={(days) =>
                        patch({ daysOfWeek: [...(days === WEEKEND.join() ? WEEKEND : WEEKDAYS)] })
                      }
                    />
                  </div>
                </HeadlineField>
              </div>
            </Match>
            <Match when={props.form.repeat === 'monthly'}>
              <div class="ura-auto-month-layout">
                <div class="ura-auto-month-grid">
                  <ToggleGrid
                    tone="quiet"
                    ariaLabel={t('automation.monthDays')}
                    columns={7}
                    options={[
                      ...MONTH_DAYS,
                      {
                        value: LAST_DAY,
                        label: t('automation.lastDayShort'),
                        ariaLabel: t('automation.lastDay'),
                        span: 4,
                      },
                    ]}
                    selected={
                      props.form.lastDay
                        ? [...props.form.daysOfMonth, LAST_DAY]
                        : props.form.daysOfMonth
                    }
                    onToggle={(day) =>
                      patch(
                        day === LAST_DAY
                          ? { lastDay: !props.form.lastDay }
                          : { daysOfMonth: toggled(props.form.daysOfMonth, day) },
                      )
                    }
                  />
                </div>
                <div class="ura-auto-month-side">
                  <HeadlineField label={t('automation.time')}>{time()}</HeadlineField>
                  <Show
                    when={!props.form.lastDay && props.form.daysOfMonth.some((day) => day > 28)}
                  >
                    <p class="ura-auto-hint">{t('automation.lastDayHint')}</p>
                  </Show>
                </div>
              </div>
            </Match>
          </Choose>
        </div>
        <div class="ura-auto-runs" aria-live="polite">
          <Show when={preview().runs.length > 0 || problem()}>
            <TimeRuler
              times={preview().runs}
              now={preview().now}
              timeZone={props.form.timezone}
              problem={problem()}
            />
          </Show>
        </div>
      </div>
    </>
  );
}

/**
 * @feature AutomationTrigger
 * @invariants
 * - What starts an automation: a schedule, an event or an agent hook. Switching the kind keeps what was chosen in the
 *   others.
 * - The next three runs come from the same function the engine plans with, in the chosen time zone.
 * - A schedule is shown as a card: how it repeats, a large time, its days, and its next runs on a `TimeRuler`.
 * @consumers `AutomationBuilder.tsx`
 */
export function AutomationTrigger(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const { currentProject } = useAutomations();
  const patch = patcher(props);
  const change = (next: Parameters<typeof withTrigger>[1]): void =>
    props.onEdit((form) => withTrigger(form, next, currentProject()));

  return (
    <div class="ura-auto-when">
      <SegmentedControl
        ariaLabel={t('automation.kind')}
        look="pill"
        options={KINDS.map((value) => {
          const Icon = KIND_ICONS[value];
          return {
            value,
            label: t(`automation.kind.${value}`),
            icon: () => <Icon class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />,
          };
        })}
        value={props.form.kind}
        onChange={(kind) => change({ kind })}
      />
      <Choose>
        <Match when={props.form.kind === 'schedule'}>
          <ScheduleFields {...props} />
        </Match>
        <Match when={props.form.kind === 'event'}>
          <AutomationEvents value={props.form.event} onChange={(event) => change({ event })} />
        </Match>
        <Match when={props.form.kind === 'hook'}>
          <AutomationHooks
            form={props.form}
            onHook={(hook) => change({ hook })}
            onTools={(toolMatcher) => patch({ toolMatcher })}
          />
        </Match>
      </Choose>
    </div>
  );
}
