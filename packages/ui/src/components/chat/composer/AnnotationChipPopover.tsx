import type { JSX } from '@solidjs/web';
import { ANNOTATION_COMMENT_MAX_CHARS, type BrowserAnnotationAttachment } from '@usagii/shared';
import { createEffect, createSignal, Show, untrack } from 'solid-js';
import { Button, Textarea } from '../../primitives';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';

/** Props for {@link AnnotationChipPopover}. */
export interface AnnotationChipPopoverProps {
  /** The annotation being shown; `undefined` closes the popover. */
  readonly annotation: BrowserAnnotationAttachment | undefined;
  readonly anchor: () => HTMLElement | undefined;
  readonly readImage?: (digest: string) => Promise<string | undefined>;
  readonly onSave: (id: string, comment: string) => void;
  readonly onClose: () => void;
}

/**
 * @feature AnnotationChipPopover
 * @invariants
 * - Shows the marked screenshot, what it points at, and the comment, which can be changed.
 * - Save, Enter and a click outside keep the edited comment; Escape drops the edit. Shift+Enter is
 *   a line break, and Enter that ends an IME composition is not a save.
 * @consumers `<Composer />`
 */
export function AnnotationChipPopover(props: AnnotationChipPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  // Kept while the popover animates out.
  const [shown, setShown] = createSignal<BrowserAnnotationAttachment>();
  const [comment, setComment] = createSignal('');
  const [image, setImage] = createSignal<{ id: string; url: string | undefined }>();
  let dropEdit = false;

  createEffect(
    () => props.annotation,
    (annotation) => {
      if (!annotation) return undefined;
      dropEdit = false;
      setShown(annotation);
      setComment(annotation.comment);
      let current = true;
      const settle = (url?: string): void => {
        if (current) setImage({ id: annotation.id, url });
      };
      const reading = untrack(() => props.readImage)?.(annotation.screenshot.digest);
      if (reading) reading.then(settle, () => settle());
      else settle();
      return () => {
        current = false;
      };
    },
  );

  const close = (): void => {
    const annotation = props.annotation;
    if (annotation && !dropEdit && comment().trim() !== annotation.comment) {
      props.onSave(annotation.id, comment().trim());
    }
    props.onClose();
  };
  const place = (annotation: BrowserAnnotationAttachment): string => {
    const [target] = annotation.targets;
    if (!target) return annotation.url;
    if (!target.sourceFile) return target.selector;
    return target.line ? `${target.sourceFile}:${target.line}` : target.sourceFile;
  };

  return (
    <ComposerPopover
      role="dialog"
      label={t('chat.composer.annotation.preview')}
      class="ura-annotation-popover"
      align="start"
      open={Boolean(props.annotation)}
      onClose={close}
      anchor={props.anchor}
      focusFirst={(surface) => surface.querySelector('textarea')?.focus({ preventScroll: true })}
    >
      <Show when={shown()} keyed>
        {(annotation) => (
          <>
            <div
              class="ura-annotation-popover-shot"
              style={{
                'aspect-ratio': `${annotation.screenshot.width} / ${annotation.screenshot.height}`,
              }}
            >
              <Show when={image()?.id === annotation.id}>
                <Show
                  when={image()?.url}
                  fallback={
                    <p class="m-0 text-caption text-fg-muted">
                      {t('chat.composer.annotation.imageMissing')}
                    </p>
                  }
                >
                  {(url) => <img src={url()} alt={t('chat.composer.annotation.imageAlt')} />}
                </Show>
              </Show>
            </div>
            <p class="ura-annotation-popover-place" title={annotation.url}>
              {place(annotation)}
            </p>
            <Textarea
              label={t('chat.composer.annotation.comment')}
              hideLabel
              value={comment()}
              maxLength={ANNOTATION_COMMENT_MAX_CHARS}
              showCountFrom={ANNOTATION_COMMENT_MAX_CHARS - 200}
              placeholder={t('preview.annotate.placeholder')}
              onInput={setComment}
              onKeyDown={(event) => {
                if (event.key === 'Escape') dropEdit = true;
                if (
                  event.key !== 'Enter' ||
                  event.shiftKey ||
                  event.isComposing ||
                  event.keyCode === 229
                ) {
                  return;
                }
                event.preventDefault();
                close();
              }}
            />
            <div class="flex justify-end">
              <Button variant="primary" size="sm" onClick={close}>
                {t('chat.composer.annotation.save')}
              </Button>
            </div>
          </>
        )}
      </Show>
    </ComposerPopover>
  );
}
