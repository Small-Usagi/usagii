import type { JSX } from '@solidjs/web';
import type { SendQueueMode } from '@usagii/shared';
import { Show } from 'solid-js';
import { ArrowRight, ArrowUp, CornerDownLeft, Queue } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface ComposerSendButtonProps {
  /** Set while the draft is a `!cmd`: the button runs it in the terminal, also during a turn. */
  readonly shellLine?: { readonly refused: boolean } | undefined;
  readonly activeOpenTurnId: string | null;
  readonly isAcpUnavailable: boolean;
  readonly canSendCurrent: boolean;
  readonly canSendMidStream: boolean;
  readonly effectiveMidStreamMode: SendQueueMode;
  /** What plain Enter does while the agent works; Ctrl+Enter does the other. */
  readonly defaultMidStreamMode: SendQueueMode;
  readonly midStreamSending: boolean;
  readonly onSendDraft: () => void;
  readonly onStopActiveTurn: (turnId: string) => void;
  readonly onSendMidStream: (mode: SendQueueMode) => void;
}

/** Send, Stop, Steer or Queue in the composer toolbar; for a shell line, Run. */
export function ComposerSendButton(props: ComposerSendButtonProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <Show when={props.shellLine} fallback={<MessageButton {...props} />}>
      {(line) => (
        <button
          type="button"
          aria-label={t('chat.composer.shellRun')}
          data-tooltip={t('chat.composer.shellRun')}
          data-shortcut="Enter"
          disabled={line().refused}
          onClick={() => props.onSendDraft()}
          class="ura-chat-run ura-btn-kinetic w-8 h-8 shrink-0 rounded-pill border-0 bg-accent-solid hover:bg-accent-solid-hover text-accent-on-solid inline-flex items-center justify-center cursor-pointer disabled:cursor-not-allowed transition-colors duration-fast ease-motion focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
        >
          <CornerDownLeft class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
        </button>
      )}
    </Show>
  );
}

function MessageButton(props: ComposerSendButtonProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const steerFirst = () => props.defaultMidStreamMode === 'steer';
  const modeHint = (steer: boolean): string =>
    steer ? t('chat.composer.steerTooltip') : t('chat.composer.queueTooltip');

  return (
    <Show
      when={props.activeOpenTurnId}
      fallback={
        <button
          type="button"
          aria-label={t('chat.composer.send')}
          data-tooltip={
            props.isAcpUnavailable
              ? t('chat.composer.harnessNoneAvailable')
              : t('chat.composer.send')
          }
          data-shortcut="Enter"
          disabled={!props.canSendCurrent}
          onClick={() => props.onSendDraft()}
          class="ura-chat-send ura-btn-kinetic w-8 h-8 shrink-0 rounded-pill border-0 bg-fg-primary hover:bg-accent-solid text-bg-elevated hover:text-accent-on-solid inline-flex items-center justify-center cursor-pointer disabled:cursor-not-allowed transition-colors duration-fast ease-motion focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
        >
          <ArrowUp class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
          <span class="sr-only">{t('chat.composer.send')}</span>
        </button>
      }
    >
      {(runningTurnId) => (
        <Show
          // Mid-stream sends carry text only: an image/ref-only draft keeps Stop visible
          // (a disabled send button would otherwise hide it during the running turn).
          when={props.canSendMidStream}
          fallback={
            <button
              type="button"
              aria-label={t('chat.composer.stop')}
              data-tooltip={t('chat.composer.stop')}
              onClick={() => props.onStopActiveTurn(runningTurnId())}
              class="ura-chat-stop w-8 h-8 shrink-0 rounded-pill border-0 bg-element-fill-hover text-safety-error-fg hover:bg-element-fill-selected inline-flex items-center justify-center cursor-pointer active:scale-press transition-colors duration-fast ease-motion focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
            >
              <span class="ura-chat-stop-glyph" aria-hidden="true" />
            </button>
          }
        >
          <button
            type="button"
            aria-label={
              props.effectiveMidStreamMode === 'steer'
                ? t('chat.composer.sendSteer')
                : t('chat.composer.sendQueue')
            }
            data-tooltip={modeHint(steerFirst())}
            data-shortcut="Enter"
            data-tooltip-alt={modeHint(!steerFirst())}
            data-shortcut-alt="Ctrl+Enter"
            disabled={props.midStreamSending}
            aria-busy={props.midStreamSending ? 'true' : 'false'}
            onClick={() => props.onSendMidStream(props.effectiveMidStreamMode)}
            class="ura-chat-send ura-btn-kinetic w-8 h-8 shrink-0 rounded-pill border-0 bg-accent-solid hover:bg-accent-solid-hover text-accent-on-solid inline-flex items-center justify-center cursor-pointer transition-colors duration-fast ease-motion focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
          >
            <Show
              when={props.effectiveMidStreamMode === 'steer'}
              fallback={<Queue class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            >
              <ArrowRight class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            </Show>
          </button>
        </Show>
      )}
    </Show>
  );
}
