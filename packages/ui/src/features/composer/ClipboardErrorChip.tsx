import type { JSX } from '@solidjs/web';
import { type ClipboardErrorCandidate, encodeComposerRefArg } from '@usagii/shared';
import { Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { MentionDraftPart } from '../../lib/ordered-draft';
import { PillButton } from '../../primitives/controls/PillButton';
import { Plus, X } from '../../primitives/icon';

/** `TypeError in auth.ts:42`, or just the error when no source line is known. */
export function clipboardErrorLabel(candidate: ClipboardErrorCandidate): string {
  return candidate.location
    ? `${candidate.errorName} in ${candidate.location}`
    : candidate.errorName;
}

/** The composer pill an attached clipboard error becomes (serialized inside the user turn only). */
export function clipboardErrorMention(
  candidate: ClipboardErrorCandidate,
): Omit<MentionDraftPart, 'id' | 'kind'> {
  const label = clipboardErrorLabel(candidate);
  return {
    prefix: '!',
    mentionKind: 'errors',
    ref: `!errors:${encodeComposerRefArg(label)}`,
    label,
    tokenCount: candidate.tokenCount,
    secretWarnings: candidate.maskedSecretCount,
    content: candidate.content,
  };
}

export interface ClipboardErrorChipProps {
  readonly candidate: ClipboardErrorCandidate | null;
  readonly onAttach: (candidate: ClipboardErrorCandidate) => void;
  readonly onDismiss: () => void;
}

/**
 * @feature ClipboardErrorChip
 * @invariants
 * - Offers the error found on the clipboard; nothing reaches the draft until Attach is pressed.
 * - Sits inside the message box, where attachments go; a dashed outline means not attached yet.
 * - Two `<PillButton />` controls (Attach, Dismiss); the content was masked and sized by the engine.
 * - The `aria-live` region stays mounted so the offer is announced politely.
 * @consumers `components/chat/Composer.tsx`
 */
export function ClipboardErrorChip(props: ClipboardErrorChipProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const detail = (candidate: ClipboardErrorCandidate): string => {
    const others = Math.max(0, candidate.files.length - 1);
    const tokens = candidate.tokenCount;
    if (others === 0) return t('clipboardError.detail', { tokens });
    if (others === 1) return t('clipboardError.detailWithFile', { tokens });
    return t('clipboardError.detailWithFiles', { files: others, tokens });
  };
  return (
    <div aria-live="polite" data-clipboard-error-live="true">
      <Show when={props.candidate}>
        {(candidate) => (
          <div class="ura-clipboard-error-chip" data-clipboard-error-chip={candidate().hash}>
            <PillButton
              variant="ghost"
              size="sm"
              compact
              ariaLabel={t('clipboardError.attach', {
                label: clipboardErrorLabel(candidate()),
                detail: detail(candidate()),
              })}
              title={`${t('clipboardError.attachTitle')} (${detail(candidate())})`}
              onClick={() => props.onAttach(candidate())}
            >
              <Plus class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              <span class="truncate">{clipboardErrorLabel(candidate())}</span>
            </PillButton>
            <PillButton
              variant="ghost"
              size="sm"
              iconOnly
              ariaLabel={t('clipboardError.dismiss')}
              title={t('clipboardError.dismiss')}
              onClick={() => props.onDismiss()}
            >
              <X class="stroke-icon w-3 h-3" aria-hidden="true" />
            </PillButton>
            <span class="ura-clipboard-error-hint">{t('clipboardError.notAttached')}</span>
          </div>
        )}
      </Show>
    </div>
  );
}
