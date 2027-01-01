import type { JSX } from '@solidjs/web';

import { createMemo, Show } from 'solid-js';
import { formatTokenBadge } from '../../../features/composer/trigger-controller';
import type { MentionDraftPart } from '../../../lib/ordered-draft';
import { referenceTarget } from '../../../lib/sent-references';
import {
  AttachmentPreviewCard,
  attachmentTextKind,
  clipAttachmentExcerpt,
} from '../../../primitives/controls/AttachmentChip';
import { GlassPopover } from '../../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { referenceKindLabel } from '../reference-kinds';

export interface MentionChipPopoverProps {
  /** The chip whose preview is open; nothing closes it. */
  readonly part: MentionDraftPart | undefined;
  readonly anchor: () => HTMLElement | undefined;
  readonly onClose: () => void;
}

/**
 * What a context chip in the message box sends along.
 *
 * @feature MentionChipPopover
 * @invariants
 * - The same `<AttachmentPreviewCard />` as other attachment chips: what it is, its name, its size in tokens, how
 *   many secrets were hidden, and the start of its text. Each fact only once the engine has read the content.
 * - Shows the masked text (`preview`, else a `content` that came masked), never the original.
 * @consumers `<Composer />`
 */
export function MentionChipPopover(props: MentionChipPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  // Kept while the popover animates out.
  const shown = createMemo<MentionDraftPart | undefined>((prev) => props.part ?? prev);

  const kind = (part: MentionDraftPart): string => referenceKindLabel(t, part.mentionKind);
  /** A file's path or a commit's id, unless the chip already says it. A session's id tells nobody anything. */
  const target = (part: MentionDraftPart): string => {
    const value = part.mentionKind === 'thread' ? '' : referenceTarget(part.ref);
    return value === part.label ? '' : value;
  };
  const facts = (part: MentionDraftPart): string[] => [
    ...(target(part) ? [target(part)] : []),
    ...(part.tokenCount
      ? [t('github.chip.tokens', { tokens: formatTokenBadge(part.tokenCount) })]
      : []),
    ...(part.secretWarnings
      ? [t('composer.pill.secretsMasked', { count: part.secretWarnings })]
      : []),
  ];
  const excerpt = (part: MentionDraftPart) =>
    clipAttachmentExcerpt(
      part.preview?.text ?? part.content ?? '',
      part.mentionKind !== 'skill' &&
        part.mentionKind !== 'thread' &&
        attachmentTextKind('', part.label) !== 'prose',
      part.preview?.truncated,
    );

  return (
    <GlassPopover
      open={props.part !== undefined}
      onClose={() => props.onClose()}
      role="dialog"
      ariaLabel={shown()?.label}
      placement="up"
      align="start"
      padding="compact"
      anchorEl={props.anchor}
    >
      <Show when={shown()}>
        {(part) => (
          <AttachmentPreviewCard
            label={part().label}
            preview={{ kind: kind(part()), meta: facts(part()), excerpt: excerpt(part()) }}
          />
        )}
      </Show>
    </GlassPopover>
  );
}
