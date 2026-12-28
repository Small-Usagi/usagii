import type { JSX } from '@solidjs/web';
import { AUTOMATION_WORKSPACE_MODES } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import {
  Collapse,
  Input,
  PickRow,
  SegmentedControl,
  Select,
  Switch,
  usePrimitiveTranslate,
} from '../../primitives';
import { Code, Sparkles, Terminal } from '../../primitives/icon';
import { AutomationConditions } from './AutomationConditions';
import { type FieldsProps, patcher } from './AutomationTrigger';
import { accessOf, canBlock, localTimeZone, NO_PROJECT } from './form';
import { accessText } from './labels';

const ACTIONS = [
  { value: 'prompt', icon: Sparkles },
  { value: 'shell', icon: Terminal },
  { value: 'script', icon: Code },
] as const;

/** What the chosen pill means, in the warning color when it can do harm unwatched. */
function Note(props: { readonly text: string; readonly warning: boolean }): JSX.Element {
  return (
    <div
      class="ura-auto-adv-note"
      data-tone={props.warning ? 'warning' : undefined}
      aria-live="polite"
    >
      <p class="ura-auto-hint">{props.text}</p>
    </div>
  );
}

/** What it runs and what that may touch: the choices that matter most, so they stay in sight. */
function Runs(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const patch = patcher(props);
  const access = createMemo(() => accessOf(props.form));
  const actionNote = (): string => {
    if (props.form.action === 'shell') return t('automation.warning.shell');
    return props.form.action === 'script'
      ? t('automation.warning.script')
      : t('automation.action.hint');
  };
  const accessNote = (): string => {
    const mode = access();
    return mode === 'full-access'
      ? t('automation.warning.full_access')
      : t(`automation.access.hint.${mode}`);
  };
  return (
    <div class="ura-auto-stage">
      <div class="ura-auto-adv-section">
        <h2 class="ura-auto-adv-title">{t('automation.action')}</h2>
        <SegmentedControl
          ariaLabel={t('automation.action')}
          look="pill"
          options={ACTIONS.map(({ value, icon: Icon }) => ({
            value,
            label: t(`automation.action.${value}`),
            icon: () => <Icon class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />,
          }))}
          value={props.form.action === 'workflow' ? 'prompt' : props.form.action}
          onChange={(action) => patch({ action })}
        />
        <Note text={actionNote()} warning={props.form.action !== 'prompt'} />
      </div>
      <Collapse lazy open={props.form.action === 'prompt'}>
        <div class="ura-auto-adv-section is-next">
          <h2 class="ura-auto-adv-title">{t('automation.access')}</h2>
          <SegmentedControl
            ariaLabel={t('automation.access')}
            look="pill"
            options={AUTOMATION_WORKSPACE_MODES.map((mode) => ({
              value: mode,
              label: accessText(t, mode),
              disabled:
                mode === 'worktree' &&
                (props.form.session === 'existing_session' || props.form.project === NO_PROJECT),
            }))}
            value={access()}
            onChange={(workspaceMode) => patch({ workspaceMode })}
          />
          <Note text={accessNote()} warning={access() === 'full-access'} />
        </div>
      </Collapse>
      <Collapse lazy open={props.form.action === 'shell'}>
        <div class="ura-auto-picks is-next">
          <PickRow label={t('automation.cwd')}>
            <Input
              hideLabel
              label={t('automation.cwd')}
              monospace
              value={props.form.cwd}
              placeholder="packages/ui"
              onInput={(cwd) => patch({ cwd })}
            />
          </PickRow>
        </div>
      </Collapse>
      <Collapse lazy open={canBlock(props.form)}>
        <div class="ura-auto-adv-section is-next">
          <Switch
            label={t('automation.blocking')}
            checked={props.form.blocking}
            onChange={(blocking) => patch({ blocking })}
          />
          <p class="ura-auto-hint">{t('automation.blockingHint')}</p>
        </div>
      </Collapse>
    </div>
  );
}

/** What happens around a run: rows named by the question they answer. */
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
    <div class="ura-auto-stage">
      <div class="ura-auto-picks">
        <PickRow label={t('automation.busy')}>
          <Select
            hideLabel
            label={t('automation.busy')}
            value={props.form.concurrency}
            options={(['skip', 'queue_one', 'cancel_previous'] as const).map((value) => ({
              value,
              label: t(`automation.busy.${value}`),
            }))}
            onChange={(concurrency) => patch({ concurrency })}
          />
        </PickRow>
        <Show when={props.form.action === 'prompt' && props.form.session === 'existing_session'}>
          <PickRow label={t('automation.onMissing')}>
            <Select
              hideLabel
              label={t('automation.onMissing')}
              value={props.form.onMissing}
              options={(['skip', 'create_new', 'ephemeral'] as const).map((value) => ({
                value,
                label: t(`automation.onMissing.${value}`),
              }))}
              onChange={(onMissing) => patch({ onMissing })}
            />
          </PickRow>
        </Show>
        <Show when={props.form.kind === 'schedule'}>
          <PickRow label={t('automation.missed')}>
            <Select
              hideLabel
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
          </PickRow>
          <PickRow label={t('automation.timezone')}>
            <Select
              hideLabel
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
          </PickRow>
          <PickRow label={t('automation.cron')}>
            <Input
              hideLabel
              label={t('automation.cron')}
              monospace
              value={props.form.cron}
              placeholder="0 9 * * 1-5"
              error={props.problems.cron ? t(props.problems.cron) : undefined}
              onInput={(cron) => patch({ cron })}
            />
          </PickRow>
        </Show>
      </div>
    </div>
  );
}

/**
 * @feature AutomationAdvanced
 * @invariants
 * - The Advanced tab, in three cards like the other tabs: what it runs and its access as pills with a line about the
 *   choice, the conditions, and a `PickRow` for each question about timing (no disclosure).
 * - Commands, scripts and full access always show their warning in that line.
 * - Deleting is not here: it sits in the always-visible footer.
 * @consumers `AutomationBuilder.tsx`
 */
export function AutomationAdvanced(
  props: FieldsProps & { readonly testId: string | null },
): JSX.Element {
  return (
    <div class="ura-auto-advanced">
      <Show when={props.form.action !== 'workflow'}>
        <Runs {...props} />
      </Show>
      <AutomationConditions {...props} />
      <Timing {...props} />
    </div>
  );
}
