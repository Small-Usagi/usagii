import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import { isModKey } from '../../lib/platform';
import { Button } from '../../primitives/controls/Button';
import { Textarea } from '../../primitives/controls/Textarea';
import { Badge } from '../../primitives/display/Badge';
import { X } from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import type { GenUiQuoteRequest } from './GenUiBlock';

/** A quoted GenUI block reference staged above the chat composer. */
export interface GenUiQuotedReference {
  readonly id: string;
  readonly blockId: string;
  readonly threadId?: string;
  readonly kind: string;
  readonly title: string;
  readonly comment: string;
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Formats staged GenUI block references into a clean prompt preamble. */
export function formatQuotedReferencesForPrompt(refs: readonly GenUiQuotedReference[]): string {
  if (refs.length === 0) return '';
  const lines = refs.map((ref) => {
    // One line per header: the engine reads the block id from the `(#id)]` that ends the line.
    const header = `[Ref: ${oneLine(ref.kind)} — ${oneLine(ref.title)} (#${ref.blockId})]`;
    return ref.comment.trim() ? `${header}\n> ${ref.comment.trim()}` : header;
  });
  return `${lines.join('\n\n')}\n\n`;
}

/** Props for {@link GenUiQuotePopover}. */
export interface GenUiQuotePopoverProps {
  readonly request: GenUiQuoteRequest | null;
  readonly onClose: () => void;
  readonly onCommit: (reference: GenUiQuotedReference) => void;
}

let nextQuoteSeq = 1;

/**
 * Flat frosted `<GlassPopover />` comment box opened from any `<EmbeddedSection />` Quote button,
 * staging a {@link GenUiQuotedReference} into the composer's docked reference tray.
 */
export function GenUiQuotePopover(props: GenUiQuotePopoverProps): JSX.Element {
  const [comment, setComment] = createSignal('');

  createEffect(
    () => props.request,
    (request) => {
      if (request) {
        setComment('');
      }
    },
  );

  const commit = (): void => {
    const req = props.request;
    if (!req) return;
    // Textarea has no key handler, so the wrapper below catches Ctrl+Enter from it.
    props.onCommit({
      id: `quote-${nextQuoteSeq++}`,
      blockId: req.blockId,
      ...(req.threadId !== undefined ? { threadId: req.threadId } : {}),
      kind: req.kind,
      title: req.title,
      comment: comment().trim(),
    });
    setComment('');
    props.onClose();
  };

  return (
    <GlassPopover
      open={props.request !== null}
      onClose={props.onClose}
      role="dialog"
      ariaLabel="Quote block into composer"
      placement="down"
      align="end"
      anchorEl={() => props.request?.anchorEl}
    >
      <Show when={props.request}>
        {(req) => (
          <div class="ura-genui-quote-popover flex flex-col gap-2">
            <div class="ura-genui-quote-target">
              <div class="flex items-center gap-1.5 min-w-0">
                <Badge tone="warning">{req().kind}</Badge>
                <span class="text-caption font-heading text-fg-primary truncate">
                  {req().title}
                </span>
              </div>
              <Button
                size="xs"
                variant="ghost"
                iconOnly
                ariaLabel="Close quote popover"
                onClick={props.onClose}
              >
                <X class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
              </Button>
            </div>

            <Textarea
              label="Comment on referenced block"
              hideLabel
              value={comment()}
              placeholder="Add a comment or question about this block…"
              onInput={setComment}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && isModKey(event)) {
                  event.preventDefault();
                  commit();
                }
              }}
            />

            <div class="flex items-center justify-between gap-2">
              <span class="text-caption font-ui tabular-nums text-fg-muted">
                Ctrl+Enter to attach
              </span>
              <Button size="sm" variant="primary" onClick={commit}>
                Add to composer
              </Button>
            </div>
          </div>
        )}
      </Show>
    </GlassPopover>
  );
}
