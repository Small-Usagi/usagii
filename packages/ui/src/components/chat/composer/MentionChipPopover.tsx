import type { JSX } from '@solidjs/web';
import type { ComposerTriggerPrefix } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { formatTokenBadge } from '../../../features/composer/trigger-controller';
import type { MentionDraftPart } from '../../../lib/ordered-draft';
import {
  AttachmentPreviewCard,
  attachmentTextKind,
  clipAttachmentExcerpt,
} from '../../../primitives/controls/AttachmentChip';
import { GlassPopover } from '../../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface MentionChipPopoverProps {
  /** The chip whose preview is open; nothing closes it. */
  readonly part: MentionDraftPart | undefined;
  readonly anchor: () => HTMLElement | undefined;
  readonly onClose: () => void;
}

const GROUP = {
  '@': 'composer.trigger.group.agents',
  '/': 'composer.trigger.group.commands',
  $: 'composer.trigger.group.skills',
  '#': 'composer.trigger.group.knowledge',
  '!': 'composer.trigger.group.workspace',
} as const satisfies Record<ComposerTriggerPrefix, string>;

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

  const kind = (part: MentionDraftPart): string =>
    part.mentionKind === 'file' || part.mentionKind === 'folder'
      ? t(`chat.composer.attachments.kind.${part.mentionKind}`)
      : t(GROUP[part.prefix]);
  const facts = (part: MentionDraftPart): string[] => [
    ...(part.label === part.ref ? [] : [part.ref]),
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
      part.prefix === '!' && attachmentTextKind('', part.label) !== 'prose',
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
