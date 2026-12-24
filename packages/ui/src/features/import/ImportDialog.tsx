import type { JSX } from '@solidjs/web';
import { IMPORT_SOURCES, type ImportProject, type ImportSource } from '@usagii/shared';
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import { Button, Checkbox, SegmentedControl } from '../../components/primitives';
import { createPrimitiveId, usePrimitiveTranslate } from '../../components/primitives/shared';
import { cn } from '../../lib/cn';
import type { ImportSession, ImportState } from '../../lib/import-session';
import { InlineAlert } from '../../primitives/controls/InlineAlert';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { Badge } from '../../primitives/display/Badge';
import { EmptyState } from '../../primitives/display/EmptyState';
import { ProgressBar } from '../../primitives/display/ProgressBar';

/** Product names; the same in every language. */
const SOURCE_NAMES: Readonly<Record<ImportSource, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
  'copilot-cli': 'Copilot',
  'deepseek-harness': 'DeepSeek Harness',
  'codebuddy-code': 'CodeBuddy',
  pi: 'Pi',
};
const namesOf = (sources: readonly ImportSource[]): string =>
  sources.map((source) => SOURCE_NAMES[source]).join(', ');

const keyOf = (project: ImportProject): string => project.folder ?? '';
const nameOf = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;

type PickState = Extract<ImportState, { phase: 'pick' }>;
type Counted = 'import.chats' | 'import.projects';

function useCount(): (key: Counted, count: number) => string {
  const t = usePrimitiveTranslate();
  return (key, count) => t(count === 1 ? `${key}.one` : `${key}.many`, { count });
}

export interface ImportDialogProps {
  readonly session: ImportSession;
  readonly onClose: () => void;
}

/**
 * @primitive ImportDialog (feature view registered as `import-chats` in `ModalRegistry`)
 * @invariants
 * - Whoever opens it calls `session.scan()`, which searches again unless an import is running.
 * - Nothing is selected at first. Projects that can't be imported stay listed with the reason.
 * - Closing it never stops an import; only Stop does.
 * @consumers `AppShell` modal registry, `packages/ui/test/import-dialog.test.tsx`
 */
export function ImportDialog(props: ImportDialogProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const state = (): ImportState => props.session.state();
  const inPhase = <P extends ImportState['phase']>(phase: P) => {
    const now = state();
    return now.phase === phase ? (now as Extract<ImportState, { phase: P }>) : undefined;
  };

  return (
    <Switch
      fallback={
        <div class="ura-import-wait" role="status">
          <ProgressBar value={undefined} ariaLabel={t('import.scanning')} />
          <p class="m-0 text-body text-fg-secondary">{t('import.scanning')}</p>
        </div>
      }
    >
      <Match when={inPhase('scanFailed')}>
        <InlineAlert
          message={t('import.scanFailed')}
          action={
            <Button size="xs" variant="secondary" onClick={() => props.session.scan()}>
              {t('import.retry')}
            </Button>
          }
        />
      </Match>
      <Match when={inPhase('pick')}>
        {(pick) => <PickView state={pick()} session={props.session} onClose={props.onClose} />}
      </Match>
      <Match when={inPhase('importing')}>
        {(run) => (
          <div class="flex flex-col gap-4 pt-3">
            <div class="flex flex-col gap-2">
              <ProgressBar
                value={run().total > 0 ? (run().done / run().total) * 100 : undefined}
                ariaLabel={t('import.running')}
              />
              <p class="m-0 text-body text-fg-primary tabular-nums">
                {t('import.progress', { done: run().done, total: run().total })}
              </p>
            </div>
            <p class="m-0 text-caption text-fg-secondary">{t('import.keepWorking')}</p>
            <div class="flex justify-end">
              <Button
                variant="secondary"
                disabled={run().stopping}
                onClick={() => props.session.stop()}
              >
                {t(run().stopping ? 'import.stopping' : 'import.stop')}
              </Button>
            </div>
          </div>
        )}
      </Match>
      <Match when={inPhase('done')}>
        {(done) => (
          <div class="flex flex-col gap-4 pt-3">
            <h3 class="m-0 text-body font-heading text-fg-primary" role="status">
              {t(done().result.stopped ? 'import.stopped' : 'import.finished')}
            </h3>
            <dl class="ura-import-result text-body">
              <dt>{t('import.projectsAdded')}</dt>
              <dd>{done().result.projects}</dd>
              <dt>{t('import.chatsAdded')}</dt>
              <dd>{done().result.chats}</dd>
              <Show when={done().result.skipped > 0}>
                <dt>{t('import.skipped')}</dt>
                <dd>{done().result.skipped}</dd>
              </Show>
              <Show when={done().result.failed > 0}>
                <dt>{t('import.failed')}</dt>
                <dd>{done().result.failed}</dd>
              </Show>
            </dl>
            <p class="m-0 text-caption text-fg-secondary">{t('import.doneNote')}</p>
            <div class="flex justify-end">
              <Button variant="primary" onClick={() => props.onClose()}>
                {t('import.done')}
              </Button>
            </div>
          </div>
        )}
      </Match>
    </Switch>
  );
}

function PickView(props: {
  readonly state: PickState;
  readonly session: ImportSession;
  readonly onClose: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const count = useCount();
  const [recentOnly, setRecentOnly] = createSignal(true);
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());

  const chatsOf = (project: ImportProject): number =>
    recentOnly() ? project.recentChats : project.chats;
  const canPick = (project: ImportProject): boolean => project.exists && chatsOf(project) > 0;
  /** A project whose new chats are all older is only listed under "All chats". */
  const listed = createMemo(() =>
    props.state.projects.filter((project) => chatsOf(project) > 0 || project.chats === 0),
  );
  const pickable = createMemo(() => listed().filter(canPick));
  const chosen = createMemo(() => pickable().filter((project) => picked().has(keyOf(project))));
  const total = createMemo(() => chosen().reduce((sum, project) => sum + chatsOf(project), 0));
  const allChosen = (): boolean => pickable().length > 0 && chosen().length === pickable().length;

  const toggle = (project: ImportProject, on: boolean): void => {
    setPicked((now) => {
      const next = new Set(now);
      if (on) next.add(keyOf(project));
      else next.delete(keyOf(project));
      return next;
    });
  };

  return (
    <div class="flex flex-col gap-3">
      <Show when={props.state.failedSources.length > 0}>
        <InlineAlert
          tone="warning"
          message={t('import.failedSources', { names: namesOf(props.state.failedSources) })}
        />
      </Show>
      <Show
        when={props.state.projects.length > 0}
        fallback={
          <EmptyState
            compact
            title={t('import.emptyTitle')}
            description={t('import.empty', { names: namesOf(IMPORT_SOURCES) })}
          />
        }
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <Checkbox
            label={t('import.selectAll')}
            checked={allChosen()}
            indeterminate={chosen().length > 0 && !allChosen()}
            disabled={pickable().length === 0}
            onChange={(on) => setPicked(new Set(on ? pickable().map(keyOf) : []))}
          />
          <SegmentedControl
            compact
            ariaLabel={t('import.range')}
            value={recentOnly() ? 'recent' : 'all'}
            options={[
              { value: 'recent', label: t('import.recent') },
              { value: 'all', label: t('import.all') },
            ]}
            onChange={(value) => setRecentOnly(value === 'recent')}
          />
        </div>
        <Show
          when={listed().length > 0}
          fallback={
            <p class="m-0 py-6 text-center text-body text-fg-secondary">{t('import.noRecent')}</p>
          }
        >
          <div class="ura-import-list flex flex-col">
            <SmartScrollArea class="flex-1 min-h-0" ariaLabel={t('import.title')}>
              <ul class="m-0 p-0 list-none flex flex-col">
                <For each={listed()} keyed={keyOf}>
                  {(project) => (
                    <ProjectRow
                      project={project()}
                      chats={chatsOf(project())}
                      enabled={canPick(project())}
                      checked={canPick(project()) && picked().has(keyOf(project()))}
                      onChange={(on) => toggle(project(), on)}
                    />
                  )}
                </For>
              </ul>
            </SmartScrollArea>
          </div>
        </Show>
      </Show>
      <div class="flex flex-wrap items-center justify-end gap-2 ura-divider-t pt-3">
        <p class="m-0 mr-auto text-caption text-fg-secondary tabular-nums" role="status">
          {chosen().length === 0
            ? t('import.none')
            : t('import.picked', {
                chats: count('import.chats', total()),
                projects: count('import.projects', chosen().length),
              })}
        </p>
        <Button variant="ghost" onClick={() => props.onClose()}>
          {t('import.cancel')}
        </Button>
        <Button
          variant="primary"
          disabled={chosen().length === 0}
          onClick={() =>
            props.session.start(
              chosen().map((project) => project.folder),
              recentOnly(),
              total(),
            )
          }
        >
          {t('import.start')}
        </Button>
      </div>
    </div>
  );
}

function ProjectRow(props: {
  readonly project: ImportProject;
  readonly chats: number;
  readonly enabled: boolean;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const count = useCount();
  const id = createPrimitiveId('import-row');
  const name = (): string =>
    props.project.folder === null ? t('import.loose') : nameOf(props.project.folder);
  /** How many chats it has, or why it can't be imported. */
  const note = (): string => {
    const { exists, chats, imported, unreadable } = props.project;
    if (chats === 0 && imported > 0) return t('import.imported');
    if (chats === 0) return t('import.unreadable');
    if (!exists) return t('import.gone');
    const text = count('import.chats', props.chats);
    return unreadable > 0 ? `${text}, ${t('import.unreadableSome', { count: unreadable })}` : text;
  };

  return (
    <li class={cn('ura-import-row', !props.enabled && 'text-fg-disabled')}>
      <Checkbox
        id={id}
        ariaLabel={`${name()}, ${note()}`}
        checked={props.checked}
        disabled={!props.enabled}
        onChange={props.onChange}
      />
      <label
        for={id}
        class={cn('ura-import-row-text', props.enabled && 'cursor-pointer')}
        title={props.project.folder ?? undefined}
      >
        <span class="flex flex-wrap items-center gap-1.5 min-w-0">
          <span class="truncate text-body font-label">{name()}</span>
          <For each={props.project.sources}>
            {(source) => (
              <Badge size="xs" showIcon={false}>
                {SOURCE_NAMES[source]}
              </Badge>
            )}
          </For>
        </span>
        <span class="truncate text-caption text-fg-secondary">
          {props.project.folder ?? t('import.looseDesc')}
        </span>
      </label>
      <span class="shrink-0 text-caption text-fg-secondary tabular-nums">{note()}</span>
    </li>
  );
}
