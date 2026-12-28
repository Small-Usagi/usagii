import type { JSX } from '@solidjs/web';
import {
  AGENT_HOOK_DEFAULT_TIMEOUT_MS,
  AGENT_HOOK_MAX_RULES,
  type AgentHookAction,
  type AgentHookEvent,
  type AgentHookRule,
  type SubagentProfile,
} from '@usagii/shared';
import { createSignal, For, Show, untrack } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { Button, SegmentedControl, Select, usePrimitiveTranslate } from '../../../primitives';
import { IconButton, NumberStepper } from '../../../primitives/controls';
import { DashedAddButton } from '../../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import {
  Clock,
  Filter,
  ListChecks,
  Lock,
  Pencil,
  Terminal,
  Wrench,
  X,
  Zap,
} from '../../../primitives/icon';
import { FieldRow, rowIcon } from '../shared/SettingsRows';

const HOOK_EVENTS: readonly AgentHookEvent[] = [
  'onBeforeToolCall',
  'onFileMutated',
  'onTurnCompleted',
];
const HOOK_ACTIONS: readonly AgentHookAction[] = ['command', 'auto-fix', 'block'];

const newHook = (): AgentHookRule => ({
  event: 'onFileMutated',
  action: 'command',
  matcher: '',
  command: '',
  timeoutMs: AGENT_HOOK_DEFAULT_TIMEOUT_MS,
});

/** The hooks of a role: the list, and one form for a new or an edited hook. */
export function RoleHooks(props: {
  readonly id: string;
  readonly profile: SubagentProfile;
  readonly patch: (change: Pick<Partial<SubagentProfile>, 'hooks'>) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const hooks = (): readonly AgentHookRule[] => props.profile.hooks ?? [];
  const [form, setForm] = createSignal<{
    readonly isNew: boolean;
    readonly rule: AgentHookRule;
    readonly key: number;
  }>();
  let seq = 0;
  /** Which hook the form saves to; moves up when a hook above it is removed. */
  let editing: number | null = null;
  const openForm = (rule: AgentHookRule, index: number | null): void => {
    seq += 1;
    editing = index;
    setForm({ rule, isNew: index === null, key: seq });
  };
  const full = (): boolean => hooks().length >= AGENT_HOOK_MAX_RULES;
  const save = (rule: AgentHookRule): void => {
    const next = [...hooks()];
    if (editing === null) next.push(rule);
    else next[editing] = rule;
    props.patch({ hooks: next });
    setForm(undefined);
  };
  const remove = (index: number): void => {
    const next = [...hooks()];
    next.splice(index, 1);
    props.patch({ hooks: next.length > 0 ? next : undefined });
    if (editing === index) setForm(undefined);
    else if (editing !== null && index < editing) editing -= 1;
  };
  const actionKey = (action: AgentHookAction): CatalogKey =>
    `subagentsPage.hook.action.${action}` as CatalogKey;
  return (
    <section id={props.id} class="ura-set-section" aria-labelledby="ura-set-h-role-hooks">
      <div class="ura-set-section-head">
        <h3 id="ura-set-h-role-hooks" class="ura-set-section-title">
          {t('subagentsPage.hooks.title')}
        </h3>
        <p class="ura-set-section-note">{t('subagentsPage.hooks.note')}</p>
      </div>
      <Show when={hooks().length > 0 || form() === undefined}>
        <PropertyGroup label={t('subagentsPage.hooks.title')}>
          <For each={hooks()}>
            {(hook, index) => (
              <PropertyRow
                label={t(`subagentsPage.hook.event.${hook.event}` as CatalogKey)}
                description={
                  <span class="ura-set-status-line">
                    <span>{t(actionKey(hook.action))}</span>
                    <Show when={hook.action !== 'block' && hook.command}>
                      <code>{hook.command}</code>
                    </Show>
                    <Show when={hook.matcher}>
                      {(matcher) => (
                        <span>{t('subagentsPage.hooks.onlyFor', { matcher: matcher() })}</span>
                      )}
                    </Show>
                  </span>
                }
                leading={rowIcon(
                  hook.action === 'block' ? Lock : hook.action === 'auto-fix' ? Wrench : ListChecks,
                )}
              >
                <IconButton
                  ariaLabel={t('subagentsPage.hooks.editAria')}
                  dataTooltip={t('subagentsPage.hooks.editTip')}
                  icon={<Pencil class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => openForm({ ...hook }, index())}
                />
                <IconButton
                  ariaLabel={t('subagentsPage.hooks.removeAria')}
                  dataTooltip={t('subagentsPage.hooks.removeTip')}
                  icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => remove(index())}
                />
              </PropertyRow>
            )}
          </For>
          <DashedAddButton
            label={t('subagentsPage.hooks.add')}
            empty={hooks().length === 0}
            emptyTitle={t('subagentsPage.hooks.empty')}
            emptyDescription={t('subagentsPage.hooks.emptyInfo')}
            hidden={form() !== undefined || full()}
            onClick={() => openForm(newHook(), null)}
          />
        </PropertyGroup>
      </Show>
      <Show when={form()} keyed>
        {(state) => (
          <HookForm
            rule={state.rule}
            isNew={state.isNew}
            onCancel={() => setForm(undefined)}
            onSave={save}
          />
        )}
      </Show>
    </section>
  );
}

function HookForm(props: {
  readonly rule: AgentHookRule;
  readonly isNew: boolean;
  readonly onCancel: () => void;
  readonly onSave: (rule: AgentHookRule) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [event, setEvent] = createSignal<AgentHookEvent>(props.rule.event);
  const [action, setAction] = createSignal<AgentHookAction>(props.rule.action);
  const [matcher, setMatcher] = createSignal(props.rule.matcher ?? '');
  const [command, setCommand] = createSignal(props.rule.command ?? '');
  const [seconds, setSeconds] = createSignal(
    Math.max(1, Math.round((props.rule.timeoutMs ?? AGENT_HOOK_DEFAULT_TIMEOUT_MS) / 1000)),
  );
  const [tried, setTried] = createSignal(false);
  const needsCommand = (): boolean => action() !== 'block';
  const missing = (): boolean => needsCommand() && command().trim() === '';
  const actionInfo = (): string => t(`subagentsPage.hook.action.${action()}.info` as CatalogKey);
  return (
    <div class="ura-set-hook-form ura-set-page-in">
      <PropertyGroup
        label={props.isNew ? t('subagentsPage.hook.new') : t('subagentsPage.hook.edit')}
      >
        <PropertyRow
          label={t('subagentsPage.hook.when')}
          description={t('subagentsPage.hook.when.info')}
          leading={rowIcon(Zap)}
        >
          <Select<AgentHookEvent>
            label={t('subagentsPage.hook.when')}
            hideLabel
            value={event()}
            options={HOOK_EVENTS.map((value) => ({
              value,
              label: t(`subagentsPage.hook.event.${value}` as CatalogKey),
            }))}
            onChange={(next) => setEvent(next)}
          />
        </PropertyRow>
        <Show when={event() !== 'onTurnCompleted'}>
          <FieldRow
            label={t('subagentsPage.hook.matcher.label')}
            description={t(
              event() === 'onFileMutated'
                ? 'subagentsPage.hook.matcher.fileInfo'
                : 'subagentsPage.hook.matcher.toolInfo',
            )}
            settingId="subagents.hook.matcher"
            glyph={Filter}
            monospace
            value={untrack(matcher)}
            placeholder={t(
              event() === 'onFileMutated'
                ? 'subagentsPage.hook.matcher.placeholderFile'
                : 'subagentsPage.hook.matcher.placeholderTool',
            )}
            onSave={() => undefined}
            onDraft={setMatcher}
          />
        </Show>
        <PropertyRow
          label={t('subagentsPage.hook.do')}
          description={actionInfo()}
          leading={rowIcon(Wrench)}
        >
          <SegmentedControl<AgentHookAction>
            ariaLabel={t('subagentsPage.hook.do')}
            value={action()}
            options={HOOK_ACTIONS.map((value) => ({
              value,
              label: t(`subagentsPage.hook.action.${value}` as CatalogKey),
            }))}
            onChange={(next) => setAction(next)}
          />
        </PropertyRow>
        <Show when={needsCommand()}>
          <FieldRow
            label={t('subagentsPage.hook.command.label')}
            description={t('subagentsPage.hook.command.info')}
            settingId="subagents.hook.command"
            glyph={Terminal}
            monospace
            value={untrack(command)}
            placeholder={t('subagentsPage.hook.command.placeholder')}
            error={tried() && missing() ? t('subagentsPage.hook.command.missing') : undefined}
            onSave={() => undefined}
            onDraft={setCommand}
          />
          <PropertyRow
            label={t('subagentsPage.hook.timeout.label')}
            description={t('subagentsPage.hook.timeout.info')}
            leading={rowIcon(Clock)}
          >
            <NumberStepper
              ariaLabel={t('subagentsPage.hook.timeout.label')}
              value={seconds()}
              min={1}
              max={600}
              step={5}
              unit={t('subagentsPage.hook.timeout.unit')}
              onChange={(next) => setSeconds(next)}
            />
          </PropertyRow>
        </Show>
      </PropertyGroup>
      <div class="ura-set-hook-actions">
        <Button variant="ghost" onClick={() => props.onCancel()}>
          {t('subagentsPage.cancel')}
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            setTried(true);
            if (missing()) return;
            const rule: AgentHookRule = {
              event: event(),
              action: action(),
              timeoutMs: seconds() * 1000,
              // A turn hook has no filter field, but an imported one can have a filter: keep it.
              ...((event() !== 'onTurnCompleted' || props.rule.event === 'onTurnCompleted') &&
              matcher().trim() !== ''
                ? { matcher: matcher().trim() }
                : {}),
              ...(needsCommand() ? { command: command().trim() } : {}),
            };
            props.onSave(rule);
          }}
        >
          {props.isNew ? t('subagentsPage.hooks.add') : t('subagentsPage.save')}
        </Button>
      </div>
    </div>
  );
}
