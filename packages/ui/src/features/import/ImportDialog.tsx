import type { JSX } from '@solidjs/web';
import { IMPORT_SOURCES, type ImportProject, type ImportSource } from '@usagii/shared';
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import { HarnessLogo } from '../../lib/HarnessLogo';
import type { ImportedProject, ImportSession, ImportState } from '../../lib/import-session';
import { Button } from '../../primitives/controls/Button';
import { Checkbox } from '../../primitives/controls/Checkbox';
import { InlineAlert } from '../../primitives/controls/InlineAlert';
import { Input } from '../../primitives/controls/Input';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { EmptyState } from '../../primitives/display/EmptyState';
import { ProgressBar } from '../../primitives/display/ProgressBar';
import { Check, ChevronRight, Layers } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { createPrimitiveId, usePrimitiveTranslate } from '../../primitives/shared';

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

type Folder = { readonly folder: string | null; readonly sources: readonly ImportSource[] };
const keyOf = (project: Folder): string => project.folder ?? '';
const nameOf = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
/** `C:\Users\me\code\app` reads as `~\code\app`. */
const shortPath = (folder: string): string =>
  folder.replace(/^(?:[a-z]:\\users\\[^\\]+|\/home\/[^/]+|\/users\/[^/]+)(?=[\\/])/i, '~');

function useCount(): (key: 'import.chats' | 'import.projects', count: number) => string {
  const t = usePrimitiveTranslate();
  return (key, count) => t(count === 1 ? `${key}.one` : `${key}.many`, { count });
}

export interface ImportDialogProps {
  readonly session: ImportSession;
  /** Whether a project has an imported chat to open. */
  readonly canOpen: (folder: string | null) => boolean;
  readonly onOpen: (folder: string | null) => void;
  readonly onClose: () => void;
}

/**
 * @feature ImportDialog (feature view registered as `import-chats` in `ModalRegistry`, layout `flush`)
 * @invariants
 * - Whoever opens it calls `session.scan()`, which searches again unless an import is running.
 * - Agents on the left narrow the projects on the right, in every step; the frame keeps its size.
 * - Nothing is selected at first. Projects that can't be imported are folded away with the reason.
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
          <ProgressBar value={undefined} tone="accent" ariaLabel={t('import.scanning')} />
          <p class="m-0 text-center text-fg-secondary">{t('import.scanning')}</p>
        </div>
      }
    >
      <Match when={inPhase('scanFailed')}>
        <div class="ura-import-wait">
          <EmptyState
            compact
            description={t('import.scanFailed')}
            action={
              <Button size="sm" variant="secondary" onClick={() => props.session.scan()}>
                {t('import.retry')}
              </Button>
            }
          />
        </div>
      </Match>
      <Match when={inPhase('pick')}>
        {(pick) => (
          <Show
            when={pick().projects.length > 0}
            fallback={
              <div class="ura-import-wait">
                <EmptyState
                  compact
                  title={t('import.emptyTitle')}
                  description={t('import.empty', { names: namesOf(IMPORT_SOURCES) })}
                />
              </div>
            }
          >
            <PickView state={pick()} session={props.session} onClose={props.onClose} />
          </Show>
        )}
      </Match>
      <Match when={inPhase('importing')}>
        {(run) => (
          <>
            <ImportedList projects={run().projects} canOpen={() => false} onOpen={props.onOpen} />
            <div class="ura-import-foot">
              <div class="flex-1 min-w-0 min-h-0 flex flex-col gap-2">
                <ProgressBar
                  tone="accent"
                  value={run().total > 0 ? (run().done / run().total) * 100 : undefined}
                  ariaLabel={t('import.running')}
                />
                <p class="m-0 text-caption text-fg-secondary tabular-nums">
                  {t('import.progress', { done: run().done, total: run().total })}
                </p>
              </div>
              <Button
                variant="ghost"
                disabled={run().stopping}
                onClick={() => props.session.stop()}
              >
                {t(run().stopping ? 'import.stopping' : 'import.stop')}
              </Button>
              <Button variant="secondary" onClick={() => props.onClose()}>
                {t('import.keepWorking')}
              </Button>
            </div>
          </>
        )}
      </Match>
      <Match when={inPhase('done')}>
        {(done) => (
          <>
            <ImportedList
              finished
              projects={done().projects.filter((project) => project.added > 0)}
              canOpen={props.canOpen}
              onOpen={props.onOpen}
            />
            <div class="ura-import-foot">
              <DoneSummary state={done()} />
              <Button variant="primary" onClick={() => props.onClose()}>
                {t('import.done')}
              </Button>
            </div>
          </>
        )}
      </Match>
    </Switch>
  );
}

function DoneSummary(props: {
  readonly state: Extract<ImportState, { phase: 'done' }>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const count = useCount();
  const parts = (): string[] => {
    const { chats, skipped, failed } = props.state.result;
    const projects = props.state.projects.filter((project) => project.added > 0).length;
    return [
      t('import.picked', {
        chats: count('import.chats', chats),
        projects: count('import.projects', projects),
      }),
      ...(skipped > 0 ? [t('import.skipped', { count: skipped })] : []),
      ...(failed > 0 ? [t('import.failed', { count: failed })] : []),
    ];
  };
  return (
    <p class="ura-import-sum" role="status">
      {parts().join(', ')}
    </p>
  );
}

function AgentButton(props: {
  readonly source: ImportSource | null;
  readonly projects: number;
  readonly pressed: boolean;
  readonly onPress: (source: ImportSource | null) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <UnstyledButton
      variant="side-filter"
      aria-pressed={props.pressed ? 'true' : 'false'}
      onClick={() => props.onPress(props.source)}
    >
      <span class="ura-import-logo" aria-hidden="true">
        <Show
          when={props.source}
          fallback={<Layers class="stroke-icon w-4 h-4" aria-hidden="true" />}
        >
          {(source) => <HarnessLogo harnessId={source()} compact />}
        </Show>
      </span>
      <span class="flex-1 min-w-0 truncate">
        {props.source === null ? t('import.allAgents') : SOURCE_NAMES[props.source]}
      </span>
      <span class="text-caption text-fg-secondary tabular-nums">{props.projects || ''}</span>
    </UnstyledButton>
  );
}

/** The two panes every step shares: agents that narrow the list, and the list. */
function Panes(props: {
  readonly projects: readonly Folder[];
  readonly agent: ImportSource | null;
  readonly onAgent: (agent: ImportSource | null) => void;
  readonly children: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const agents = createMemo(() =>
    IMPORT_SOURCES.map((source) => ({
      source,
      projects: props.projects.filter((project) => project.sources.includes(source)).length,
    })).filter(({ source, projects }) => projects > 0 || source === props.agent),
  );
  return (
    <div class="ura-import-panes">
      <fieldset class="ura-import-rail" aria-label={t('import.agents')}>
        <AgentButton
          source={null}
          projects={props.projects.length}
          pressed={props.agent === null}
          onPress={props.onAgent}
        />
        <For each={agents()} keyed={(agent) => agent.source}>
          {(agent) => (
            <AgentButton
              source={agent().source}
              projects={agent().projects}
              pressed={props.agent === agent().source}
              onPress={props.onAgent}
            />
          )}
        </For>
      </fieldset>
      <div class="min-w-0 min-h-0 flex flex-col">{props.children}</div>
    </div>
  );
}

function PickView(props: {
  readonly state: Extract<ImportState, { phase: 'pick' }>;
  readonly session: ImportSession;
  readonly onClose: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const count = useCount();
  const [recentOnly, setRecentOnly] = createSignal(true);
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set());
  const [agent, setAgent] = createSignal<ImportSource | null>(null);
  const [query, setQuery] = createSignal('');

  const chatsOf = (project: ImportProject): number =>
    recentOnly() ? project.recentChats : project.chats;
  const pickable = createMemo(() =>
    props.state.projects.filter((project) => project.exists && chatsOf(project) > 0),
  );
  const matches = (project: ImportProject): boolean => {
    const from = agent();
    const words = query().trim().toLowerCase();
    return (
      (from === null || project.sources.includes(from)) &&
      (project.folder ?? t('import.loose')).toLowerCase().includes(words)
    );
  };
  const shown = createMemo(() => pickable().filter(matches));
  const chosen = createMemo(() => pickable().filter((project) => picked().has(keyOf(project))));
  const shownChosen = createMemo(
    () => shown().filter((project) => picked().has(keyOf(project))).length,
  );
  const sum = (projects: readonly ImportProject[]): number =>
    projects.reduce((total, project) => total + chatsOf(project), 0);
  /** What can't be imported, by reason. */
  const rest = createMemo(() => {
    const all = props.state.projects.filter(matches);
    const fresh = all.filter((project) => project.chats > 0);
    const none = all.filter((project) => project.chats === 0);
    return [
      { label: 'import.gone', projects: fresh.filter((project) => !project.exists) },
      { label: 'import.imported', projects: none.filter((project) => project.imported > 0) },
      { label: 'import.unreadable', projects: none.filter((project) => project.imported === 0) },
    ] as const;
  });

  /** Why no project is shown. */
  const emptyText = () => {
    const ready = props.state.projects.filter((project) => project.exists && project.chats > 0);
    if (ready.length === 0) return 'import.nothingLeft';
    return pickable().length === 0 ? 'import.noRecent' : 'import.noMatch';
  };

  const toggle = (projects: readonly ImportProject[], on: boolean): void => {
    setPicked((now) => {
      const next = new Set(now);
      for (const project of projects) {
        if (on) next.add(keyOf(project));
        else next.delete(keyOf(project));
      }
      return next;
    });
  };

  return (
    <>
      <Panes projects={pickable()} agent={agent()} onAgent={setAgent}>
        <div class="ura-import-tools">
          <div class="flex-1 min-w-0">
            <Input
              hideLabel
              type="search"
              label={t('import.search')}
              placeholder={t('import.search')}
              value={query()}
              onInput={setQuery}
            />
          </div>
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
        <SmartScrollArea class="flex-1 min-h-0" ariaLabel={t('import.list')}>
          <div class="ura-import-list">
            <Show when={props.state.failedSources.length > 0}>
              <InlineAlert
                tone="warning"
                message={t('import.failedSources', { names: namesOf(props.state.failedSources) })}
              />
            </Show>
            <Show
              when={shown().length > 0}
              fallback={<p class="m-0 px-2 py-6 text-fg-secondary">{t(emptyText())}</p>}
            >
              <div class="ura-import-row">
                <div class="flex-1 min-w-0">
                  <Checkbox
                    label={t('import.selectAll')}
                    checked={shownChosen() === shown().length}
                    indeterminate={shownChosen() > 0 && shownChosen() < shown().length}
                    onChange={(on) => toggle(shown(), on)}
                  />
                </div>
                <span class="ura-import-count">{sum(shown())}</span>
              </div>
              <ul class="m-0 p-0 list-none flex flex-col">
                <For each={shown()} keyed={keyOf}>
                  {(project) => (
                    <ProjectRow
                      project={project()}
                      chats={chatsOf(project())}
                      checked={picked().has(keyOf(project()))}
                      onChange={(on) => toggle([project()], on)}
                    />
                  )}
                </For>
              </ul>
            </Show>
            <For each={rest()} keyed={(group) => group.label}>
              {(group) => (
                <Show when={group().projects.length > 0}>
                  <Fold label={`${t(group().label)} (${group().projects.length})`}>
                    <ul class="m-0 p-0 list-none flex flex-col">
                      <For each={group().projects}>
                        {(project) => (
                          <li class="ura-import-row is-off">
                            <ProjectText project={project} />
                          </li>
                        )}
                      </For>
                    </ul>
                  </Fold>
                </Show>
              )}
            </For>
          </div>
        </SmartScrollArea>
      </Panes>
      <div class="ura-import-foot">
        <p class="ura-import-sum" role="status">
          {chosen().length === 0
            ? t('import.none')
            : t('import.picked', {
                chats: count('import.chats', sum(chosen())),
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
              chosen().map((project) => ({
                folder: project.folder,
                sources: project.sources,
                total: chatsOf(project),
              })),
              recentOnly(),
            )
          }
        >
          {t('import.start')}
        </Button>
      </div>
    </>
  );
}

/** Name and folder of a project. */
function ProjectText(props: { readonly project: Folder; readonly note?: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <>
      <span class="truncate font-label">
        {props.project.folder === null ? t('import.loose') : nameOf(props.project.folder)}
      </span>
      <span class="truncate text-caption text-fg-secondary">
        {props.note ??
          (props.project.folder === null ? t('import.looseDesc') : shortPath(props.project.folder))}
      </span>
    </>
  );
}

function ProjectRow(props: {
  readonly project: ImportProject;
  readonly chats: number;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const count = useCount();
  const id = createPrimitiveId('import-row');
  const name = (): string =>
    props.project.folder === null ? t('import.loose') : nameOf(props.project.folder);
  return (
    <li class="ura-import-row is-choice">
      <Checkbox
        id={id}
        ariaLabel={`${name()}, ${count('import.chats', props.chats)}`}
        checked={props.checked}
        onChange={props.onChange}
      />
      <label for={id} class="ura-import-label" title={props.project.folder ?? undefined}>
        <span class="ura-import-text">
          <ProjectText project={props.project} />
        </span>
        <span class="ura-import-logos" title={namesOf(props.project.sources)}>
          <For each={props.project.sources}>
            {(source) => <HarnessLogo harnessId={source} compact />}
          </For>
        </span>
        <span class="ura-import-count">{props.chats}</span>
      </label>
    </li>
  );
}

function Fold(props: { readonly label: string; readonly children: JSX.Element }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const id = createPrimitiveId('import-fold');
  return (
    <div>
      <UnstyledButton
        variant="fold-toggle"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={id}
        onClick={() => setOpen((now) => !now)}
      >
        <ChevronRight class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
        {props.label}
      </UnstyledButton>
      <Collapse id={id} open={open()} lazy>
        {props.children}
      </Collapse>
    </div>
  );
}

/** The chosen projects while they come in and after. */
function ImportedList(props: {
  readonly projects: readonly ImportedProject[];
  readonly finished?: boolean;
  readonly canOpen: (folder: string | null) => boolean;
  readonly onOpen: (folder: string | null) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const count = useCount();
  const [agent, setAgent] = createSignal<ImportSource | null>(null);
  const shown = createMemo(() => {
    const from = agent();
    return props.projects.filter((project) => from === null || project.sources.includes(from));
  });
  const note = (project: ImportedProject): string => {
    if (props.finished) return t('import.added', { chats: count('import.chats', project.added) });
    if (project.done >= project.total) return t('import.projectDone');
    return project.done === 0
      ? t('import.waiting')
      : t('import.progress', { done: project.done, total: project.total });
  };
  return (
    <Panes projects={props.projects} agent={agent()} onAgent={setAgent}>
      <SmartScrollArea class="flex-1 min-h-0" ariaLabel={t('import.list')}>
        <ul class="ura-import-list m-0 list-none">
          <For each={shown()} keyed={keyOf}>
            {(project) => (
              <li class="ura-import-row">
                <span class="ura-import-tick" aria-hidden="true">
                  <Show when={props.finished || project().done >= project().total}>
                    <Check class="stroke-icon w-4 h-4" aria-hidden="true" />
                  </Show>
                </span>
                <span class="ura-import-text">
                  <ProjectText project={project()} note={note(project())} />
                </span>
                <Show
                  when={!props.finished}
                  fallback={
                    <Show when={props.canOpen(project().folder)}>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => props.onOpen(project().folder)}
                      >
                        {t('import.open')}
                      </Button>
                    </Show>
                  }
                >
                  <div class="ura-import-bar" aria-hidden="true">
                    <ProgressBar
                      tone="accent"
                      value={(project().done / Math.max(1, project().total)) * 100}
                    />
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </SmartScrollArea>
    </Panes>
  );
}
