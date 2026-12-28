import type { JSX } from '@solidjs/web';
import { AUTOMATION_WORKSPACE_MODES } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import {
  InlineAlert,
  Input,
  Select,
  Switch,
  UnstyledButton,
  usePrimitiveTranslate,
} from '../../primitives';
import {
  Code,
  Eye,
  GitBranch,
  Globe,
  Hand,
  Layers,
  Power,
  Rocket,
  ShieldAlert,
  Sparkles,
  Terminal,
} from '../../primitives/icon';
import { AutomationConditions } from './AutomationConditions';
import { type FieldsProps, patcher } from './AutomationTrigger';
import { accessOf, canBlock, localTimeZone, NO_PROJECT, type WorkspaceMode } from './form';
import { accessText } from './labels';

const ACTIONS = [
  { value: 'prompt', icon: Sparkles, tone: 'honey' },
  { value: 'shell', icon: Terminal, tone: 'sky' },
  { value: 'script', icon: Code, tone: 'violet' },
] as const;
const ACCESS_ICONS: Readonly<Record<WorkspaceMode, typeof Eye>> = {
  'read-only': Eye,
  worktree: GitBranch,
  workspace: Hand,
  'full-access': ShieldAlert,
};
const ACCESS_TONES: Readonly<Record<WorkspaceMode, string | undefined>> = {
  'read-only': 'honey',
  worktree: 'sky',
  workspace: 'violet',
  'full-access': undefined,
};

function Access(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const patch = patcher(props);
  const access = createMemo(() => accessOf(props.form));
  return (
    <div class="ura-auto-adv-group">
      <h2 class="ura-auto-adv-title">{t('automation.access')}</h2>
      <div class="ura-auto-access-grid" role="radiogroup" aria-label={t('automation.access')}>
        <For each={AUTOMATION_WORKSPACE_MODES}>
          {(mode) => {
            const Icon = ACCESS_ICONS[mode];
            return (
              <UnstyledButton
                variant="auto-access-card"
                role="radio"
                aria-checked={access() === mode ? 'true' : 'false'}
                disabled={
                  mode === 'worktree' &&
                  (props.form.session === 'existing_session' || props.form.project === NO_PROJECT)
                }
                onClick={() => patch({ workspaceMode: mode })}
              >
                <span class="ura-auto-row-icon" data-tone={ACCESS_TONES[mode]} aria-hidden="true">
                  <Icon class="stroke-icon w-3.5 h-3.5" />
                </span>
                <span class="ura-auto-card-text">
                  <span class="ura-auto-card-title">{accessText(t, mode)}</span>
                  <span class="ura-auto-card-sub">{t(`automation.access.sub.${mode}`)}</span>
                </span>
              </UnstyledButton>
            );
          }}
        </For>
      </div>
      <Show when={access() === 'full-access'}>
        <InlineAlert tone="warning" message={t('automation.warning.full_access')} />
      </Show>
      <Show when={props.form.session === 'existing_session'}>
        <div class="ura-auto-inset-cell is-solo">
          <span class="ura-auto-row-icon" data-tone="violet" aria-hidden="true">
            <Layers class="stroke-icon w-3.5 h-3.5" />
          </span>
          <div class="ura-auto-inset-select">
            <span class="ura-auto-row-label">{t('automation.onMissing')}</span>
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
          </div>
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
    <div class="ura-auto-adv-group">
      <h2 class="ura-auto-adv-title">{t('automation.timing')}</h2>
      <div class="ura-auto-inset-list ura-auto-timing-row">
        <Show when={props.form.kind === 'schedule'}>
          <div class="ura-auto-inset-cell ura-auto-inset-cron">
            <span class="ura-auto-row-icon" data-tone="honey" aria-hidden="true">
              <Power class="stroke-icon w-3.5 h-3.5" />
            </span>
            <div class="ura-auto-inset-select">
              <span class="ura-auto-row-label">{t('automation.cron')}</span>
              <Input
                hideLabel
                label={t('automation.cron')}
                monospace
                value={props.form.cron}
                placeholder="0 9 * * 1-5"
                error={props.problems.cron ? t(props.problems.cron) : undefined}
                onInput={(cron) => patch({ cron })}
              />
            </div>
          </div>
          <div class="ura-auto-inset-cell">
            <span class="ura-auto-row-icon" data-tone="sky" aria-hidden="true">
              <Globe class="stroke-icon w-3.5 h-3.5" />
            </span>
            <div class="ura-auto-inset-select">
              <span class="ura-auto-row-label">{t('automation.timezone')}</span>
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
            </div>
          </div>
          <div class="ura-auto-inset-cell">
            <span class="ura-auto-row-icon" data-tone="violet" aria-hidden="true">
              <Rocket class="stroke-icon w-3.5 h-3.5" />
            </span>
            <div class="ura-auto-inset-select">
              <span class="ura-auto-row-label">{t('automation.missed')}</span>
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
            </div>
          </div>
        </Show>
        <div class="ura-auto-inset-cell">
          <span class="ura-auto-row-icon" aria-hidden="true">
            <Layers class="stroke-icon w-3.5 h-3.5" />
          </span>
          <div class="ura-auto-inset-select">
            <span class="ura-auto-row-label">{t('automation.busy')}</span>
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
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * @feature AutomationAdvanced
 * @invariants
 * - The Advanced tab: conditions, what it runs, access and timing, each a group on the tab canvas (no disclosure).
 * - Conditions and what it runs use choice cards and one condition card; access is a 2×2 card grid; timing is a
 *   grouped list of rows. Full access and commands always show their warning.
 * - Deleting is not here: it sits in the always-visible footer.
 * @consumers `AutomationBuilder.tsx`
 */
export function AutomationAdvanced(
  props: FieldsProps & { readonly testId: string | null },
): JSX.Element {
  const t = usePrimitiveTranslate();
  const patch = patcher(props);
  return (
    <div class="ura-auto-advanced">
      <AutomationConditions {...props} />
      <Show when={props.form.action !== 'workflow'}>
        <div class="ura-auto-adv-group">
          <h2 class="ura-auto-adv-title">{t('automation.action')}</h2>
          <div class="ura-auto-action-grid" role="radiogroup" aria-label={t('automation.action')}>
            <For each={ACTIONS}>
              {(action) => {
                const Icon = action.icon;
                return (
                  <UnstyledButton
                    variant="auto-action-card"
                    role="radio"
                    aria-checked={props.form.action === action.value ? 'true' : 'false'}
                    onClick={() => patch({ action: action.value })}
                  >
                    <span class="ura-auto-row-icon" data-tone={action.tone} aria-hidden="true">
                      <Icon class="stroke-icon w-3.5 h-3.5" />
                    </span>
                    <span class="ura-auto-card-text">
                      <span class="ura-auto-card-title">
                        {t(`automation.action.${action.value}`)}
                      </span>
                      <span class="ura-auto-card-sub">
                        {t(`automation.action.sub.${action.value}`)}
                      </span>
                    </span>
                  </UnstyledButton>
                );
              }}
            </For>
          </div>
          <Show when={props.form.action !== 'prompt'}>
            <InlineAlert
              tone="warning"
              message={t(
                props.form.action === 'shell'
                  ? 'automation.warning.shell'
                  : 'automation.warning.script',
              )}
            />
          </Show>
          <Show when={props.form.action === 'shell' || canBlock(props.form)}>
            <div class="ura-auto-adv-extra">
              <Show when={props.form.action === 'shell'}>
                <Input
                  label={t('automation.cwd')}
                  monospace
                  value={props.form.cwd}
                  placeholder="packages/ui"
                  onInput={(cwd) => patch({ cwd })}
                />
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
        </div>
      </Show>
      <Show when={props.form.action === 'prompt'}>
        <Access {...props} />
      </Show>
      <Timing {...props} />
    </div>
  );
}
