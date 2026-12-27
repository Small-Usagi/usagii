import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { FloatingScrollbar } from '../../primitives';
import { Button } from '../../primitives/controls/Button';
import { IconButton } from '../../primitives/controls/IconButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import {
  AlertCircle,
  CancelCircle,
  ChevronDown,
  CircleCheck,
  Square,
  SquareTerminal,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion/Collapse';
import { GlassPopover } from '../../primitives/overlay';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { ErrorIcon } from '../../primitives/shared-icons';
import { formatSubagentElapsed } from '../subagents';

/** Where a shell command left running in the background stands. */
export type BackgroundCommandStatus = 'running' | 'done' | 'failed' | 'stopped';

/** One shell command left running in the background by this session. */
export interface BackgroundCommand {
  readonly id: string;
  /** The command line as it was run. */
  readonly command: string;
  /** The folder it runs in. */
  readonly cwd?: string;
  readonly status: BackgroundCommandStatus;
  /** Epoch ms. */
  readonly startedAt: number;
  /** Epoch ms; absent while running. */
  readonly finishedAt?: number;
  readonly exitCode?: number;
  /** The output so far, newest line last. Only the end of it is shown. */
  readonly output: readonly string[];
}

export interface BackgroundTasksPillProps {
  readonly commands: readonly BackgroundCommand[];
  /** Stops a running command. Without it, running commands show no Stop button. */
  readonly onStop?: (command: BackgroundCommand) => void;
  /** Opens one command's full output in the bottom terminal. */
  readonly onOpenInTerminal?: (command: BackgroundCommand) => void;
  /** Lines of output a row keeps on screen when opened. Default 6. */
  readonly tailLines?: number;
  /** Starts with the list open (for the component kit). */
  readonly defaultOpen?: boolean;
  readonly class?: string;
}

const sameIdList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/** A small status mark: a turning ring while running, then a check, an error mark or a square. */
export function BackgroundStatusGlyph(props: {
  readonly status: BackgroundCommandStatus;
}): JSX.Element {
  return (
    <span class="ura-bg-task-glyph" data-status={props.status} aria-hidden="true">
      <Show when={props.status === 'running'}>
        <svg class="ura-bg-task-ring" viewBox="0 0 16 16" aria-hidden="true">
          <circle class="ura-bg-task-ring-track" cx="8" cy="8" r="6" />
          <circle class="ura-bg-task-ring-arc" cx="8" cy="8" r="6" pathLength="100" />
        </svg>
      </Show>
      <Show when={props.status === 'done'}>
        <CircleCheck class="stroke-icon" />
      </Show>
      <Show when={props.status === 'failed'}>
        <ErrorIcon />
      </Show>
      <Show when={props.status === 'stopped'}>
        <Square class="stroke-icon" />
      </Show>
    </span>
  );
}

/**
 * @feature BackgroundTasksPill
 * @invariants
 * - Feature consumer for the session header's trailing slot (`ChatWorkspace` `headerTrailing`,
 *   fed by `ChatBackgroundTasks`):
 *   a pill that sums up the session's background shell commands ("2 running · 1 failed", or
 *   "3 finished" once nothing runs), and opens a `GlassPopover` list of them. Renders nothing
 *   while the session has none.
 * - Each row: a status mark (turning ring while running), the command in the code font, the
 *   newest output line (or the status), the elapsed time (an alert mark once failed), and icon
 *   buttons for Stop (while running) and Open in terminal. Pressing a row slides the end of its
 *   output open under it (`Collapse`); a command that fails opens onto its output, and stays
 *   folded once the reader folds it. The output's top fades only once lines sit above the view.
 * - Zero raw `<button>` elements, zero hardcoded colours; strings in all four languages.
 * @consumers `ChatWorkspace` header, component kit, `kit-inspector-docs.test.tsx`
 */
export function BackgroundTasksPill(props: BackgroundTasksPillProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(untrack(() => props.defaultOpen === true));
  let anchorRef: HTMLDivElement | undefined;
  let panelEl: HTMLDivElement | undefined;
  let listEl: HTMLUListElement | undefined;

  const byId = createMemo(() => new Map(props.commands.map((cmd) => [cmd.id, cmd] as const)));
  // Keyed by id: live output replaces command objects, and an identity-keyed list would remount rows.
  const ids = createMemo(() => props.commands.map((cmd) => cmd.id), { equals: sameIdList });
  const count = (status: BackgroundCommandStatus): number =>
    props.commands.filter((cmd) => cmd.status === status).length;
  const running = (): number => count('running');
  const failed = (): number => count('failed');

  // One clock for every row's elapsed time, ticking only while something runs.
  const [now, setNow] = createSignal(Date.now());
  createEffect(
    () => running() > 0,
    (isRunning) => {
      if (!isRunning) return;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    },
  );

  const summary = (): string => {
    const parts: string[] = [];
    if (running() > 0) parts.push(t('chat.background.running', { count: String(running()) }));
    if (failed() > 0) parts.push(t('chat.background.failed', { count: String(failed()) }));
    if (parts.length === 0) {
      parts.push(t('chat.background.finished', { count: String(props.commands.length) }));
    }
    return parts.join(', ');
  };

  return (
    <Show when={props.commands.length > 0}>
      <div
        ref={anchorRef}
        class={cn('inline-flex shrink-0 items-center', props.class)}
        data-background-tasks="true"
      >
        <Button
          variant="secondary"
          size="sm"
          radius="row"
          pressMode="none"
          ariaLabel={t('chat.background.summary', { summary: summary() })}
          ariaHasPopup="dialog"
          ariaExpanded={open()}
          onClick={() => setOpen((v) => !v)}
          trailingIcon={
            <ChevronDown
              class={cn('stroke-icon w-3 h-3 shrink-0 ura-chevron', open() && 'rotate-180')}
              aria-hidden="true"
            />
          }
        >
          <span class="ura-bg-tasks-summary" aria-hidden="true">
            <Show when={running() > 0}>
              <span class="ura-bg-tasks-part" data-tone="running">
                <BackgroundStatusGlyph status="running" />
                <span class="ura-bg-tasks-count">{running()}</span>
                <span>{t('chat.background.status.running')}</span>
              </span>
            </Show>
            <Show when={running() > 0 && failed() > 0}>
              <span class="ura-bg-tasks-sep">·</span>
            </Show>
            <Show when={failed() > 0}>
              <span class="ura-bg-tasks-part" data-tone="failed">
                <span class="ura-bg-tasks-dot" />
                <span class="ura-bg-tasks-count">{failed()}</span>
                <span>{t('chat.background.status.failed')}</span>
              </span>
            </Show>
            <Show when={running() === 0 && failed() === 0}>
              <span class="ura-bg-tasks-part" data-tone="done">
                <BackgroundStatusGlyph status="done" />
                <span>
                  {t('chat.background.finished', { count: String(props.commands.length) })}
                </span>
              </span>
            </Show>
          </span>
        </Button>

        <GlassPopover
          open={open()}
          onClose={() => {
            // Closing removes the list, so a row or button that had focus would drop it on the page.
            const active = document.activeElement;
            const fromInside = active instanceof HTMLElement && panelEl?.contains(active);
            setOpen(false);
            if (fromInside) anchorRef?.querySelector<HTMLElement>('button')?.focus();
          }}
          role="dialog"
          ariaLabel={t('chat.background.heading')}
          placement="down"
          align="end"
          width="md"
          openMotion="dropdown"
          scroll="content"
          anchorEl={() => anchorRef}
        >
          <div class="ura-bg-tasks-panel" ref={panelEl}>
            <div class="ura-bg-tasks-head">
              <span>{t('chat.background.heading')}</span>
              <span class="ura-bg-tasks-head-count">{props.commands.length}</span>
            </div>
            <div class="ura-bg-tasks-scroll ura-scrollbar-frame">
              <ul
                ref={(el) => {
                  listEl = el;
                }}
                class="ura-bg-tasks-list ura-scrollbar-viewport"
                aria-label={t('chat.background.heading')}
              >
                <For each={ids()}>
                  {(id) => (
                    <Show when={byId().get(id)}>
                      {(cmd) => (
                        <BackgroundTaskRow
                          command={cmd()}
                          now={now()}
                          tailLines={props.tailLines ?? 6}
                          onStop={props.onStop}
                          onOpenInTerminal={props.onOpenInTerminal}
                        />
                      )}
                    </Show>
                  )}
                </For>
              </ul>
              <FloatingScrollbar viewport={() => listEl} watch={() => ids().length} />
            </div>
          </div>
        </GlassPopover>
      </div>
    </Show>
  );
}

/** How far an output box scrolls before its top fade is at full strength. */
const TOP_FADE_SCROLL_PX = 32;

interface BackgroundTaskRowProps {
  readonly command: BackgroundCommand;
  readonly now: number;
  readonly tailLines: number;
  readonly onStop?: (command: BackgroundCommand) => void;
  readonly onOpenInTerminal?: (command: BackgroundCommand) => void;
}

function BackgroundTaskRow(props: BackgroundTaskRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  // A failed command opens onto its output, since that is what the reader comes for.
  const [open, setOpen] = createSignal(untrack(() => props.command.status === 'failed'));
  const outputId = untrack(() => `ura-bg-task-output-${props.command.id}`);
  // One that fails while shown opens too. Only the change into failed opens it, so a reader who
  // folds it again keeps it folded.
  let lastStatus = untrack(() => props.command.status);
  createEffect(
    () => props.command.status,
    (status) => {
      if (status === 'failed' && lastStatus !== 'failed') setOpen(true);
      lastStatus = status;
    },
  );

  const statusLabel = (): string => {
    const status = props.command.status;
    if (status === 'running') return t('chat.background.status.running');
    if (status === 'failed') return t('chat.background.status.failed');
    if (status === 'stopped') return t('chat.background.status.stopped');
    return t('chat.background.status.done');
  };
  const lastLine = (): string | undefined => props.command.output.at(-1);
  const detail = (): string => {
    const line = lastLine();
    if (props.command.status === 'running') return line ?? t('chat.background.noOutput');
    if (props.command.status === 'failed') return line ?? statusLabel();
    return line ? `${statusLabel()} · ${line}` : statusLabel();
  };
  // While the reader is scrolled up, the box keeps the lines it showed then; it moves on when they
  // come back to the end, so new output never pushes out the line being read.
  const [heldEnd, setHeldEnd] = createSignal<number | null>(null);
  const tail = (): readonly string[] => {
    const lines = props.command.output;
    const end = heldEnd() ?? lines.length;
    return lines.slice(Math.max(0, end - props.tailLines), end);
  };

  // The open box follows the newest line while the reader is at the end; once they scroll up it
  // stays where they left it. The top fades in as lines scroll above the view, in step with the
  // scroll, so a box showing its first line keeps it sharp.
  let outputEl: HTMLPreElement | undefined;
  let followEnd = true;
  const [topFade, setTopFade] = createSignal(0);
  const syncScroll = (el: HTMLElement): void => {
    followEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    if (followEnd) setHeldEnd(null);
    else if (heldEnd() === null) setHeldEnd(props.command.output.length);
    setTopFade(Math.min(1, Math.max(0, el.scrollTop / TOP_FADE_SCROLL_PX)));
  };
  createEffect(open, (isOpen) => {
    if (isOpen) {
      followEnd = true;
      setHeldEnd(null);
    }
  });
  createEffect(
    () => [open(), props.command.output.length, heldEnd()] as const,
    ([isOpen]) => {
      if (!isOpen || !outputEl || !followEnd) return;
      outputEl.scrollTop = outputEl.scrollHeight;
      syncScroll(outputEl);
    },
  );

  return (
    <li class="ura-bg-task" data-status={props.command.status}>
      <div class="ura-bg-task-row">
        <UnstyledButton
          variant="background-task-row"
          aria-expanded={open() ? 'true' : 'false'}
          aria-controls={outputId}
          title={open() ? t('chat.background.hideOutput') : t('chat.background.showOutput')}
          onClick={() => setOpen((v) => !v)}
        >
          <BackgroundStatusGlyph status={props.command.status} />
          <span class="ura-bg-task-text">
            <code class="ura-bg-task-command">{props.command.command}</code>
            <span class="ura-bg-task-detail">{detail()}</span>
          </span>
        </UnstyledButton>
        <span class="ura-bg-task-trailing">
          <Show
            when={props.command.status === 'failed'}
            fallback={
              <span class="ura-bg-task-time font-code">
                {formatSubagentElapsed(
                  props.command.startedAt,
                  props.command.finishedAt,
                  props.now,
                )}
              </span>
            }
          >
            <span
              class="ura-bg-task-mark"
              data-status="failed"
              role="img"
              aria-label={statusLabel()}
              data-tooltip={statusLabel()}
            >
              <AlertCircle class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
            </span>
          </Show>
          <Show when={props.command.status === 'running' && props.onStop}>
            {(stop) => (
              <span class="ura-bg-task-stop">
                <IconButton
                  ariaLabel={t('chat.background.stop')}
                  dataTooltip={t('chat.background.stop')}
                  size="xs"
                  variant="ghost"
                  icon={<Square class="stroke-icon w-3 h-3" aria-hidden="true" />}
                  onClick={() => stop()(props.command)}
                />
              </span>
            )}
          </Show>
          <Show when={props.command.status === 'stopped'}>
            <span
              class="ura-bg-task-mark"
              data-status="stopped"
              role="img"
              aria-label={statusLabel()}
              data-tooltip={statusLabel()}
            >
              <CancelCircle class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
            </span>
          </Show>
          <Show when={props.onOpenInTerminal}>
            {(openInTerminal) => (
              <IconButton
                ariaLabel={t('chat.background.openTerminal')}
                dataTooltip={t('chat.background.openTerminal')}
                size="xs"
                variant="ghost"
                icon={<SquareTerminal class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                onClick={() => openInTerminal()(props.command)}
              />
            )}
          </Show>
        </span>
      </div>
      <Collapse open={open()} lazy>
        <pre
          ref={(el) => {
            outputEl = el;
          }}
          id={outputId}
          class="ura-bg-task-output font-code"
          tabindex={0}
          data-fade-top={topFade() > 0 ? 'true' : undefined}
          style={{ '--ura-bg-task-fade': String(Math.round(topFade() * 100) / 100) }}
          onScroll={(e) => syncScroll(e.currentTarget)}
        >
          <Show when={tail().length > 0} fallback={t('chat.background.noOutput')}>
            {tail().join('\n')}
          </Show>
        </pre>
      </Collapse>
    </li>
  );
}
