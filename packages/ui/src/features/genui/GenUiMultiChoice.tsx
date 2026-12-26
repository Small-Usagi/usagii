import type { JSX } from '@solidjs/web';
import { CHOICE_CUSTOM_ANSWER_ID, type UiActionRejectionCode } from '@usagii/shared';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import type { GenUiBlockStatus } from '../../lib/genui-store';
import { CheckboxRowList, type CheckboxRowOption } from '../../primitives/controls/CheckboxRowList';
import {
  appendInlineAttachments,
  createAttachmentReadTracker,
  extractClipboardAttachments,
  InlineAttachmentBar,
  type InlinePromptAttachment,
  inlineDataUrlChars,
  MAX_INLINE_ATTACHMENT_COUNT,
  serializeInlineAttachments,
} from '../../primitives/controls/InlineAttachmentBar';
import { Textarea } from '../../primitives/controls/Textarea';
import { Badge } from '../../primitives/display/Badge';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { usePrimitiveTranslate } from '../../primitives/shared';
import {
  extractCustomAnswerPayload,
  extractNotePayload,
  extractSubmittedChoiceIds,
  isDismissedPayload,
} from './choice-payload';
import type { GenUiChoiceOption } from './GenUiChoice';
import { GenUiResponseBar } from './GenUiResponseBar';

const CUSTOM_ANSWER_OPTION_ID = CHOICE_CUSTOM_ANSWER_ID;
const CUSTOM_ANSWER_LABEL = 'Other…';
const CUSTOM_ANSWER_DESCRIPTION = 'Type a custom answer or paste a screenshot/file';

/** Props for {@link GenUiMultiChoice}. */
export interface GenUiMultiChoiceProps {
  readonly question: string;
  readonly options: readonly GenUiChoiceOption[];
  /** Primary button text; the live pick count is appended, e.g. `Continue (2)`. Defaults to `Submit`. */
  readonly submitLabel?: string;
  /** Adds a generated `Other…` row that opens a free-text answer with paste/attach support. */
  readonly allowCustomAnswer?: boolean;
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  readonly onSubmit: (value: Record<string, unknown>) => Promise<void>;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Multi-select question (`MultiChoice`, and `Choice` with `multiple: true`) embedded in chat via
 * `<EmbeddedSection />`: a `<CheckboxRowList />` of title + description rows whose trailing check fills
 * amber when picked, a live `N selected` badge, `+ Add note`, `Dismiss`, and a primary pill that carries
 * the pick count (`Continue (2)`). Submits `{ choiceIds, customAnswer?, attachments?, note? }` and locks
 * into a calm settled receipt listing the picked labels.
 */
export function GenUiMultiChoice(props: GenUiMultiChoiceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [picked, setPicked] = createSignal<readonly string[]>([]);
  const [customChecked, setCustomChecked] = createSignal(false);
  const [customAnswer, setCustomAnswer] = createSignal('');
  const [customAttachments, setCustomAttachments] = createSignal<readonly InlinePromptAttachment[]>(
    [],
  );
  const [noteAttachments, setNoteAttachments] = createSignal<readonly InlinePromptAttachment[]>([]);
  const customReads = createAttachmentReadTracker();

  /**
   * The custom answer and the note share one file allowance and one data budget, so the submitted
   * answer never holds more files or more data than the engine accepts.
   */
  const customAttachmentLimit = (): number =>
    Math.max(0, MAX_INLINE_ATTACHMENT_COUNT - noteAttachments().length);
  const noteAttachmentLimit = (): number =>
    Math.max(0, MAX_INLINE_ATTACHMENT_COUNT - customAttachments().length);
  const addCustomAttachments = (added: readonly InlinePromptAttachment[]): void => {
    setCustomAttachments((prev) =>
      appendInlineAttachments(
        prev,
        added,
        customAttachmentLimit(),
        inlineDataUrlChars(noteAttachments()),
      ),
    );
  };

  /** The generated "Other…" row is offered only when no listed option already uses its id. */
  const customAnswerOffered = (): boolean =>
    Boolean(props.allowCustomAnswer) &&
    !props.options.some((opt) => opt.id === CUSTOM_ANSWER_OPTION_ID);

  createEffect(
    () => ({
      settledIds: extractSubmittedChoiceIds(props.submittedValue),
      settledCustom: extractCustomAnswerPayload(props.submittedValue),
    }),
    ({ settledIds, settledCustom }) => {
      if (settledIds !== null) {
        setPicked(settledIds);
      }
      if (settledCustom !== undefined) {
        setCustomAnswer(settledCustom);
        setCustomChecked(true);
      }
    },
  );

  const isCustomActive = (): boolean => customAnswerOffered() && customChecked();

  const rows = createMemo((): readonly CheckboxRowOption[] => {
    const base = props.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      description: opt.desc,
    }));
    if (!customAnswerOffered()) return base;
    return [
      ...base,
      {
        id: CUSTOM_ANSWER_OPTION_ID,
        label: CUSTOM_ANSWER_LABEL,
        description: CUSTOM_ANSWER_DESCRIPTION,
      },
    ];
  });

  const rowValue = (): readonly string[] =>
    isCustomActive() ? [...picked(), CUSTOM_ANSWER_OPTION_ID] : picked();

  const isDismissed = (): boolean =>
    props.status === 'submitted' && isDismissedPayload(props.submittedValue);
  const isSettled = (): boolean =>
    props.status === 'submitted' ||
    props.status === 'aborted' ||
    props.rejectionCode === 'stale_action' ||
    props.rejectionCode === 'wrong_turn' ||
    props.rejectionCode === 'not_found';
  const isBusy = (): boolean => props.status === 'submitting';
  const isDisabled = (): boolean =>
    isSettled() || isBusy() || (!props.turnActive && props.status !== 'ready');

  const togglePick = (id: string, checked: boolean): void => {
    if (isDisabled()) return;
    if (id === CUSTOM_ANSWER_OPTION_ID && customAnswerOffered()) {
      setCustomChecked(checked);
      return;
    }
    setPicked((prev) => {
      if (checked) return prev.includes(id) ? prev : [...prev, id];
      return prev.filter((item) => item !== id);
    });
  };

  const handleCustomPaste = (event: ClipboardEvent): void => {
    void customReads.track(extractClipboardAttachments(event)).then(addCustomAttachments);
  };

  const hasCustomContent = (): boolean =>
    customAnswer().trim().length > 0 || customAttachments().length > 0;

  const settledSummary = (): string => {
    if (isDismissed()) {
      return props.turnActive
        ? 'Dismissed — agent notified.'
        : 'Dismissed — recorded for next turn.';
    }
    const ids = extractSubmittedChoiceIds(props.submittedValue) ?? picked();
    const labels = ids.map((id) => props.options.find((opt) => opt.id === id)?.label ?? id);
    const custom = extractCustomAnswerPayload(props.submittedValue);
    if (custom) labels.push(custom);
    return labels.length > 0 ? t('genui.choice.selected', { label: labels.join(', ') }) : '';
  };

  const errorMessage = (): string | undefined => {
    if (props.status !== 'rejected' || !props.rejectionCode) return undefined;
    return t(`genui.error.${props.rejectionCode}`);
  };

  const submitDisabled = (): boolean =>
    picked().length === 0 && !(isCustomActive() && hasCustomContent());

  const submitButtonLabel = (): string => {
    if (isBusy()) return t('genui.submitting');
    const base = props.submitLabel ?? t('genui.submit');
    return picked().length > 0 ? `${base} (${picked().length})` : base;
  };

  return (
    <EmbeddedSection
      title={props.question}
      badge={
        <Show
          when={props.status === 'submitted' || isDismissed()}
          fallback={<Badge tone="neutral">{`${picked().length} selected`}</Badge>}
        >
          <Badge tone={isDismissed() ? 'neutral' : 'success'}>
            {isDismissed() ? 'Dismissed' : t('genui.submitted')}
          </Badge>
        </Show>
      }
      onQuote={props.onQuote}
      footer={
        <GenUiResponseBar
          hideNote={isCustomActive()}
          allowAttachments={customAnswerOffered()}
          readingElsewhere={customReads.reading()}
          attachmentLimit={noteAttachmentLimit()}
          attachmentDataUrlCharsElsewhere={inlineDataUrlChars(customAttachments())}
          onAttachmentsChange={setNoteAttachments}
          submitLabel={submitButtonLabel()}
          submitDisabled={submitDisabled()}
          loading={isBusy()}
          settled={props.status === 'submitted' || isDismissed()}
          dismissed={isDismissed()}
          settledSummary={settledSummary()}
          attachedNote={extractNotePayload(props.submittedValue)}
          disabled={isDisabled()}
          onSubmit={(note, noteFiles) => {
            const custom = isCustomActive() ? customAnswer().trim() : '';
            const files = [
              ...(isCustomActive() ? serializeInlineAttachments(customAttachments()) : []),
              ...(noteFiles ?? []),
            ];
            const ids = [...picked()];
            if (ids.length === 0 && !custom && files.length === 0) return;
            void props.onSubmit({
              choiceIds: ids,
              ...(custom ? { customAnswer: custom } : {}),
              ...(files.length > 0 ? { attachments: files } : {}),
              ...(note ? { note } : {}),
            });
          }}
          onDismiss={(note, noteFiles) => {
            void props.onSubmit({
              dismissed: true,
              ...(noteFiles && noteFiles.length > 0 ? { attachments: noteFiles } : {}),
              ...(note ? { note } : {}),
            });
          }}
        />
      }
    >
      <CheckboxRowList
        label={props.question}
        options={rows()}
        value={rowValue()}
        disabled={isDisabled()}
        onChange={(_next, id, checked) => togglePick(id, checked)}
      />

      <Show when={isCustomActive() && !isSettled()}>
        <div class="ura-genui-custom-answer">
          <Textarea
            label="Custom answer"
            hideLabel
            value={customAnswer()}
            disabled={isDisabled()}
            placeholder="Type your answer or paste a screenshot/file…"
            onInput={(value) => setCustomAnswer(value)}
            onPaste={handleCustomPaste}
          />
          <InlineAttachmentBar
            attachments={customAttachments()}
            disabled={isDisabled()}
            maxAttachments={customAttachmentLimit()}
            trackRead={customReads.track}
            onAdd={addCustomAttachments}
            onRemove={(id) => setCustomAttachments((prev) => prev.filter((item) => item.id !== id))}
          />
        </div>
      </Show>

      <Show when={errorMessage()}>
        {(msg) => (
          <p role="alert" class="text-caption text-safety-error-fg m-0">
            {msg()}
          </p>
        )}
      </Show>
    </EmbeddedSection>
  );
}
