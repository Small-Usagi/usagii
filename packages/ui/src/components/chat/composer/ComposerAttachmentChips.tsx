import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import type { DraftPart } from '../../../lib/ordered-draft';
import { UnstyledButton } from '../../../primitives/controls/UnstyledButton';
import { FileText, GitPullRequest, MessageSquare, X } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';

type ForgeRefPart = Extract<DraftPart, { kind: 'forge_ref' }>;

/** Props for {@link ComposerAttachmentChips}. */
export interface ComposerAttachmentChipsProps {
  readonly attachments: readonly ForgeRefPart[];
  readonly onRemove: (partId: string) => void;
}

const KIND_ICON = {
  session: MessageSquare,
  file: FileText,
  pr: GitPullRequest,
  issue: GitPullRequest,
} as const;

/**
 * @feature ComposerAttachmentChips
 * @invariants
 * - A session, file, PR or issue attached to the draft renders as one inline chip at the start of
 *   the draft area, in the same row style as `<GenUiReferenceChips />`. Attaching never splits the
 *   text the user is typing into separate segments.
 * - Each chip shows a kind icon and the attachment's label; its accessible name says the kind, so a
 *   screen reader hears "Session: Fix login" and not a bare title.
 * - Each chip removes itself; there is no Clear all.
 * - Attaching a session only adds the reference. Nothing about the source session is read until
 *   the draft is sent, and that read never starts the source session's queued follow-up.
 * @consumers `<Composer />`
 */
export function ComposerAttachmentChips(props: ComposerAttachmentChipsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const kindLabel = (kind: ForgeRefPart['kindTag']): string =>
    t(`chat.composer.attachments.kind.${kind}`);

  return (
    <Show when={props.attachments.length > 0}>
      <ul
        class="ura-chat-ref-chips"
        aria-label={t('chat.composer.attachments.label', { count: props.attachments.length })}
        data-composer-attachments="true"
      >
        <For each={props.attachments}>
          {(part) => {
            const Glyph = KIND_ICON[part.kindTag];
            return (
              <li
                class="ura-chat-ref-chip"
                data-ref-kind={part.kindTag}
                data-draft-part={part.id}
                title={`${kindLabel(part.kindTag)}: ${part.label}`}
              >
                <span class="ura-chat-ref-chip-label">
                  <Glyph class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span class="sr-only">{kindLabel(part.kindTag)}: </span>
                  <span class="truncate">{part.label}</span>
                </span>
                <UnstyledButton
                  type="button"
                  variant="ref-chip-remove"
                  aria-label={t('chat.composer.attachments.remove', { label: part.label })}
                  onClick={() => props.onRemove(part.id)}
                >
                  <X class="stroke-icon w-3 h-3" aria-hidden="true" />
                </UnstyledButton>
              </li>
            );
          }}
        </For>
      </ul>
    </Show>
  );
}
