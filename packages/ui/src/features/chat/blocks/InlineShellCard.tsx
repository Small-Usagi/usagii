import type { JSX } from '@solidjs/web';
import type { InlineShellRun } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { PillButton } from '../../../primitives/controls/PillButton';
import { Badge } from '../../../primitives/display/Badge';
import {
  Check,
  RefreshCw,
  RotateCw,
  Square,
  SquareTerminal,
  Terminal,
  X,
} from '../../../primitives/icon';
import { CollapsibleCard } from '../../../primitives/inline-block/CollapsibleCard';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../../registries/inlineBlockRegistry';

export const INLINE_SHELL_BLOCK_KIND = 'inline_shell_run' as const;

export interface InlineShellCardPayload {
  readonly run: InlineShellRun;
  /** Optional live streamed output buffer appended via 60Hz `inline_shell_chunk` events. */
  readonly liveOutput?: string;
  readonly onStop?: (runId: string) => void;
  readonly onRerun?: (command: string, cwd: string) => void;
  readonly onOpenInTerminal?: (cwd: string) => void;
  readonly onToggleIncludeInPrompt?: (runId: string, include: boolean) => void;
  readonly onApprove?: (runId: string) => void;
}

function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const secs = ms / 1000;
  return secs < 10 ? `${secs.toFixed(1)}s` : `${Math.round(secs)}s`;
}

/** Placeholders the engine's secret masker writes (`{{API_KEY_<hash>}}`, `[REDACTED]`). */
const REDACTED_PLACEHOLDER_RE = /\{\{API_KEY_[0-9a-f]+\}\}|\[REDACTED\]/;

/**
 * @feature InlineShellCard
 * @invariants
 * - Registered under `'inline_shell_run'` in `InlineBlockRegistry` and mounted via `<InlineBlockHost />`.
 * - Composes strictly from `<CollapsibleCard />`, `<PillButton />`, `<Badge />`, and Hugeicons
 *   with zero raw `<button>`, `<input>`, hex/px literals, or `@xterm/xterm` / WebGL contexts.
 * - Renders collapsible bounded-height monospace output using `--ura-*` tokens and `.smart-scroll`.
 * - Exposes `Stop` (while running), `Re-run`, `Open in Terminal` (`<BottomDrawerHost />` PTY
 *   escalation at `cwd`), and toggleable `In next prompt` pill.
 * @consumers `ChatInlineBlocks`, `<Timeline />`, `<InlineBlockHost />`, `InlineBlockRegistry`,
 *   `packages/ui/test/inline-shell.test.tsx`
 */
export function InlineShellCard(
  props: InlineBlockComponentProps<InlineShellCardPayload>,
): JSX.Element {
  const run = () => props.payload.run;
  const isRunning = () => run().status === 'running';
  const isPendingApproval = () => run().status === 'pending_approval';
  const isDenied = () => run().status === 'denied';
  // The stored command is the masked display text; re-running it would send the placeholders, not
  // the user's credentials, so Re-run is withheld and the user types the command again.
  const isCommandRedacted = () => REDACTED_PLACEHOLDER_RE.test(run().command);
  const isConsumed = () => run().attachedToTurnId !== null;

  const displayOutput = createMemo(() => {
    const live = props.payload.liveOutput;
    if (live !== undefined && live.length > 0) return live;
    return run().output;
  });

  const canToggleInclude = () =>
    !isRunning() && !isPendingApproval() && !isDenied() && !isConsumed();

  const StatusBadge = (): JSX.Element => {
    const status = () => run().status;
    return (
      <Show
        when={status() === 'running'}
        fallback={
          <Show
            when={status() === 'completed' && run().exitCode === 0}
            fallback={
              <Show
                when={status() === 'pending_approval'}
                fallback={
                  <Show
                    when={status() === 'denied'}
                    fallback={
                      <Show
                        when={status() === 'aborted'}
                        fallback={
                          <Badge tone="error">
                            <X class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                            <span>
                              exit {run().exitCode ?? 1} · {formatDurationMs(run().durationMs)}
                            </span>
                          </Badge>
                        }
                      >
                        <Badge tone="warning">
                          <X class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                          <span>Stopped</span>
                        </Badge>
                      </Show>
                    }
                  >
                    <Badge tone="error">
                      <X class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>Denied</span>
                    </Badge>
                  </Show>
                }
              >
                <Badge tone="warning">
                  <span>Approval required</span>
                </Badge>
              </Show>
            }
          >
            <Badge tone="success">
              <Check class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span>{formatDurationMs(run().durationMs)}</span>
            </Badge>
          </Show>
        }
      >
        <Badge tone="info">
          <RotateCw
            class="stroke-icon w-3 h-3 shrink-0 ura-inline-shell-spinner"
            aria-hidden="true"
          />
          <span>Running</span>
        </Badge>
      </Show>
    );
  };

  return (
    <CollapsibleCard
      id={`inline-shell-${run().runId}`}
      title={<span class="font-code">{run().command}</span>}
      subtitle={run().cwd && <span class="font-code">{run().cwd}</span>}
      icon={
        <SquareTerminal class="stroke-icon w-4 h-4 shrink-0 text-accent-fg" aria-hidden="true" />
      }
      statusBadge={<StatusBadge />}
      defaultOpen
      actions={
        <div class="flex items-center gap-1.5" data-inline-shell-actions={run().runId}>
          <Show when={isRunning() && Boolean(props.payload.onStop)}>
            <PillButton
              variant="destructive"
              size="xs"
              ariaLabel="Stop inline shell command"
              onClick={() => props.payload.onStop?.(run().runId)}
            >
              <Square class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Stop</span>
            </PillButton>
          </Show>

          <Show when={isPendingApproval() && Boolean(props.payload.onApprove)}>
            <PillButton
              variant="primary"
              size="xs"
              ariaLabel="Approve and run inline shell command"
              onClick={() => props.payload.onApprove?.(run().runId)}
            >
              <Check class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Allow & Run</span>
            </PillButton>
          </Show>

          <Show
            when={
              !isRunning() &&
              !isPendingApproval() &&
              !isCommandRedacted() &&
              Boolean(props.payload.onRerun)
            }
          >
            <PillButton
              variant="ghost"
              size="xs"
              ariaLabel="Re-run inline shell command"
              onClick={() => props.payload.onRerun?.(run().command, run().cwd)}
            >
              <RefreshCw class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Re-run</span>
            </PillButton>
          </Show>

          <Show when={Boolean(props.payload.onOpenInTerminal)}>
            <PillButton
              variant="ghost"
              size="xs"
              ariaLabel="Open in Terminal"
              onClick={() => props.payload.onOpenInTerminal?.(run().cwd)}
            >
              <Terminal class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Open in Terminal</span>
            </PillButton>
          </Show>

          <Show when={canToggleInclude() && Boolean(props.payload.onToggleIncludeInPrompt)}>
            <PillButton
              variant={run().includeInNextPrompt ? 'primary' : 'secondary'}
              size="xs"
              ariaLabel="Include command output in next prompt"
              ariaPressed={run().includeInNextPrompt}
              onClick={() =>
                props.payload.onToggleIncludeInPrompt?.(run().runId, !run().includeInNextPrompt)
              }
            >
              <span>In next prompt</span>
            </PillButton>
          </Show>

          <Show when={isConsumed()}>
            <Badge tone="neutral">
              <span>Sent to agent</span>
            </Badge>
          </Show>
        </div>
      }
    >
      <div
        data-inline-shell-card={run().runId}
        data-inline-shell-status={run().status}
        class="flex flex-col gap-2 pt-1"
      >
        <Show when={run().errorMessage}>
          {(msg) => <p class="m-0 text-caption text-safety-error-fg font-code">{msg()}</p>}
        </Show>

        <Show
          when={displayOutput().length > 0}
          fallback={
            <Show when={!isRunning() && !run().errorMessage}>
              <p class="m-0 text-caption text-fg-muted font-ui tabular-nums">No output.</p>
            </Show>
          }
        >
          <pre
            data-inline-shell-output={run().runId}
            class={cn('ura-inline-shell-output', 'smart-scroll')}
          >
            {displayOutput()}
          </pre>
        </Show>

        <Show when={run().spilledArtifactId || run().maskedSecretCount > 0}>
          <div class="flex flex-wrap items-center gap-2 text-caption text-fg-muted font-ui tabular-nums">
            <Show when={run().spilledArtifactId}>
              {(artId) => (
                <Badge tone="info">
                  <span>Spilled to FTS5 · {artId()}</span>
                </Badge>
              )}
            </Show>
            <Show when={run().maskedSecretCount > 0}>
              <Badge tone="warning">
                <span>
                  {run().maskedSecretCount}{' '}
                  {run().maskedSecretCount === 1 ? 'secret masked' : 'secrets masked'}
                </span>
              </Badge>
            </Show>
          </div>
        </Show>
      </div>
    </CollapsibleCard>
  );
}

/** Registers `inline_shell_run` on `registry` and returns its disposer. */
export function registerInlineShellBlock(registry: InlineBlockRegistry): () => void {
  return registry.register<InlineShellCardPayload>({
    kind: INLINE_SHELL_BLOCK_KIND,
    label: 'Inline Shell Run',
    component: InlineShellCard,
  });
}

/** Ensures `inline_shell_run` is registered on `registry` without clobbering custom overrides. */
export function ensureInlineShellBlock(registry: InlineBlockRegistry): void {
  if (!registry.has(INLINE_SHELL_BLOCK_KIND)) {
    registerInlineShellBlock(registry);
  }
}
