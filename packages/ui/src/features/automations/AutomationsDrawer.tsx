import type { JSX } from '@solidjs/web';
import type { AutomationRunView, AutomationView } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import {
  EmptyState,
  IconButton,
  InlineAlert,
  PillButton,
  Switch,
  UnstyledButton,
  usePrimitiveTranslate,
} from '../../primitives';
import {
  CancelCircle,
  CircleCheck,
  Clock,
  Minus,
  Pause,
  Play,
  Plus,
  SecurityWarning,
  Workflow,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { spawnToast } from '../../primitives/shared';
import { KindIcon } from './KindIcon';
import {
  failureText,
  missingText,
  momentText,
  relativeText,
  runText,
  triggerText,
  whereText,
} from './labels';
import { useAutomations } from './useAutomationsStore';

const RUN_ICONS = {
  queued: Clock,
  running: Play,
  waiting: Pause,
  succeeded: CircleCheck,
  failed: CancelCircle,
  skipped: Minus,
  cancelled: CancelCircle,
} as const;

function RunIcon(props: { readonly status: AutomationRunView['status'] }): JSX.Element {
  return (
    <Show when={RUN_ICONS[props.status]} keyed>
      {(Icon) => (
        <Icon
          class="stroke-icon ura-auto-glyph"
          data-run-status={props.status}
          aria-hidden="true"
        />
      )}
    </Show>
  );
}

/** Shows what went wrong as a toast, for actions without a place of their own for it. */
function useReport(): (work: Promise<string | null>) => Promise<void> {
  const t = usePrimitiveTranslate();
  return async (work) => {
    const failed = await work;
    if (failed) spawnToast('error', failureText(t, failed));
  };
}

function RunRow(props: { readonly run: AutomationRunView }): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, openSession } = useAutomations();
  const report = useReport();
  const canOpen = (): boolean =>
    props.run.threadId !== null &&
    props.run.session !== null &&
    props.run.session.state !== 'deleted';

  return (
    <li class="ura-auto-run">
      <RunIcon status={props.run.status} />
      <div class="ura-auto-run-text">
        <span>{runText(t, props.run)}</span>
        <span class="ura-auto-muted">{momentText(props.run.startedAt)}</span>
        <Show when={props.run.status === 'failed' && props.run.output}>
          {(output) => <code class="ura-auto-output">{output()}</code>}
        </Show>
        <Show when={props.run.target?.worktreePath}>
          {(path) => (
            <span class="ura-auto-muted">{t('automation.worktree', { path: path() })}</span>
          )}
        </Show>
        <Show when={canOpen()}>
          <span class="ura-auto-run-actions">
            <UnstyledButton
              variant="inline-link"
              onClick={() => openSession(props.run.threadId ?? '')}
            >
              {t('automation.openSession')}
            </UnstyledButton>
            <Show when={props.run.session?.state === 'temporary'}>
              <UnstyledButton
                variant="inline-link"
                onClick={() => void report(store.keepRun(props.run.id))}
              >
                {t('automation.keepSession')}
              </UnstyledButton>
            </Show>
          </span>
        </Show>
      </div>
    </li>
  );
}

function RuleStatus(props: { readonly view: AutomationView }): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store } = useAutomations();
  const missing = (): string | null => missingText(t, props.view);
  const last = (): AutomationRunView | undefined => store.runsOf(props.view.id)?.[0];
  const text = (): string => {
    if (!props.view.enabled) return t('automation.off');
    if (store.pausedBy()) return t('automation.pausedShort');
    if (props.view.nextRunAt !== null) return relativeText(props.view.nextRunAt);
    const run = last();
    if (run) return runText(t, run);
    return props.view.lastRunAt === null
      ? t('automation.notRun')
      : relativeText(props.view.lastRunAt);
  };
  // The next run where one is planned, else how the last one went.
  const planned = (): boolean =>
    props.view.enabled && !store.pausedBy() && props.view.nextRunAt !== null;
  const shownRun = (): AutomationRunView | undefined =>
    props.view.enabled && !store.pausedBy() && !planned() ? last() : undefined;
  return (
    <Show
      when={missing()}
      fallback={
        <span class="ura-auto-line">
          <Show when={planned()}>
            <Clock class="stroke-icon ura-auto-glyph" aria-hidden="true" />
          </Show>
          <Show when={shownRun()}>{(run) => <RunIcon status={run().status} />}</Show>
          {text()}
        </span>
      }
    >
      {(warning) => (
        <span class="ura-auto-line ura-auto-warning">
          <SecurityWarning class="stroke-icon ura-auto-glyph" aria-hidden="true" />
          {warning()}
        </span>
      )}
    </Show>
  );
}

function RuleRow(props: {
  readonly view: AutomationView;
  readonly open: boolean;
  readonly onSelect: () => void;
  readonly onRun: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store } = useAutomations();
  const report = useReport();
  const regionId = (): string => `automation-runs-${props.view.id}`;

  return (
    <li
      class="ura-auto-rule"
      data-selected={store.editor()?.id === props.view.id ? 'true' : undefined}
      data-off={props.view.enabled ? undefined : 'true'}
    >
      <div class="ura-auto-rule-top">
        <UnstyledButton
          variant="summary-row"
          aria-expanded={props.open ? 'true' : 'false'}
          aria-controls={regionId()}
          onClick={props.onSelect}
        >
          <span class="ura-auto-name">{props.view.name}</span>
          <span class="ura-auto-line">
            <KindIcon kind={props.view.trigger.kind} />
            <span class="truncate">{triggerText(t, props.view.trigger)}</span>
          </span>
          <span class="ura-auto-line" title={whereText(t, props.view, props.view.resolved)}>
            <span class="truncate">
              {whereText(t, props.view, props.view.resolved, { short: true })}
            </span>
          </span>
          <RuleStatus view={props.view} />
        </UnstyledButton>
        <IconButton
          size="sm"
          ariaLabel={t('automation.runNowNamed', { name: props.view.name })}
          title={t('automation.runNow')}
          icon={<Play class="stroke-icon w-4 h-4" aria-hidden="true" />}
          onClick={props.onRun}
        />
        <Switch
          ariaLabel={props.view.name}
          checked={props.view.enabled}
          onChange={(enabled) => void report(store.toggle(props.view.id, enabled))}
        />
      </div>
      <Collapse open={props.open} lazy id={regionId()}>
        <ul class="ura-auto-runs">
          <For
            each={store.runsOf(props.view.id) ?? []}
            keyed={(run) => run.id}
            fallback={<li class="ura-auto-muted">{t('automation.noRuns')}</li>}
          >
            {(run) => <RunRow run={run()} />}
          </For>
        </ul>
      </Collapse>
    </li>
  );
}

/** Pause all and New, for the drawer's header. */
export function AutomationsHeaderActions(): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, currentProject, showBuilder } = useAutomations();
  const report = useReport();
  const paused = (): boolean => store.pausedBy() !== null;
  return (
    <>
      <IconButton
        size="sm"
        active={paused()}
        disabled={!store.loaded()}
        ariaLabel={t(paused() ? 'automation.resumeAll' : 'automation.pauseAll')}
        icon={<Pause class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => void report(store.setPaused(!paused()))}
      />
      <IconButton
        size="sm"
        ariaLabel={t('automation.new')}
        icon={<Plus class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => {
          store.openNew(currentProject());
          showBuilder();
        }}
      />
    </>
  );
}

/**
 * @feature AutomationsDrawer
 * @invariants
 * - Lists every automation with what starts it, where it works and what happens next. A click opens it in the builder
 *   and folds its last runs open.
 * - A rule that lost its project, session or agent says so in place of its next run.
 * - Runs load when a row is opened, then follow `automations.run` events.
 * @consumers `shellAutomations.tsx` (the `automation` drawer)
 */
export function AutomationsDrawer(): JSX.Element {
  const t = usePrimitiveTranslate();
  const { store, currentProject, showBuilder, closeBuilder } = useAutomations();
  const report = useReport();
  const [openId, setOpenId] = createSignal<string | null>(null);
  const paused = createMemo(() => store.pausedBy());

  createEffect(
    () => undefined,
    () => store.load(),
  );

  const openRuns = (id: string): void => {
    setOpenId(id);
    if (!store.runsOf(id)) void store.loadRuns(id);
  };
  const select = (view: AutomationView): void => {
    const editor = store.editor();
    if (editor?.id === view.id && editor.proposalId === null) {
      setOpenId(null);
      store.closeEditor();
      closeBuilder();
      return;
    }
    openRuns(view.id);
    store.openRule(view);
    showBuilder();
  };
  const create = (): void => {
    store.openNew(currentProject());
    showBuilder();
  };

  return (
    <div class="ura-auto-drawer">
      <Show when={paused()}>
        {(by) => (
          <InlineAlert
            tone="warning"
            message={t(`automation.paused.${by()}`)}
            action={
              <PillButton size="xs" onClick={() => void report(store.setPaused(false))}>
                {t('automation.resumeAll')}
              </PillButton>
            }
          />
        )}
      </Show>
      <Show when={store.error()}>
        <InlineAlert
          message={t('automation.loadFailed')}
          action={
            <PillButton size="xs" onClick={store.load}>
              {t('automation.retry')}
            </PillButton>
          }
        />
      </Show>
      <Show when={store.loaded() && store.list().length === 0}>
        <EmptyState
          compact
          icon={<Workflow class="stroke-icon w-5 h-5" aria-hidden="true" />}
          title={t('automation.empty.title')}
          description={t('automation.empty.text')}
          action={
            <PillButton size="sm" variant="primary" onClick={create}>
              {t('automation.new')}
            </PillButton>
          }
        />
      </Show>
      <ul class="ura-auto-rules">
        <For each={store.list()} keyed={(view) => view.id}>
          {(view) => (
            <RuleRow
              view={view()}
              open={openId() === view().id}
              onSelect={() => select(view())}
              onRun={() => {
                openRuns(view().id);
                void report(store.run(view().id));
              }}
            />
          )}
        </For>
      </ul>
    </div>
  );
}
