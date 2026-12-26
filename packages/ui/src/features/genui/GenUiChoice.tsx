import type { JSX } from '@solidjs/web';
import { CHOICE_CUSTOM_ANSWER_ID, type UiActionRejectionCode } from '@usagii/shared';
import { createEffect, createMemo, createSignal, Match, Show, Switch } from 'solid-js';
import type { GenUiBlockStatus } from '../../lib/genui-store';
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
import { RadioRowList } from '../../primitives/controls/RadioRowList';
import { Textarea } from '../../primitives/controls/Textarea';
import { Badge } from '../../primitives/display/Badge';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { usePrimitiveTranslate } from '../../primitives/shared';
import {
  extractCustomAnswerPayload,
  extractNotePayload,
  extractSubmittedChoiceId,
  isDismissedPayload,
} from './choice-payload';
import { GenUiChoiceCards } from './GenUiChoiceCards';
import { GenUiMultiChoice } from './GenUiMultiChoice';
import { GenUiResponseBar } from './GenUiResponseBar';

const CUSTOM_ANSWER_OPTION_ID = CHOICE_CUSTOM_ANSWER_ID;
const CUSTOM_ANSWER_LABEL = 'Other…';

export interface GenUiChoiceOption {
  readonly id: string;
  readonly label: string;
  readonly desc?: string;
  /** Card layout only: footer text on the left, such as "2 panes". */
  readonly meta?: string;
  /** Card layout only: footer tag on the right, such as "Default". */
  readonly tag?: string;
}

export interface GenUiChoiceProps {
  readonly question: string;
  readonly options: readonly GenUiChoiceOption[];
  readonly submitLabel?: string;
  readonly multiple?: boolean;
  readonly layout?: 'list' | 'cards';
  readonly allowCustomAnswer?: boolean;
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly turnActive: boolean;
  readonly onSubmit: (value: Record<string, unknown>) => Promise<void>;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Interactive single-select, multi-select, or card-button `Choice` macro embedded in chat via
 * `<EmbeddedSection />` with `+ Add note` and `Dismiss` support. `multiple: true` renders
 * {@link GenUiMultiChoice}, the shared multi-select surface.
 */
export function GenUiChoice(props: GenUiChoiceProps): JSX.Element {
  return (
    <Show when={props.multiple} fallback={<GenUiSingleChoice {...props} />}>
      <GenUiMultiChoice
        question={props.question}
        options={props.options}
        submitLabel={props.submitLabel}
        allowCustomAnswer={props.allowCustomAnswer}
        status={props.status}
        submittedValue={props.submittedValue}
        rejectionCode={props.rejectionCode}
        turnActive={props.turnActive}
        onSubmit={props.onSubmit}
        onQuote={props.onQuote}
      />
    </Show>
  );
}

/** Single-select `Choice`: radio rows (`layout: 'list'`) or card buttons (`layout: 'cards'`). */
function GenUiSingleChoice(props: GenUiChoiceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [selected, setSelected] = createSignal<string | null>(null);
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
      settledId: extractSubmittedChoiceId(props.submittedValue),
      settledCustom: extractCustomAnswerPayload(props.submittedValue),
    }),
    ({ settledId, settledCustom }) => {
      if (settledId !== null) {
        setSelected(settledId);
      }
      if (settledCustom !== undefined) {
        setCustomAnswer(settledCustom);
      }
    },
  );

  const isCustomActive = (): boolean =>
    customAnswerOffered() && selected() === CUSTOM_ANSWER_OPTION_ID;

  const singleOptions = createMemo(() => {
    const base = props.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      description: opt.desc,
      meta: opt.meta,
      tag: opt.tag,
    }));
    if (!customAnswerOffered()) return base;
    return [
      ...base,
      {
        id: CUSTOM_ANSWER_OPTION_ID,
        label: CUSTOM_ANSWER_LABEL,
        description: 'Type a custom answer or paste a screenshot/file',
      },
    ];
  });

  const handleCustomPaste = (event: ClipboardEvent): void => {
    void customReads.track(extractClipboardAttachments(event)).then(addCustomAttachments);
  };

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

  const settledSummary = (): string => {
    if (isDismissed()) {
      return props.turnActive
        ? 'Dismissed — agent notified.'
        : 'Dismissed — recorded for next turn.';
    }
    const custom = extractCustomAnswerPayload(props.submittedValue);
    if (custom) {
      return t('genui.choice.selected', { label: custom });
    }
    const id = extractSubmittedChoiceId(props.submittedValue) ?? selected();
    const label =
      id === CUSTOM_ANSWER_OPTION_ID && customAnswerOffered()
        ? CUSTOM_ANSWER_LABEL
        : (props.options.find((opt) => opt.id === id)?.label ?? id ?? '');
    return label ? t('genui.choice.selected', { label }) : '';
  };

  const errorMessage = (): string | undefined => {
    if (props.status !== 'rejected' || !props.rejectionCode) return undefined;
    return t(`genui.error.${props.rejectionCode}`);
  };

  const hasCustomContent = (): boolean =>
    customAnswer().trim().length > 0 || customAttachments().length > 0;

  const submitDisabled = (): boolean => {
    if (isCustomActive()) {
      return !hasCustomContent();
    }
    return selected() === null;
  };

  const submitButtonLabel = (): string => {
    if (isBusy()) return t('genui.submitting');
    return props.submitLabel ?? t('genui.submit');
  };

  return (
    <EmbeddedSection
      title={props.question}
      badge={
        <Show when={props.status === 'submitted' || isDismissed()}>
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
          onSubmit={(note, noteAttachments) => {
            const custom = isCustomActive() ? customAnswer().trim() : '';
            const mergedAttachments = [
              ...(isCustomActive() ? serializeInlineAttachments(customAttachments()) : []),
              ...(noteAttachments ?? []),
            ];
            const extra = {
              ...(custom ? { customAnswer: custom } : {}),
              ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
              ...(note ? { note } : {}),
            };
            const id = selected();
            if (id !== null) {
              void props.onSubmit({
                choiceId: id,
                ...extra,
              });
            }
          }}
          onDismiss={(note, noteAttachments) => {
            void props.onSubmit({
              dismissed: true,
              ...(noteAttachments && noteAttachments.length > 0
                ? { attachments: noteAttachments }
                : {}),
              ...(note ? { note } : {}),
            });
          }}
        />
      }
    >
      <Switch>
        <Match when={props.layout === 'cards'}>
          <GenUiChoiceCards
            ariaLabel={props.question}
            value={selected()}
            disabled={isDisabled()}
            items={singleOptions()}
            onChange={(id) => {
              if (!isDisabled()) setSelected(id);
            }}
          />
        </Match>

        <Match when={true}>
          <RadioRowList
            label={props.question}
            value={selected()}
            disabled={isDisabled()}
            options={singleOptions()}
            onChange={(id) => {
              if (!isDisabled()) setSelected(id);
            }}
          />
        </Match>
      </Switch>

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
