import type { JSX } from '@solidjs/web';
import { children, Show } from 'solid-js';
import { Button } from '../../primitives/controls/Button';
import { FileDropHint } from '../../primitives/controls/file-drop';
import { ArrowUp, Paperclip, Square } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface SideChatComposerProps {
  readonly value: string;
  readonly placeholder: string;
  readonly label: string;
  readonly canSend: boolean;
  /** True while the side conversation has an open turn (drives the Send → Stop swap). */
  readonly busy?: boolean;
  /** Set false to keep the send action visible during a run. */
  readonly showStop?: boolean;
  /** Muted mono hint on the toolbar's left (e.g. `Esc to stop`). */
  readonly hint?: string;
  /** Note under the shell (e.g. "side answers stay in this thread"). */
  readonly note?: string;
  /** Set while files are dragged over the side chat. */
  readonly dropLabel?: string;
  /** Docked on the composer's top edge (the last error). */
  readonly docked?: JSX.Element;
  /** Attachment chips rendered above the textarea inside the composer shell. */
  readonly attachments?: JSX.Element;
  /** Leading toolbar controls (attach menu, sandboxed permission selector, context view). */
  readonly leadingTools?: JSX.Element;
  /** Trailing toolbar element before the send action (the sandboxed model + effort capsule). */
  readonly capsule?: JSX.Element;
  readonly attachLabel?: string;
  readonly onAttachFile?: (file: File) => void;
  readonly onPaste?: (event: ClipboardEvent) => void;
  readonly onInput: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onStop?: () => void;
  /** Escape in the input. */
  readonly onEscape?: () => void;
  /** Accessible name of the send button; defaults to the shared `Send`. */
  readonly sendLabel?: string;
}

/**
 * One composer for every side chat, always the full shell: the main chat's floating shell (16px
 * panel, elevated fill, hairline, floating elevation + top specular, accent focus ring), optional
 * attachment chips, a two-row borderless textarea, and the pill toolbar (attach, permissions,
 * context, model capsule, 32px send / Stop) below it.
 */
export function SideChatComposer(props: SideChatComposerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  let fileInput: HTMLInputElement | undefined;
  // Reading an element prop builds it again, and a `ref` in the spare copy would win: build the tools once.
  const leadingTools = children(() => props.leadingTools);
  const sendLabel = (): string => props.sendLabel ?? t('sideChat.send');

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && props.onEscape) {
      event.preventDefault();
      props.onEscape();
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    if (props.canSend) props.onSubmit();
  };

  return (
    <form
      class="ura-sidechat-composer"
      data-sidechat-composer="true"
      onSubmit={(event) => {
        event.preventDefault();
        if (props.canSend) props.onSubmit();
      }}
    >
      {props.docked}
      <div class="ura-chat-composer-shell ura-sidechat-composer-shell">
        <FileDropHint show={props.dropLabel !== undefined} label={props.dropLabel ?? ''} />
        <Show when={props.attachments}>
          {(chips) => <div class="ura-sidechat-draft-chips">{chips()}</div>}
        </Show>
        <textarea
          class="ura-chat-textarea ura-sidechat-composer-input"
          rows={2}
          placeholder={props.placeholder}
          aria-label={props.label}
          value={props.value}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onKeyDown={handleKeyDown}
          onPaste={(event) => props.onPaste?.(event)}
        />
        <div class="ura-chat-composer-toolbar">
          <div class="ura-chat-composer-actions ura-cmp-dock">
            {leadingTools()}
            <Show when={!leadingTools() && props.attachLabel && props.onAttachFile}>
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
            <Show when={props.hint}>
              <span class="ura-sidechat-composer-hint">{props.hint}</span>
            </Show>
          </div>
          <div class="ura-chat-composer-controls">
            {props.capsule}
            <Show
              when={props.busy && props.showStop !== false}
              fallback={
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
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
                size="md"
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
