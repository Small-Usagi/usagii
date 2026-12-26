import type { JSX } from '@solidjs/web';
import type { InlineScriptRun } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { PillButton } from '../../../primitives/controls/PillButton';
import { Badge } from '../../../primitives/display/Badge';
import { Check, Code, RefreshCw, RotateCw, Square, X } from '../../../primitives/icon';
import { CollapsibleCard } from '../../../primitives/inline-block/CollapsibleCard';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../../registries/inlineBlockRegistry';

export const INLINE_SCRIPT_BLOCK_KIND = 'inline_script_run' as const;

export interface InlineScriptCardPayload {
  readonly run: InlineScriptRun;
  readonly onStop?: (runId: string) => void;
  readonly onRerun?: (name: string, args?: string) => void;
  readonly onToggleIncludeInPrompt?: (runId: string, include: boolean) => void;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  return secs < 10 ? `${secs.toFixed(1)}s` : `${Math.round(secs)}s`;
}

function formatHostCalls(count: number): string {
  return count === 1 ? '1 host call' : `${count} host calls`;
}

/**
 * @feature InlineScriptCard
 * @invariants
 * - Registered under `'inline_script_run'` in `InlineBlockRegistry` and mounted via `<InlineBlockHost />`.
 * - Composes strictly from `<CollapsibleCard />`, `<PillButton />`, `<Badge />`, and Hugeicons
 *   with zero raw `<button>`, `<input>`, hex/px literals, or `classList`.
 * - Displays macro name or `run_script` description, vector status icon (spinner / check / x),
 *   `vmDurationMs` + `hostIoDurationMs` telemetry badge, host call count, `Stop` / `Re-run` /
 *   `In next prompt` pills, and collapsible formatted JSON/text output in `.smart-scroll`.
 * @consumers `ChatInlineBlocks`, `<Timeline />`, `<InlineBlockHost />`, `InlineBlockRegistry`,
 *   `packages/ui/test/inline-script-card.test.tsx`
 */
export function InlineScriptCard(
  props: InlineBlockComponentProps<InlineScriptCardPayload>,
): JSX.Element {
  const run = () => props.payload.run;
  const isRunning = () => run().status === 'running';
  const isConsumed = () => run().attachedToTurnId !== null;
  const canToggleInclude = () => !isRunning() && !isConsumed();

  const headerTitle = createMemo(() => {
    const r = run();
    if (r.kind === 'macro') {
      return r.args && r.args.trim().length > 0 ? `/macro:${r.name} ${r.args}` : `/macro:${r.name}`;
    }
    return r.description ?? r.name;
  });

  const headerSubtitle = createMemo(() => {
    const r = run();
    const calls = formatHostCalls(r.telemetry.hostCallCount);
    if (r.kind === 'macro' && r.description) {
      return `${r.description} · ${calls}`;
    }
    return calls;
  });

  const telemetryLabel = createMemo(() => {
    const t = run().telemetry;
    return `vm ${formatMs(t.vmDurationMs)} · io ${formatMs(t.hostIoDurationMs)}`;
  });

  const StatusBadge = (): JSX.Element => {
    const status = () => run().status;
    return (
      <Show
        when={status() === 'running'}
        fallback={
          <Show
            when={status() === 'completed'}
            fallback={
              <Show
                when={status() === 'aborted'}
                fallback={
                  <Badge tone="error">
                    <X class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                    <span class="font-ui tabular-nums">Failed · {telemetryLabel()}</span>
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
            <Badge tone="success">
              <Check class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span class="font-ui tabular-nums">{telemetryLabel()}</span>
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
      id={`inline-script-${run().runId}`}
      title={<span class="font-code">{headerTitle()}</span>}
      subtitle={headerSubtitle()}
      icon={<Code class="stroke-icon w-4 h-4 shrink-0 text-accent-fg" aria-hidden="true" />}
      statusBadge={<StatusBadge />}
      defaultOpen
      actions={
        <div class="flex items-center gap-1.5" data-inline-script-actions={run().runId}>
          <Show when={isRunning() && Boolean(props.payload.onStop)}>
            <PillButton
              variant="destructive"
              size="xs"
              ariaLabel="Stop running script"
              onClick={() => props.payload.onStop?.(run().runId)}
            >
              <Square class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Stop</span>
            </PillButton>
          </Show>

          <Show when={!isRunning() && Boolean(props.payload.onRerun)}>
            <PillButton
              variant="ghost"
              size="xs"
              ariaLabel="Re-run script"
              onClick={() => props.payload.onRerun?.(run().name, run().args)}
            >
              <RefreshCw class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span>Re-run</span>
            </PillButton>
          </Show>

          <Show when={canToggleInclude() && Boolean(props.payload.onToggleIncludeInPrompt)}>
            <PillButton
              variant={run().includeInNextPrompt ? 'primary' : 'secondary'}
              size="xs"
              ariaLabel="Include script output in next prompt"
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
        data-inline-script-card={run().runId}
        data-inline-script-status={run().status}
        class="flex flex-col gap-2 pt-1"
      >
        <Show when={run().errorMessage}>
          {(msg) => <p class="m-0 text-caption text-safety-error-fg font-code">{msg()}</p>}
        </Show>

        <Show
          when={run().output.length > 0}
          fallback={
            <Show when={!isRunning() && !run().errorMessage}>
              <p class="m-0 text-caption text-fg-muted font-ui tabular-nums">No output.</p>
            </Show>
          }
        >
          <pre
            data-inline-script-output={run().runId}
            class={cn('ura-inline-shell-output', 'smart-scroll')}
          >
            {run().output}
          </pre>
        </Show>

        <Show when={run().telemetry.spilledArtifactId || run().maskedSecretCount > 0}>
          <div class="flex flex-wrap items-center gap-2 text-caption text-fg-muted font-ui tabular-nums">
            <Show when={run().telemetry.spilledArtifactId}>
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

/** Registers `inline_script_run` on `registry` and returns its disposer. */
export function registerInlineScriptBlock(registry: InlineBlockRegistry): () => void {
  return registry.register<InlineScriptCardPayload>({
    kind: INLINE_SCRIPT_BLOCK_KIND,
    label: 'Inline Script Run',
    component: InlineScriptCard,
  });
}

/** Ensures `inline_script_run` is registered on `registry` without clobbering custom overrides. */
export function ensureInlineScriptBlock(registry: InlineBlockRegistry): void {
  if (!registry.has(INLINE_SCRIPT_BLOCK_KIND)) {
    registerInlineScriptBlock(registry);
  }
}
