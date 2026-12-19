import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { ArrowUp, Paperclip, Square } from '../../primitives/icon';
import { Button } from '../primitives';
import { usePrimitiveTranslate } from '../primitives/shared';

export interface SideChatComposerProps {
  /** `parallel`: full shell (attach + model capsule). `quote` / `worker`: compact single input. */
  readonly variant: 'quote' | 'parallel' | 'worker';
  readonly value: string;
  readonly placeholder: string;
  readonly label: string;
  readonly canSend: boolean;
  /** True while the side conversation has an open turn (drives the Send → Stop swap). */
  readonly busy?: boolean;
  /** Set false to keep the send action visible during a run (worker steering composer). */
  readonly showStop?: boolean;
  /** Muted mono hint on the toolbar's left (e.g. `Esc to stop`). */
  readonly hint?: string;
  /** Note under the shell (e.g. the quote thread's "answers stay in this thread"). */
  readonly note?: string;
  /** Trailing toolbar element before the send action (the model + effort capsule). */
  readonly capsule?: JSX.Element;
  readonly attachLabel?: string;
  readonly onAttachFile?: (file: File) => void;
  readonly onInput: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onStop?: () => void;
  /** Escape in the input (worker steering: stop the running worker). */
  readonly onEscape?: () => void;
  /** Accessible name of the send button; defaults to the shared `Send`. */
  readonly sendLabel?: string;
}

/**
 * One composer grammar for every side-chat surface: the main chat's floating shell (16px panel,
 * elevated fill, hairline, floating elevation + top specular, accent focus ring), a borderless
 * composer textarea, and the pill toolbar below it. Quote and worker keep the compact single-line
 * height; parallel carries the attach pill and the model/effort capsule.
 */
export function SideChatComposer(props: SideChatComposerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  let fileInput: HTMLInputElement | undefined;
  const sendLabel = (): string => props.sendLabel ?? t('sideChat.send');
  const sendSize = (): 'sm' | 'md' => (props.variant === 'parallel' ? 'md' : 'sm');

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && props.onEscape) {
      event.preventDefault();
      props.onEscape();
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (props.canSend) props.onSubmit();
  };

  return (
    <form
      class="ura-sidechat-composer"
      data-sidechat-composer={props.variant}
      onSubmit={(event) => {
        event.preventDefault();
        if (props.canSend) props.onSubmit();
      }}
    >
      <div class="ura-chat-composer-shell ura-sidechat-composer-shell">
        <textarea
          class="ura-chat-textarea ura-sidechat-composer-input"
          data-compact={props.variant === 'parallel' ? undefined : 'true'}
          rows={props.variant === 'parallel' ? 2 : 1}
          placeholder={props.placeholder}
          aria-label={props.label}
          value={props.value}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onKeyDown={handleKeyDown}
        />
        <div class="ura-chat-composer-toolbar">
          <div class="ura-chat-composer-actions">
            <Show when={props.attachLabel && props.onAttachFile}>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                ariaLabel={props.attachLabel}
                title={props.attachLabel}
                onClick={() => fileInput?.click()}
              >
                <Paperclip class="size-4" aria-hidden="true" />
              </Button>
              {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: Solid 2.0 uses lowercase tabindex={-1} */}
              <input
                ref={(el) => {
                  fileInput = el;
                }}
                type="file"
                class="sr-only"
                tabindex={-1}
                aria-hidden="true"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  if (file) props.onAttachFile?.(file);
                  event.currentTarget.value = '';
                }}
              />
            </Show>
            {props.capsule}
            <Show when={props.hint}>
              <span class="ura-sidechat-composer-hint">{props.hint}</span>
            </Show>
          </div>
          <div class="ura-chat-composer-controls">
            <Show
              when={props.busy && props.showStop !== false}
              fallback={
                <Button
                  type="submit"
                  variant="primary"
                  size={sendSize()}
                  iconOnly
                  disabled={!props.canSend}
                  ariaLabel={sendLabel()}
                  title={sendLabel()}
                >
                  <ArrowUp class="size-4" aria-hidden="true" />
                </Button>
              }
            >
              <Button
                type="button"
                variant="destructive"
                size={sendSize()}
                iconOnly
                ariaLabel={t('sideChat.stop')}
                title={t('sideChat.stop')}
                onClick={() => props.onStop?.()}
              >
                <Square class="size-3" aria-hidden="true" />
              </Button>
            </Show>
          </div>
        </div>
      </div>
      <Show when={props.note}>
        <p class="ura-sidechat-composer-note">{props.note}</p>
      </Show>
    </form>
  );
}
