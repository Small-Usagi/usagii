import type { JSX } from '@solidjs/web';
import { AUTOMATION_WORKSPACE_MODES } from '@usagii/shared';
import { Switch as Choose, createEffect, createMemo, createSignal, Match, Show } from 'solid-js';
import {
  Badge,
  InlineAlert,
  Input,
  SegmentedControl,
  Select,
  Switch,
  UnstyledButton,
  usePrimitiveTranslate,
} from '../../primitives';
import { ChevronDown } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { AutomationConditions } from './AutomationConditions';
import { type FieldsProps, patcher } from './AutomationTrigger';
import { accessOf, advancedCount, canBlock, localTimeZone, NO_PROJECT } from './form';
import { hasAdvancedProblem } from './form-rule';
import { accessText } from './labels';

function Access(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const patch = patcher(props);
  const access = createMemo(() => accessOf(props.form));
  return (
    <div class="ura-auto-group">
      <h4 class="ura-auto-group-title">{t('automation.access')}</h4>
      <SegmentedControl
        ariaLabel={t('automation.access')}
        options={AUTOMATION_WORKSPACE_MODES.map((value) => ({
          value,
          label: accessText(t, value),
          disabled:
            value === 'worktree' &&
            (props.form.session === 'existing_session' || props.form.project === NO_PROJECT),
        }))}
        value={access()}
        onChange={(workspaceMode) => patch({ workspaceMode })}
      />
      <Choose>
        <Match when={access() === 'full-access'}>
          <InlineAlert tone="warning" message={t('automation.warning.full_access')} />
        </Match>
        <Match when={access() === 'read-only'}>
          <p class="ura-auto-hint">{t('automation.access.hint.read-only')}</p>
        </Match>
        <Match when={access() === 'worktree'}>
          <p class="ura-auto-hint">{t('automation.access.hint.worktree')}</p>
        </Match>
        <Match when={access() === 'workspace'}>
          <p class="ura-auto-hint">{t('automation.access.hint.workspace')}</p>
        </Match>
      </Choose>
      <Show when={props.form.session === 'existing_session'}>
        <div class="ura-auto-field">
          <Select
            label={t('automation.onMissing')}
            value={props.form.onMissing}
            options={(['skip', 'create_new', 'ephemeral'] as const).map((value) => ({
              value,
              label: t(`automation.onMissing.${value}`),
            }))}
            onChange={(onMissing) => patch({ onMissing })}
          />
        </div>
      </Show>
    </div>
  );
}

function Timing(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const patch = patcher(props);
  const zones = createMemo(() => {
    const here = localTimeZone();
    const others = Intl.supportedValuesOf('timeZone').filter((zone) => zone !== here);
    return [
      { value: here, label: t('automation.timezone.here', { zone: here }) },
      ...['UTC', ...others.filter((zone) => zone !== 'UTC')]
        .filter((zone) => zone !== here)
        .map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') })),
    ];
  });
  const skipsByItself = (): boolean =>
    props.form.cron.trim() !== '' || props.form.repeat === 'interval';

  return (
    <div class="ura-auto-group">
      <h4 class="ura-auto-group-title">{t('automation.timing')}</h4>
      <div class="ura-auto-pair">
        <Show when={props.form.kind === 'schedule'}>
          <Input
            label={t('automation.cron')}
            monospace
            value={props.form.cron}
            placeholder="0 9 * * 1-5"
            error={props.problems.cron ? t(props.problems.cron) : undefined}
            onInput={(cron) => patch({ cron })}
          />
          <Select
            label={t('automation.timezone')}
            value={props.form.timezone}
            displayValue={
              props.form.timezone === localTimeZone()
                ? undefined
                : props.form.timezone.replaceAll('_', ' ')
            }
            options={zones()}
            onChange={(timezone) => patch({ timezone })}
          />
          <Select
            label={t('automation.missed')}
            value={props.form.missed}
            options={[
              {
                value: 'auto',
                label: t('automation.missed.auto'),
                detail: t(
                  skipsByItself() ? 'automation.missed.autoSkip' : 'automation.missed.autoOnce',
                ),
              },
              { value: 'run_once', label: t('automation.missed.run_once') },
              { value: 'skip', label: t('automation.missed.skip') },
            ]}
            onChange={(missed) => patch({ missed })}
          />
        </Show>
        <Select
          label={t('automation.busy')}
          value={props.form.concurrency}
          options={(['skip', 'queue_one', 'cancel_previous'] as const).map((value) => ({
            value,
            label: t(`automation.busy.${value}`),
          }))}
          onChange={(concurrency) => patch({ concurrency })}
        />
      </div>
    </div>
  );
}

/**
 * @feature AutomationAdvanced
 * @invariants
 * - Closed at first, with the number of options that differ from their default. It opens by itself only for an error in
 *   one of its own fields, and then stays under the user's control.
 * - Conditions, what it runs, access, and timing live here and nowhere else. Full access always shows its warning.
 * @consumers `AutomationBuilder.tsx`
 */
export function AutomationAdvanced(
  props: FieldsProps & { readonly testId: string | null },
): JSX.Element {
  const t = usePrimitiveTranslate();
  const patch = patcher(props);
  const [open, setOpen] = createSignal(false);
  const count = createMemo(() => advancedCount(props.form));
  createEffect(
    () => hasAdvancedProblem(props.problems),
    (wrong) => {
      if (wrong) setOpen(true);
    },
  );

  return (
    <section class="ura-auto-advanced">
      <UnstyledButton
        variant="disclosure-row"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls="automation-advanced"
        onClick={() => setOpen(!open())}
      >
        <span>{t('automation.advanced')}</span>
        <Show when={count() > 0}>
          <Badge size="xs" showIcon={false}>
            {t('automation.advancedCount', { count: count() })}
          </Badge>
        </Show>
        <ChevronDown
          class="stroke-icon ura-chevron ura-auto-chevron"
          data-open={open() ? 'true' : 'false'}
          aria-hidden="true"
        />
      </UnstyledButton>
      <Collapse open={open()} lazy id="automation-advanced">
        <AutomationConditions {...props} />
        <Show when={props.form.action !== 'workflow'}>
          <div class="ura-auto-group">
            <h4 class="ura-auto-group-title">{t('automation.action')}</h4>
            <SegmentedControl
              ariaLabel={t('automation.action')}
              options={(['prompt', 'shell', 'script'] as const).map((value) => ({
                value,
                label: t(`automation.action.${value}`),
              }))}
              value={props.form.action === 'workflow' ? 'prompt' : props.form.action}
              onChange={(action) => patch({ action })}
            />
            <Show when={props.form.action === 'shell'}>
              <div class="ura-auto-field">
                <Input
                  label={t('automation.cwd')}
                  monospace
                  value={props.form.cwd}
                  placeholder="packages/ui"
                  onInput={(cwd) => patch({ cwd })}
                />
              </div>
            </Show>
            <Show when={canBlock(props.form)}>
              <Switch
                label={t('automation.blocking')}
                checked={props.form.blocking}
                onChange={(blocking) => patch({ blocking })}
              />
              <p class="ura-auto-hint">{t('automation.blockingHint')}</p>
            </Show>
          </div>
        </Show>
        <Show when={props.form.action === 'prompt'}>
          <Access {...props} />
        </Show>
        <Timing {...props} />
      </Collapse>
    </section>
  );
}
