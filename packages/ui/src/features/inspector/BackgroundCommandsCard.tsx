import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { IconButton } from '../../primitives/controls/IconButton';
import { SectionCard } from '../../primitives/display';
import { ChevronDown, Square, SquareTerminal, Terminal } from '../../primitives/icon';
import { formatSubagentElapsed } from '../subagents/SubagentInspectorCard';

/** Where a shell command left running in the background stands. */
export type BackgroundCommandStatus = 'running' | 'done' | 'failed' | 'stopped';

/** One shell command left running in the background by this session. */
export interface BackgroundCommand {
  readonly id: string;
  /** The command line as it was run. */
  readonly command: string;
  /** The folder it runs in, shown under the command. */
  readonly cwd?: string;
  readonly status: BackgroundCommandStatus;
  /** Epoch ms. */
  readonly startedAt: number;
  /** Epoch ms; absent while running. */
  readonly finishedAt?: number;
  readonly exitCode?: number;
  /** The output so far, newest line last. The card shows only the end of it. */
  readonly output: readonly string[];
}

export interface BackgroundCommandsCardProps {
  readonly commands: readonly BackgroundCommand[];
  /** Stops a running command. Without it, running commands show no Stop button. */
  readonly onStop?: (command: BackgroundCommand) => void;
  /** Opens the command's full output in the bottom terminal. */
  readonly onOpenInTerminal?: (command: BackgroundCommand) => void;
  /** Lines of output the card keeps on screen. Default 8. */
  readonly tailLines?: number;
}

// Badge styles are shared with the subagent cards, so both cards read the same way.
const BADGE_STATUS: Readonly<Record<BackgroundCommandStatus, string>> = {
  running: 'running',
  done: 'completed',
  failed: 'failed',
  stopped: 'cancelled',
};

const sameIdList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Inspector card for shell commands this session left running, below the Subagents card. Each row
 * shows the command, its status and elapsed time, with Stop while it runs, and opens onto the end
 * of its output; the full output opens in the bottom terminal. Hidden while there are none.
 */
export function BackgroundCommandsCard(props: BackgroundCommandsCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [expanded, setExpanded] = createSignal(true);
  const byId = createMemo(() => new Map(props.commands.map((cmd) => [cmd.id, cmd] as const)));
  // Keyed by id: live output replaces command objects, and an identity-keyed list would remount rows.
  const ids = createMemo(() => props.commands.map((cmd) => cmd.id), { equals: sameIdList });
  const runningCount = (): number =>
    props.commands.filter((cmd) => cmd.status === 'running').length;

  // One clock for every row's elapsed time, ticking only while something runs.
  const [now, setNow] = createSignal(Date.now());
  createEffect(
    () => runningCount() > 0,
    (running) => {
      if (!running) return;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    },
  );

  return (
    <Show when={props.commands.length > 0}>
      <SectionCard
        ariaLabel={t('chat.inspector.backgroundHeading')}
        title={t('chat.inspector.backgroundHeading')}
        collapsible
        open={expanded()}
        onOpenChange={setExpanded}
        trailing={
          <Show
            when={runningCount() > 0}
            fallback={<span class="font-code ura-ctx-count">{String(props.commands.length)}</span>}
          >
            <span class="ura-ctx-active-count">
              {t('chat.inspector.backgroundRunning', { count: String(runningCount()) })}
            </span>
          </Show>
        }
      >
        <ul class="ura-bg-cmd-list" aria-label={t('chat.inspector.backgroundHeading')}>
          <For each={ids()}>
            {(id) => (
              <Show when={byId().get(id)}>
                {(cmd) => (
                  <BackgroundCommandRow
                    command={cmd()}
                    now={now()}
                    tailLines={props.tailLines ?? 8}
                    onStop={props.onStop}
                    onOpenInTerminal={props.onOpenInTerminal}
                  />
                )}
              </Show>
            )}
          </For>
        </ul>
      </SectionCard>
    </Show>
  );
}

interface BackgroundCommandRowProps {
  readonly command: BackgroundCommand;
  readonly now: number;
  readonly tailLines: number;
  readonly onStop?: (command: BackgroundCommand) => void;
  readonly onOpenInTerminal?: (command: BackgroundCommand) => void;
}

function BackgroundCommandRow(props: BackgroundCommandRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  // A failed command opens onto its output, since that is what the reader comes for.
  const [open, setOpen] = createSignal(untrack(() => props.command.status === 'failed'));
  const outputId = untrack(() => `ura-bg-cmd-output-${props.command.id}`);
  // A command that fails while shown opens onto its output too. Only the change into
  // failed opens it, so a reader who folds it again keeps it folded.
  let lastStatus = untrack(() => props.command.status);
  createEffect(
    () => props.command.status,
    (status) => {
      if (status === 'failed' && lastStatus !== 'failed') setOpen(true);
      lastStatus = status;
    },
  );
  const statusLabel = (): string => {
    const cmd = props.command;
    if (cmd.status === 'running') return t('chat.inspector.backgroundStatus.running');
    if (cmd.status === 'stopped') return t('chat.inspector.backgroundStatus.stopped');
    if (cmd.status === 'failed') return t('chat.inspector.backgroundStatus.failed');
    return t('chat.inspector.backgroundStatus.done');
  };
  const tail = (): readonly string[] => props.command.output.slice(-props.tailLines);

  // While the command runs, the box follows its newest line.
  let outputEl: HTMLPreElement | undefined;
  createEffect(
    () => [open(), props.command.output.length] as const,
    ([isOpen]) => {
      if (isOpen && outputEl) outputEl.scrollTop = outputEl.scrollHeight;
    },
  );
  onCleanup(() => {
    outputEl = undefined;
  });

  return (
    <li class="ura-bg-cmd" data-status={props.command.status}>
      <div class="ura-bg-cmd-head">
        <Terminal class="stroke-icon ura-bg-cmd-icon" aria-hidden="true" />
        <code class="ura-bg-cmd-command" title={props.command.command}>
          {props.command.command}
        </code>
        <span class="ura-bg-cmd-time font-code">
          {formatSubagentElapsed(props.command.startedAt, props.command.finishedAt, props.now)}
        </span>
      </div>
      <div class="ura-bg-cmd-meta">
        <span class="ura-sa-badge" data-status={BADGE_STATUS[props.command.status]}>
          <span class="ura-sa-badge-dot" aria-hidden="true" />
          {statusLabel()}
        </span>
        <Show when={props.command.cwd}>
          {(cwd) => (
            <span class="ura-bg-cmd-cwd" title={cwd()}>
              {cwd()}
            </span>
          )}
        </Show>
        <span class="ura-bg-cmd-actions">
          <IconButton
            size="xs"
            variant="ghost"
            ariaLabel={t(
              open()
                ? 'chat.inspector.backgroundHideOutput'
                : 'chat.inspector.backgroundShowOutput',
            )}
            dataTooltip={t(
              open()
                ? 'chat.inspector.backgroundHideOutput'
                : 'chat.inspector.backgroundShowOutput',
            )}
            ariaExpanded={open()}
            ariaControls={outputId}
            active={open()}
            icon={<ChevronDown class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
            onClick={() => setOpen((prev) => !prev)}
          />
          <Show when={props.onOpenInTerminal}>
            {(openInTerminal) => (
              <IconButton
                size="xs"
                variant="ghost"
                ariaLabel={t('chat.inspector.backgroundOpenTerminal')}
                dataTooltip={t('chat.inspector.backgroundOpenTerminal')}
                icon={<SquareTerminal class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                onClick={() => openInTerminal()(props.command)}
              />
            )}
          </Show>
          <Show when={props.command.status === 'running' && props.onStop}>
            {(stop) => (
              <span class="ura-bg-cmd-stop">
                <IconButton
                  size="xs"
                  variant="ghost"
                  ariaLabel={t('chat.inspector.backgroundStop')}
                  dataTooltip={t('chat.inspector.backgroundStop')}
                  icon={<Square class="stroke-icon w-3 h-3" aria-hidden="true" />}
                  onClick={() => stop()(props.command)}
                />
              </span>
            )}
          </Show>
        </span>
      </div>
      <Show when={open()}>
        <pre
          id={outputId}
          ref={(el) => {
            outputEl = el;
          }}
          class="ura-bg-cmd-output"
          data-clipped={props.command.output.length > props.tailLines ? 'true' : undefined}
          tabindex={0}
        >
          <Show
            when={tail().length > 0}
            fallback={
              <span class="ura-bg-cmd-empty">{t('chat.inspector.backgroundNoOutput')}</span>
            }
          >
            {tail().join('\n')}
          </Show>
        </pre>
      </Show>
    </li>
  );
}
