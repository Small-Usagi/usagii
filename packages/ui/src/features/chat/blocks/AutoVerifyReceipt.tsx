import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import { useChatDetail } from '../../../components/chat/chat-detail';
import { CommandPanel } from '../../../components/chat/thinking/CommandPanel';
import { ToolCard } from '../../../components/chat/thinking/ToolCard';
import type { HydratedAutoVerifyReceipt } from '../../../lib/chat-session';
import { Check, ShieldAlert, ShieldCheck, X } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../../registries/inlineBlockRegistry';

/** Payload of one `auto_verify.result` receipt as rendered in the timeline. */
export interface AutoVerifyReceiptPayload extends Omit<HydratedAutoVerifyReceipt, 'passed'> {
  /** The agent is working on what this check found right now. */
  readonly fixing?: boolean;
}

/** `[check passed (exit 0): bun test — 12 pass]` without its wrapping, or nothing when it only says how long. */
export function passedOutput(summary: string, command: string): string | undefined {
  const start = `[check passed (exit 0): ${command} — `;
  if (!summary.startsWith(start) || !summary.endsWith(']')) return undefined;
  const text = summary.slice(start.length, -1).trim();
  return text === '' || text === 'clean' || /^\d+(\.\d+)?m?s$/.test(text) ? undefined : text;
}

/**
 * @feature AutoVerifyReceiptBlock (`'auto-verify-receipt'` inline block)
 * @invariants
 * - The same `<ToolCard />` as the turn's tool calls, under the reply the check belongs to. Closed at first (open on
 *   the verbose chat setting); it opens in place to the command and its output.
 * - Running and cancelled checks have nothing to open. A failure is told by the label and glyph, never by colour alone.
 * - Says when the agent is fixing it, which try it was, and when no tries are left. A `role="status"` line
 *   announces changes politely.
 * - Zero raw colors, pixel literals, or layout chrome.
 * @consumers `<Timeline />`, `InlineBlockRegistry`, `registerDefaultChatInlineBlocks`
 */
export function AutoVerifyReceiptBlock(
  props: InlineBlockComponentProps<AutoVerifyReceiptPayload>,
): JSX.Element {
  const t = usePrimitiveTranslate();
  const detail = useChatDetail();
  const [override, setOverride] = createSignal<boolean>();
  const [now, setNow] = createSignal(Date.now());
  const status = () => props.payload.status;
  const running = () => status() === 'running';
  const canOpen = () => status() === 'passed' || status() === 'failed';
  const open = () => canOpen() && (override() ?? detail().chatDetail === 'verbose');

  createEffect(running, (live) => {
    if (!live) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  });

  const outOfTries = () =>
    status() === 'failed' && props.payload.willRetry !== true && props.payload.attempt > 1;
  const label = (): string => {
    if (running()) return t('chat.autoVerify.running');
    if (status() === 'passed') return t('chat.autoVerify.passed');
    if (status() === 'skipped') return t('chat.autoVerify.skipped');
    return outOfTries()
      ? t('chat.autoVerify.stillFailing', { count: props.payload.attempt })
      : t('chat.autoVerify.failed');
  };
  const note = (): string | undefined => {
    if (running()) return props.payload.command;
    if (status() === 'failed') {
      if (props.payload.fixing) return t('chat.autoVerify.fixing');
      if (props.payload.willRetry !== true) return t('chat.autoVerify.yourTurn');
      return t('chat.autoVerify.attempt', { attempt: props.payload.attempt });
    }
    return props.payload.attempt > 1
      ? t('chat.autoVerify.attempt', { attempt: props.payload.attempt })
      : undefined;
  };
  const time = (): number | undefined => {
    const { startedAt, durationMs } = props.payload;
    if (running()) {
      return startedAt === undefined ? undefined : Math.max(0, now() - startedAt);
    }
    return durationMs === undefined ? undefined : Math.max(1000, durationMs);
  };
  // Without output the reason, such as a timeout, is only in the summary.
  const output = (): string | undefined =>
    status() === 'passed'
      ? passedOutput(props.payload.summary, props.payload.command)
      : (props.payload.diagnostics ?? props.payload.summary);

  return (
    <div class="ura-thinking-stack" data-auto-verify={props.id} data-status={status()}>
      <span class="sr-only" role="status" aria-live="polite">
        {[label(), note()].filter(Boolean).join('. ')}
      </span>
      <ToolCard
        lead={
          <span class="ura-tool-icon-badge" aria-hidden="true">
            <Show
              when={status() === 'failed' || status() === 'skipped'}
              fallback={<ShieldCheck class="size-3 shrink-0" />}
            >
              <Show when={status() === 'failed'} fallback={<X class="size-3 shrink-0" />}>
                <ShieldAlert class="size-3 shrink-0 text-safety-warning-fg" />
              </Show>
            </Show>
          </span>
        }
        label={label()}
        note={
          <Show when={note()}>
            {(text) => <span class="ura-tool-dur-label truncate">{text()}</span>}
          </Show>
        }
        active={running()}
        time={time()}
        status={
          <Show
            when={running()}
            fallback={
              <Show when={status() === 'passed'}>
                <Check class="size-3 text-status-success-fg shrink-0" aria-hidden="true" />
              </Show>
            }
          >
            <span class="ura-tool-spinner" aria-hidden="true" />
          </Show>
        }
        open={open()}
        onToggle={canOpen() ? () => setOverride(!open()) : undefined}
      >
        <div class="ura-tool-row-detail">
          <CommandPanel
            command={props.payload.command}
            output={output()}
            failed={status() === 'failed'}
          />
        </div>
      </ToolCard>
    </div>
  );
}

/** Registers the receipt block unless a custom/plugin override already owns the kind. */
export function ensureAutoVerifyInlineBlock(registry: InlineBlockRegistry): void {
  if (registry.has('auto-verify-receipt')) return;
  registry.register<AutoVerifyReceiptPayload>({
    kind: 'auto-verify-receipt',
    label: 'Auto-Verify receipt',
    component: AutoVerifyReceiptBlock,
  });
}
