import type { JSX } from '@solidjs/web';
import { agentMenu, TRIGGER_SESSION } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { useAppSetting } from '../../lib/app-settings';
import { HarnessModelField } from '../../pages/settings/shared/HarnessModelField';
import { RoleGlyph } from '../../pages/settings/shared/RoleTile';
import {
  Collapse,
  IconButton,
  PickRow,
  SegmentedControl,
  Select,
  type SelectOption,
  usePrimitiveTranslate,
} from '../../primitives';
import {
  ArrowRight,
  Bot,
  Clock,
  Cpu,
  Folder,
  MessageSquare,
  Plus,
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
 * - One card, like the When tab: the session kind with a line about it, then a `PickRow` for each thing to choose. Everything is chosen and shown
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
  const pickedSession = (): SelectOption | undefined =>
    sessionOptions().find((option) => option.value === props.form.threadId);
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
    <div class="ura-auto-stage">
      <Show when={props.form.action === 'prompt'}>
        <div class="ura-auto-stage-main">
          <SegmentedControl
            ariaLabel={t('automation.session')}
            look="pill"
            options={SESSIONS.map(({ value, icon: Icon }) => ({
              value,
              label: t(`automation.session.${value}`),
              icon: () => <Icon class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />,
              disabled: value === 'existing_session' && !canUseSession(props.form),
            }))}
            value={props.form.session}
            onChange={(session) => props.onEdit((form) => withSession(form, session))}
          />
          <div class="ura-auto-where-note" aria-live="polite">
            <Show when={problem('session')} fallback={<p class="ura-auto-hint">{sessionHint()}</p>}>
              {(text) => <Problem text={text()} />}
            </Show>
          </div>
        </div>
      </Show>
      <div class="ura-auto-picks">
        <Collapse
          lazy
          open={props.form.action === 'prompt' && props.form.session === 'existing_session'}
        >
          <PickRow
            icon={<MessageSquare class="stroke-icon" />}
            label={t('automation.session')}
            note={pickedSession()?.detail}
          >
            <Select
              hideLabel
              label={t('automation.session.choose')}
              value={props.form.threadId}
              displayValue={sessionText()}
              options={sessionOptions()}
              onChange={(threadId) =>
                patch({ threadId, lost: props.form.lost.filter((part) => part !== 'session') })
              }
            />
          </PickRow>
        </Collapse>
        <PickRow
          icon={<Folder class="stroke-icon" />}
          label={t('automation.project')}
          note={problem('project') && <Problem text={problem('project')} />}
        >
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
        </PickRow>
        <Show when={props.form.action === 'prompt'}>
          <PickRow
            icon={<Bot class="stroke-icon" />}
            label={t('automation.agent')}
            note={problem('agent') && <Problem text={problem('agent')} />}
          >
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
          </PickRow>
          <PickRow
            icon={<Cpu class="stroke-icon" />}
            label={t('automation.model')}
            note={t(
              props.form.model
                ? 'automation.model.override'
                : agent()?.model
                  ? 'automation.model.agent'
                  : 'automation.model.default',
            )}
          >
            <div class="ura-auto-model-row">
              <HarnessModelField
                surface="row"
                placeholder={t('automation.model.none')}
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
          </PickRow>
        </Show>
      </div>
    </div>
  );
}
