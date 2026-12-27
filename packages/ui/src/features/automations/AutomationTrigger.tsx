import type { JSX } from '@solidjs/web';
import { AUTOMATION_EVENTS, AUTOMATION_HOOKS } from '@usagii/shared';
import { Switch as Choose, createMemo, For, Match, Show } from 'solid-js';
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
import { type AutomationForm, matchesTools, toggled, withTrigger } from './form';
import { type FormProblems, previewRuns } from './form-rule';
import { dayText, relativeText, timeText, WEEK, weekdayText } from './labels';
import { useAutomations } from './useAutomationsStore';

const KINDS = ['schedule', 'event', 'hook'] as const;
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
  const time = (): JSX.Element => (
    <TimeField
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
        options={REPEATS.map((value) => ({ value, label: t(`automation.repeat.${value}`) }))}
        value={props.form.repeat}
        onChange={(repeat) => patch({ repeat, cron: '' })}
      />
      <div class="ura-auto-schedule">
        <div class="ura-auto-controls">
          <Choose>
            <Match when={usesCron()}>
              <span class="ura-auto-muted">
                {t('automation.usesCron', { expression: props.form.cron.trim() })}
              </span>
              <PillButton size="xs" variant="secondary" onClick={() => patch({ cron: '' })}>
                {t('automation.useSimple')}
              </PillButton>
            </Match>
            <Match when={props.form.repeat === 'once'}>
              <div class="ura-auto-date">
                <DatePicker
                  value={props.form.date}
                  displayValue={dayText(new Date(`${props.form.date}T12:00`))}
                  min={today()}
                  ariaLabel={t('automation.date')}
                  onChange={(date) => patch({ date })}
                />
              </div>
              {time()}
            </Match>
            <Match when={props.form.repeat === 'interval'}>
              <span class="ura-auto-muted">{t('automation.every')}</span>
              <NumberStepper
                ariaLabel={t('automation.every')}
                value={props.form.every}
                min={lowest(props.form.unit)}
                max={props.form.unit === 'minutes' ? 1_440 : 720}
                step={lowest(props.form.unit)}
                onChange={(every) => patch({ every })}
              />
              <SegmentedControl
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
            </Match>
            <Match when={props.form.repeat === 'daily'}>
              {time()}
              <div class="ura-auto-end">
                <Switch
                  label={t('automation.weekdaysOnly')}
                  checked={props.form.weekdaysOnly}
                  onChange={(weekdaysOnly) => patch({ weekdaysOnly })}
                />
              </div>
            </Match>
            <Match when={props.form.repeat === 'weekly'}>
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
              {time()}
            </Match>
            <Match when={props.form.repeat === 'monthly'}>
              <ToggleGrid
                tone="quiet"
                ariaLabel={t('automation.monthDays')}
                columns={7}
                options={MONTH_DAYS}
                selected={props.form.daysOfMonth}
                onToggle={(day) => patch({ daysOfMonth: toggled(props.form.daysOfMonth, day) })}
              />
              <div class="ura-auto-month-side">
                {time()}
                <Switch
                  label={t('automation.lastDay')}
                  checked={props.form.lastDay}
                  onChange={(lastDay) => patch({ lastDay })}
                />
              </div>
              <Show when={!props.form.lastDay && props.form.daysOfMonth.some((day) => day > 28)}>
                <p class="ura-auto-hint">{t('automation.lastDayHint')}</p>
              </Show>
            </Match>
          </Choose>
        </div>
        <div class="ura-auto-next" aria-live="polite">
          <Show when={runs().length > 0} fallback={<Problem text={problem()} />}>
            <span class="ura-auto-muted">
              {t(onceOnly() ? 'automation.runsOnce' : 'automation.nextRuns')}
            </span>
            <For each={runs()}>
              {(at) => (
                <span data-next-run={at}>
                  {onceOnly()
                    ? relativeText(at)
                    : props.form.repeat === 'interval' && !usesCron()
                      ? timeText(at)
                      : dayText(at)}
                </span>
              )}
            </For>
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
    <div class="ura-auto-stack">
      <SegmentedControl
        ariaLabel={t('automation.kind')}
        options={KINDS.map((value) => ({ value, label: t(`automation.kind.${value}`) }))}
        value={props.form.kind}
        onChange={(kind) => change({ kind })}
      />
      <Choose>
        <Match when={props.form.kind === 'schedule'}>
          <ScheduleFields {...props} />
        </Match>
        <Match when={props.form.kind === 'event'}>
          <div class="ura-auto-events">
            <For each={EVENT_GROUPS}>
              {(group) => (
                <section>
                  <h4 class="ura-auto-label">{t(`automation.group.${group}`)}</h4>
                  <RadioRowList
                    quiet
                    label={t(`automation.group.${group}`)}
                    options={AUTOMATION_EVENTS.filter((event) => event.startsWith(`${group}.`)).map(
                      (event) => ({ id: event, label: t(`automation.event.${event}`) }),
                    )}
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
        </Match>
        <Match when={props.form.kind === 'hook'}>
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
            <div class="ura-auto-field">
              <Input
                label={t('automation.onlyTools')}
                monospace
                value={props.form.toolMatcher}
                placeholder="fs_write|apply_patch"
                onInput={(toolMatcher) => patch({ toolMatcher })}
              />
            </div>
          </Show>
        </Match>
      </Choose>
    </div>
  );
}
