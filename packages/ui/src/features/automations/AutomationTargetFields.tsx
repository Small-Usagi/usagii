import type { JSX } from '@solidjs/web';
import { agentMenu, TRIGGER_SESSION } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { useAppSetting } from '../../lib/app-settings';
import { HarnessModelField } from '../../pages/settings/shared/HarnessModelField';
import { RoleGlyph } from '../../pages/settings/shared/RoleTile';
import {
  IconButton,
  Select,
  type SelectOption,
  UnstyledButton,
  usePrimitiveTranslate,
} from '../../primitives';
import {
  ArrowRight,
  Bot,
  Clock,
  Folder,
  MessageSquare,
  Plus,
  Rocket,
  RotateCcw,
} from '../../primitives/icon';
import { type FieldsProps, Problem, patcher } from './AutomationTrigger';
import {
  canUseSession,
  DEFAULT_AGENT,
  hasTriggerProject,
  hasTriggerSession,
  IN_TRIGGER_PROJECT,
  isPinned,
  NO_PROJECT,
  withProject,
  withSession,
} from './form';
import { relativeText } from './labels';
import { useAutomations } from './useAutomationsStore';

const SESSIONS = [
  { value: 'ephemeral', icon: Clock },
  { value: 'new_session', icon: Plus },
  { value: 'existing_session', icon: ArrowRight },
] as const;

/**
 * @feature AutomationTargetFields
 * @invariants
 * - Where an automation works and who does it. Session, agent and model only matter for a prompt, so they only show then.
 * - Session is three choice cards; project, agent and model are one grouped list of rows. Everything is chosen and shown
 *   by name, and something deleted keeps its last name with a line that asks to choose again.
 * - Another project clears the chosen session (`withProject`).
 * @consumers `AutomationBuilder.tsx`
 */
export function AutomationTargetFields(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const { projects, sessionsOf } = useAutomations();
  const agentSettings = useAppSetting('agents');
  const patch = patcher(props);
  const problem = (field: 'project' | 'session' | 'agent'): string | null => {
    const key = props.problems[field];
    return key ? t(key) : null;
  };
  const lostName = (part: 'project' | 'session' | 'agent'): string | undefined => {
    if (!props.form.lost.includes(part)) return undefined;
    const name = props.form.names[part];
    return name
      ? t(`automation.deleted.${part}`, { name })
      : t(`automation.deleted.${part}.unnamed`);
  };

  const projectOptions = createMemo((): SelectOption[] => [
    ...(hasTriggerProject(props.form)
      ? [
          {
            value: IN_TRIGGER_PROJECT,
            label: t('automation.project.same'),
            detail: t('automation.project.sameHint'),
          },
        ]
      : []),
    ...projects().map(({ id, name }) => ({ value: id, label: name })),
    { value: NO_PROJECT, label: t('automation.project.none') },
  ]);
  const sessions = createMemo(() => (isPinned(props.form) ? sessionsOf(props.form.project) : []));
  const sessionOptions = createMemo((): SelectOption[] => [
    ...(hasTriggerSession(props.form)
      ? [{ value: TRIGGER_SESSION, label: t('automation.session.trigger') }]
      : []),
    ...sessions().map(({ id, name, updatedAt }) => ({
      value: id,
      label: name || t('automation.unnamed.session'),
      detail: relativeText(updatedAt),
    })),
  ]);
  const sessionText = (): string | undefined =>
    lostName('session') ??
    (props.form.threadId === ''
      ? t('automation.session.choose')
      : sessionOptions().some((option) => option.value === props.form.threadId)
        ? undefined
        : (props.form.names.session ?? t('automation.unnamed.session')));

  const agents = createMemo(() => {
    const settings = agentSettings.value();
    const menu = agentMenu(settings);
    // An agent that is off stays usable where it was chosen.
    const chosen = settings.agents.find((agent) => agent.id === props.form.agentId);
    return chosen && !menu.includes(chosen) ? [...menu, chosen] : menu;
  });
  const agent = createMemo(() => agents().find((entry) => entry.id === props.form.agentId));
  const agentOptions = createMemo((): SelectOption[] => [
    {
      value: DEFAULT_AGENT,
      label: t('automation.agent.default'),
      detail: t('automation.agent.defaultHint'),
    },
    ...agents().map((entry) => ({
      value: entry.id,
      label: entry.name,
      detail: entry.note || (entry.readOnly ? t('automation.agent.readOnly') : undefined),
      icon: () => <RoleGlyph icon={entry.icon} />,
    })),
  ]);
  const agentText = (): string | undefined =>
    lostName('agent') ??
    (agentOptions().some((option) => option.value === props.form.agentId)
      ? undefined
      : (props.form.names.agent ?? t('automation.unnamed.agent')));
  const sessionHint = (): string =>
    props.form.session === 'existing_session' && !canUseSession(props.form)
      ? t('automation.session.needsProject')
      : t(`automation.session.hint.${props.form.session}`);

  return (
    <div class="ura-auto-target">
      <Show when={props.form.action === 'prompt'}>
        <div class="ura-auto-field">
          <h2 class="ura-auto-panel-title">{t('automation.session')}</h2>
          <div class="ura-auto-choice-row" role="radiogroup" aria-label={t('automation.session')}>
            <For each={SESSIONS}>
              {(choice) => {
                const Icon = choice.icon;
                const disabled = (): boolean =>
                  choice.value === 'existing_session' && !canUseSession(props.form);
                return (
                  <UnstyledButton
                    variant="auto-choice-card"
                    role="radio"
                    aria-checked={props.form.session === choice.value ? 'true' : 'false'}
                    disabled={disabled()}
                    onClick={() => props.onEdit((form) => withSession(form, choice.value))}
                  >
                    <span class="ura-auto-choice-icon" aria-hidden="true">
                      <Icon class="stroke-icon w-3.5 h-3.5" />
                    </span>
                    <span class="ura-auto-choice-text">
                      <span class="ura-auto-choice-title">
                        {t(`automation.session.${choice.value}`)}
                      </span>
                      <span class="ura-auto-choice-sub">
                        {t(`automation.session.short.${choice.value}`)}
                      </span>
                    </span>
                  </UnstyledButton>
                );
              }}
            </For>
          </div>
          <Show when={problem('session')} fallback={<p class="ura-auto-hint">{sessionHint()}</p>}>
            {(text) => <Problem text={text()} />}
          </Show>
          <Show when={props.form.session === 'existing_session'}>
            <div class="ura-auto-inset-cell is-solo">
              <span class="ura-auto-row-icon" data-tone="sky" aria-hidden="true">
                <MessageSquare class="stroke-icon w-3.5 h-3.5" />
              </span>
              <div class="ura-auto-inset-select">
                <span class="ura-auto-row-label">{t('automation.session.choose')}</span>
                <Select
                  hideLabel
                  label={t('automation.session.choose')}
                  value={props.form.threadId}
                  displayValue={sessionText()}
                  options={sessionOptions()}
                  onChange={(threadId) =>
                    patch({
                      threadId,
                      lost: props.form.lost.filter((part) => part !== 'session'),
                    })
                  }
                />
              </div>
            </div>
          </Show>
        </div>
      </Show>

      <div class="ura-auto-inset-list">
        <div class="ura-auto-inset-cell">
          <span class="ura-auto-row-icon" data-tone="honey" aria-hidden="true">
            <Folder class="stroke-icon w-3.5 h-3.5" />
          </span>
          <div class="ura-auto-inset-select">
            <span class="ura-auto-row-label">{t('automation.project')}</span>
            <Select
              hideLabel
              label={t('automation.project')}
              value={props.form.project}
              displayValue={
                lostName('project') ??
                (projectOptions().some((option) => option.value === props.form.project)
                  ? undefined
                  : (props.form.names.project ?? t('automation.unnamed.project')))
              }
              options={projectOptions()}
              onChange={(project) => props.onEdit((form) => withProject(form, project))}
            />
            <Problem text={problem('project')} />
          </div>
        </div>

        <Show when={props.form.action === 'prompt'}>
          <div class="ura-auto-inset-cell">
            <span class="ura-auto-row-icon" data-tone="sky" aria-hidden="true">
              <Bot class="stroke-icon w-3.5 h-3.5" />
            </span>
            <div class="ura-auto-inset-select">
              <span class="ura-auto-row-label">{t('automation.agent')}</span>
              <Select
                hideLabel
                label={t('automation.agent')}
                value={props.form.agentId}
                displayValue={agentText()}
                options={agentOptions()}
                onChange={(agentId) =>
                  patch({ agentId, lost: props.form.lost.filter((part) => part !== 'agent') })
                }
              />
              <Problem text={problem('agent')} />
            </div>
          </div>

          <div class="ura-auto-inset-cell">
            <span class="ura-auto-row-icon" data-tone="violet" aria-hidden="true">
              <Rocket class="stroke-icon w-3.5 h-3.5" />
            </span>
            <div class="ura-auto-inset-select">
              <span class="ura-auto-row-label">{t('automation.model')}</span>
              <div class="ura-auto-model-row">
                <HarnessModelField
                  surface="row"
                  value={props.form.model ?? agent()?.model ?? null}
                  onChange={(model) => patch({ model })}
                />
                <Show when={props.form.model}>
                  <IconButton
                    ariaLabel={t('automation.model.reset')}
                    title={t('automation.model.reset')}
                    icon={<RotateCcw class="stroke-icon w-4 h-4" aria-hidden="true" />}
                    onClick={() => patch({ model: null })}
                  />
                </Show>
              </div>
            </div>
          </div>
        </Show>
      </div>
      <Show when={props.form.action === 'prompt'}>
        <p class="ura-auto-hint">
          {t(
            props.form.model
              ? 'automation.model.override'
              : agent()?.model
                ? 'automation.model.agent'
                : 'automation.model.default',
          )}
        </p>
      </Show>
    </div>
  );
}
