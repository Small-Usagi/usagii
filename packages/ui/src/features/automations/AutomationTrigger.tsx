import type { JSX } from '@solidjs/web';
import { AUTOMATION_EVENTS, AUTOMATION_HOOKS } from '@usagii/shared';
import { Switch as Choose, createMemo, For, Match, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import {
  DatePicker,
  Input,
  NumberStepper,
  PillButton,
  RadioRowList,
  SegmentedControl,
  Switch,
  TimeField,
  ToggleGrid,
  usePrimitiveTranslate,
} from '../../primitives';
import { Bot, Clock, Zap } from '../../primitives/icon';
import { type AutomationForm, matchesTools, toggled, withTrigger } from './form';
import { type FormProblems, previewRuns } from './form-rule';
import { dayText, relativeText, timeText, WEEK, weekdayText } from './labels';
import { useAutomations } from './useAutomationsStore';

const KINDS = ['schedule', 'event', 'hook'] as const;
const KIND_ICONS = { schedule: Clock, event: Zap, hook: Bot } as const;
const REPEATS = ['once', 'interval', 'daily', 'weekly', 'monthly'] as const;
const EVENT_GROUPS = ['app', 'git', 'session', 'subagent'] as const;
const MONTH_DAYS = Array.from({ length: 31 }, (_, index) => ({
  value: index + 1,
  label: String(index + 1),
}));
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
  const runs = createMemo(() => previewRuns(props.form));
  const usesCron = (): boolean => props.form.cron.trim() !== '';
  const onceOnly = (): boolean => !usesCron() && props.form.repeat === 'once';
  const lowest = (unit: AutomationForm['unit']): number => (unit === 'minutes' ? 5 : 1);
  const runLabel = (at: number): string =>
    onceOnly()
      ? relativeText(at)
      : props.form.repeat === 'interval' && !usesCron()
        ? timeText(at)
        : dayText(at);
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
      <SegmentedControl
        ariaLabel={t('automation.repeat')}
        compact
        options={REPEATS.map((value) => ({ value, label: t(`automation.repeat.${value}`) }))}
        value={props.form.repeat}
        onChange={(repeat) => patch({ repeat, cron: '' })}
      />
      <div class="ura-auto-stage">
        <div class="ura-auto-stage-main">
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
                <div class="ura-auto-time-block">
                  <span class="ura-auto-time-label">{t('automation.time')}</span>
                  {time()}
                </div>
                <div class="ura-auto-time-block">
                  <span class="ura-auto-time-label">{t('automation.date')}</span>
                  <DatePicker
                    size="lg"
                    value={props.form.date}
                    displayValue={dayText(new Date(`${props.form.date}T12:00`))}
                    min={today()}
                    ariaLabel={t('automation.date')}
                    onChange={(date) => patch({ date })}
                  />
                </div>
              </div>
            </Match>
            <Match when={props.form.repeat === 'interval'}>
              <div class="ura-auto-interval">
                <div class="ura-auto-time-block">
                  <span class="ura-auto-time-label">{t('automation.every')}</span>
                  <NumberStepper
                    size="lg"
                    ariaLabel={t('automation.every')}
                    value={props.form.every}
                    min={lowest(props.form.unit)}
                    max={props.form.unit === 'minutes' ? 1_440 : 720}
                    step={lowest(props.form.unit)}
                    onChange={(every) => patch({ every })}
                  />
                </div>
                <SegmentedControl
                  ariaLabel={t('automation.unit')}
                  compact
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
              </div>
            </Match>
            <Match when={props.form.repeat === 'daily'}>
              <div class="ura-auto-time-hero">
                <div class="ura-auto-time-block">
                  <span class="ura-auto-time-label">{t('automation.time')}</span>
                  {time()}
                </div>
                <div class="ura-auto-time-side">
                  <div class="ura-auto-switch-wrap">
                    <Switch
                      label={t('automation.weekdaysOnly')}
                      checked={props.form.weekdaysOnly}
                      onChange={(weekdaysOnly) => patch({ weekdaysOnly })}
                    />
                  </div>
                  <div class="ura-auto-week-ribbon" aria-hidden="true">
                    <For each={WEEK}>
                      {(day) => (
                        <span
                          class={cn('ura-auto-week-dot', {
                            'is-on': !props.form.weekdaysOnly || (day >= 1 && day <= 5),
                          })}
                        >
                          {weekdayText(day).slice(0, 1)}
                        </span>
                      )}
                    </For>
                  </div>
                </div>
              </div>
            </Match>
            <Match when={props.form.repeat === 'weekly'}>
              <div class="ura-auto-time-hero">
                <div class="ura-auto-time-block">
                  <span class="ura-auto-time-label">{t('automation.time')}</span>
                  {time()}
                </div>
                <div class="ura-auto-time-side is-start">
                  <span class="ura-auto-time-label">{t('automation.days')}</span>
                  <div class="ura-auto-days">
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
                  </div>
                </div>
              </div>
            </Match>
            <Match when={props.form.repeat === 'monthly'}>
              <div class="ura-auto-month-layout">
                <div class="ura-auto-month-grid ura-auto-days">
                  <ToggleGrid
                    tone="quiet"
                    ariaLabel={t('automation.monthDays')}
                    columns={7}
                    options={MONTH_DAYS}
                    selected={props.form.daysOfMonth}
                    onToggle={(day) => patch({ daysOfMonth: toggled(props.form.daysOfMonth, day) })}
                  />
                </div>
                <div class="ura-auto-month-side">
                  <div class="ura-auto-time-hero">
                    <div class="ura-auto-time-block">
                      <span class="ura-auto-time-label">{t('automation.time')}</span>
                      {time()}
                    </div>
                  </div>
                  <div class="ura-auto-switch-wrap">
                    <Switch
                      label={t('automation.lastDay')}
                      checked={props.form.lastDay}
                      onChange={(lastDay) => patch({ lastDay })}
                    />
                  </div>
                </div>
              </div>
              <Show when={!props.form.lastDay && props.form.daysOfMonth.some((day) => day > 28)}>
                <p class="ura-auto-hint">{t('automation.lastDayHint')}</p>
              </Show>
            </Match>
          </Choose>
        </div>
        <div class="ura-auto-runs" aria-live="polite">
          <Show when={runs().length > 0} fallback={<Problem text={problem()} />}>
            <span class="ura-auto-runs-label">
              {t(onceOnly() ? 'automation.runsOnce' : 'automation.nextRuns')}
            </span>
            <div class="ura-auto-run-track">
              <For each={runs()}>
                {(at) => (
                  <div class="ura-auto-run-stop">
                    <span class="ura-auto-run-node" aria-hidden="true" />
                    <span class="ura-auto-run-day" data-next-run={at}>
                      {runLabel(at)}
                    </span>
                  </div>
                )}
              </For>
            </div>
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
 * - A schedule is shown as a large time, its days, and a small run horizon.
 * @consumers `AutomationBuilder.tsx`
 */
export function AutomationTrigger(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const { currentProject } = useAutomations();
  const patch = patcher(props);
  const change = (next: Parameters<typeof withTrigger>[1]): void =>
    props.onEdit((form) => withTrigger(form, next, currentProject()));
  const hookHint = (hook: string): string | undefined => {
    if (hook === 'hook.turn_stop') return t('automation.hook.canDelay');
    return hook === 'hook.before_prompt' || hook === 'hook.before_tool'
      ? t('automation.hook.canStop')
      : undefined;
  };

  return (
    <div class="ura-auto-when">
      <SegmentedControl
        ariaLabel={t('automation.kind')}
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
          <div class="ura-auto-stage ura-auto-stage-list">
            <div class="ura-auto-events">
              <For each={EVENT_GROUPS}>
                {(group) => (
                  <section>
                    <h4 class="ura-auto-label">{t(`automation.group.${group}`)}</h4>
                    <RadioRowList
                      quiet
                      label={t(`automation.group.${group}`)}
                      options={AUTOMATION_EVENTS.filter((event) =>
                        event.startsWith(`${group}.`),
                      ).map((event) => ({ id: event, label: t(`automation.event.${event}`) }))}
                      value={props.form.event}
                      onChange={(id) => {
                        const event = AUTOMATION_EVENTS.find((entry) => entry === id);
                        if (event) change({ event });
                      }}
                    />
                  </section>
                )}
              </For>
            </div>
          </div>
        </Match>
        <Match when={props.form.kind === 'hook'}>
          <div class="ura-auto-stage ura-auto-stage-list">
            <div class="ura-auto-when">
              <RadioRowList
                quiet
                label={t('automation.kind.hook')}
                options={AUTOMATION_HOOKS.map((hook) => ({
                  id: hook,
                  label: t(`automation.${hook}`),
                  description: hookHint(hook),
                }))}
                value={props.form.hook}
                onChange={(id) => {
                  const hook = AUTOMATION_HOOKS.find((entry) => entry === id);
                  if (hook) change({ hook });
                }}
              />
              <Show when={matchesTools(props.form)}>
                <Input
                  label={t('automation.onlyTools')}
                  monospace
                  value={props.form.toolMatcher}
                  placeholder="fs_write|apply_patch"
                  onInput={(toolMatcher) => patch({ toolMatcher })}
                />
              </Show>
            </div>
          </div>
        </Match>
      </Choose>
    </div>
  );
}
