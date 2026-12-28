import type { JSX } from '@solidjs/web';
import type { AutomationPredicate, ConditionTrace } from '@usagii/shared';
import { Switch as Choose, createSignal, For, Match, Show } from 'solid-js';
import {
  IconButton,
  Input,
  NumberStepper,
  PillButton,
  SegmentedControl,
  Select,
  TimeField,
  usePrimitiveTranslate,
} from '../../primitives';
import { Plus, X } from '../../primitives/icon';
import { type FieldsProps, Problem, patcher } from './AutomationTrigger';
import { useAutomations } from './useAutomationsStore';

/**
 * @feature AutomationConditions
 * @invariants
 * - "Only run if": one card with a row per condition (condition picker, value, remove), with Add condition and
 *   Test now below; Test now only checks the saved rule and starts nothing.
 * @consumers `AutomationAdvanced.tsx`
 */
type PredicateType = AutomationPredicate['type'];

const CONDITIONS = [
  'min_quota_remaining_pct',
  'only_when_idle',
  'git_branch',
  'git_dirty',
  'modified_files_glob',
  'tool_name',
  'harness_id',
  'project_id',
  'time_window',
] as const satisfies readonly PredicateType[];
const MAX_CONDITIONS = 16;

function newPredicate(type: PredicateType): AutomationPredicate {
  switch (type) {
    case 'only_when_idle':
      return { type };
    case 'git_dirty':
      return { type, value: false };
    case 'min_quota_remaining_pct':
      return { type, value: 20 };
    case 'time_window':
      return { type, startHHmm: '09:00', endHHmm: '17:00' };
    case 'git_branch':
      return { type, value: 'main' };
    default:
      return { type, value: '' };
  }
}

function ConditionValue(props: {
  readonly predicate: AutomationPredicate;
  readonly onChange: (predicate: AutomationPredicate) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const { projects, models } = useAutomations();
  const is = <T extends PredicateType>(type: T) => {
    const { predicate } = props;
    return predicate.type === type
      ? (predicate as Extract<AutomationPredicate, { type: T }>)
      : undefined;
  };
  /** A value chosen by name. A deleted project keeps its place without showing its id. */
  const named = (
    type: 'project_id' | 'harness_id',
    options: { value: string; label: string }[],
  ) => (
    <Select
      label={t(`automation.condition.${type}`)}
      hideLabel
      compact
      value={is(type)?.value ?? ''}
      displayValue={
        options.some((option) => option.value === is(type)?.value)
          ? undefined
          : is(type)?.value
            ? t(type === 'project_id' ? 'automation.deleted.project.unnamed' : 'automation.repick')
            : t('automation.condition.value')
      }
      options={options}
      onChange={(value) => props.onChange({ type, value })}
    />
  );
  const text = (): string | undefined => {
    const { predicate } = props;
    return 'value' in predicate && typeof predicate.value === 'string'
      ? predicate.value
      : undefined;
  };

  return (
    <Choose>
      <Match when={props.predicate.type === 'only_when_idle'}>
        <span class="ura-auto-hint">{t('automation.condition.idleHint')}</span>
      </Match>
      <Match when={is('git_dirty')}>
        {(predicate) => (
          <Select
            label={t('automation.condition.git_dirty')}
            hideLabel
            compact
            value={predicate().value ? 'dirty' : 'clean'}
            options={(['clean', 'dirty'] as const).map((value) => ({
              value,
              label: t(`automation.condition.${value}`),
            }))}
            onChange={(value) => props.onChange({ type: 'git_dirty', value: value === 'dirty' })}
          />
        )}
      </Match>
      <Match when={is('min_quota_remaining_pct')}>
        {(predicate) => (
          <NumberStepper
            ariaLabel={t('automation.condition.min_quota_remaining_pct')}
            value={predicate().value}
            min={0}
            max={100}
            step={5}
            unit="%"
            onChange={(value) => props.onChange({ type: 'min_quota_remaining_pct', value })}
          />
        )}
      </Match>
      <Match when={is('time_window')}>
        {(predicate) => (
          <div class="ura-auto-window">
            <TimeField
              value={predicate().startHHmm}
              ariaLabel={t('automation.condition.from')}
              hourLabel={t('automation.hour')}
              minuteLabel={t('automation.minute')}
              onChange={(startHHmm) => props.onChange({ ...predicate(), startHHmm })}
            />
            <TimeField
              value={predicate().endHHmm}
              ariaLabel={t('automation.condition.until')}
              hourLabel={t('automation.hour')}
              minuteLabel={t('automation.minute')}
              onChange={(endHHmm) => props.onChange({ ...predicate(), endHHmm })}
            />
          </div>
        )}
      </Match>
      <Match when={props.predicate.type === 'project_id'}>
        {named(
          'project_id',
          projects().map(({ id, name }) => ({ value: id, label: name })),
        )}
      </Match>
      <Match when={props.predicate.type === 'harness_id'}>
        {named(
          'harness_id',
          models.session
            .harnesses()
            .map((entry) => ({ value: entry.harnessId, label: entry.displayName })),
        )}
      </Match>
      <Match when={text() !== undefined}>
        <Input
          label={t('automation.condition.value')}
          hideLabel
          monospace
          value={text() ?? ''}
          onInput={(value) => props.onChange({ ...props.predicate, value } as AutomationPredicate)}
        />
      </Match>
    </Choose>
  );
}

/** "Only run if": each condition by its name, and a check that starts nothing. */
export function AutomationConditions(
  props: FieldsProps & {
    /** Null until it is saved as it is now: the engine checks the saved rule. */
    readonly testId: string | null;
  },
): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store } = useAutomations();
  const patch = patcher(props);
  const [checked, setChecked] = createSignal<{
    readonly id: string;
    readonly traces: readonly ConditionTrace[] | null;
  } | null>(null);
  const replace = (index: number, next: AutomationPredicate): void =>
    props.onEdit((form) => ({
      ...form,
      predicates: form.predicates.map((entry, at) => (at === index ? next : entry)),
    }));
  const result = (): string | null => {
    const last = checked();
    if (!last || last.id !== props.testId) return null;
    if (!last.traces) return t('automation.condition.untested');
    const failed = last.traces.filter((trace) => !trace.passed);
    const passes =
      props.form.matchMode === 'all'
        ? failed.length === 0
        : failed.length < last.traces.length || last.traces.length === 0;
    return passes
      ? t('automation.condition.passed')
      : t('automation.condition.blocked', {
          names: failed
            .map((trace) => t(`automation.condition.${trace.type as PredicateType}`))
            .join(', '),
        });
  };

  return (
    <div class="ura-auto-stage">
      <div class="ura-auto-cond-head">
        <h2 class="ura-auto-adv-title">{t('automation.onlyIf')}</h2>
        <Show when={props.form.predicates.length > 1}>
          <SegmentedControl
            ariaLabel={t('automation.match')}
            compact
            look="pill"
            options={(['all', 'any'] as const).map((value) => ({
              value,
              label: t(`automation.match.${value}`),
            }))}
            value={props.form.matchMode}
            onChange={(matchMode) => patch({ matchMode })}
          />
        </Show>
      </div>
      {/* By place, so typing in a row keeps its field. */}
      <For each={props.form.predicates} keyed={false}>
        {(predicate, index) => (
          <div class="ura-auto-cond-row">
            <Select
              label={t('automation.condition')}
              hideLabel
              compact
              value={predicate().type}
              options={[
                ...CONDITIONS,
                ...(predicate().type === 'project_name' ? (['project_name'] as const) : []),
              ].map((type) => ({ value: type, label: t(`automation.condition.${type}`) }))}
              onChange={(type) => replace(index, newPredicate(type))}
            />
            <div class="ura-auto-cond-end">
              <div class="ura-auto-cond-value">
                <ConditionValue predicate={predicate()} onChange={(next) => replace(index, next)} />
              </div>
              <IconButton
                size="sm"
                ariaLabel={t('automation.condition.remove')}
                icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                onClick={() =>
                  patch({ predicates: props.form.predicates.filter((_, at) => at !== index) })
                }
              />
            </div>
          </div>
        )}
      </For>
      <div class="ura-auto-cond-foot">
        <Problem text={props.problems.conditions ? t(props.problems.conditions) : null} />
        <div class="ura-auto-cond-actions">
          <PillButton
            size="sm"
            variant="ghost"
            disabled={props.form.predicates.length >= MAX_CONDITIONS}
            onClick={() =>
              patch({
                predicates: [...props.form.predicates, newPredicate('min_quota_remaining_pct')],
              })
            }
          >
            <Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
            {t('automation.condition.add')}
          </PillButton>
          <Show when={props.form.predicates.length === 0}>
            <span class="ura-auto-hint">{t('automation.condition.none')}</span>
          </Show>
          <Show when={props.form.predicates.length > 0 ? props.testId : null}>
            {(id) => (
              <PillButton
                size="sm"
                variant="ghost"
                onClick={() => {
                  const tested = id();
                  void store.test(tested).then((traces) => setChecked({ id: tested, traces }));
                }}
              >
                {t('automation.condition.test')}
              </PillButton>
            )}
          </Show>
        </div>
        <Show when={result()}>
          {(text) => (
            <p class="ura-auto-hint" role="status">
              {text()}
            </p>
          )}
        </Show>
      </div>
    </div>
  );
}
