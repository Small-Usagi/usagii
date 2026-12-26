import type { JSX } from '@solidjs/web';
import {
  ANNOTATION_COMMENT_MAX_CHARS,
  annotationLabel,
  type BrowserAnnotationAttachment,
} from '@usagii/shared';
import { createEffect, createSignal, Show, untrack } from 'solid-js';
import { annotationCloseUp } from '../../../lib/annotation-close-up';
import { Button } from '../../../primitives/controls/Button';
import { Textarea } from '../../../primitives/controls/Textarea';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';

/** Frame of the close-up, as in `.ura-annotation-popover-shot`. */
const CLOSE_UP_ASPECT = 320 / 168;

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
 * - Shows a close-up of the mark (a click shows the whole page), what it points at, and the comment.
 * - Save appears once the comment differs.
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
  const [wholePage, setWholePage] = createSignal(false);
  let dropEdit = false;

  createEffect(
    () => props.annotation,
    (annotation) => {
      if (!annotation) return undefined;
      dropEdit = false;
      setShown(annotation);
      setComment(annotation.comment);
      setWholePage(false);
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

  createEffect(
    () => Boolean(props.annotation),
    (open) => {
      if (!open) return undefined;
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') dropEdit = true;
      };
      document.addEventListener('keydown', onKeyDown, true);
      return () => document.removeEventListener('keydown', onKeyDown, true);
    },
  );

  const close = (): void => {
    const annotation = props.annotation;
    if (annotation && !dropEdit && comment().trim() !== annotation.comment) {
      props.onSave(annotation.id, comment().trim());
    }
    props.onClose();
  };
  const subject = (annotation: BrowserAnnotationAttachment): string =>
    annotationLabel(
      { ...annotation, comment: '' },
      {
        element: t('chat.composer.annotation.element'),
        area: t('chat.composer.annotation.area'),
        draw: t('chat.composer.annotation.draw'),
      },
    );
  /** The source file when it is known, else the site; `full` is the whole path or address. */
  const place = ({
    targets: [target],
    url,
  }: BrowserAnnotationAttachment): { readonly short: string; readonly full: string } => {
    if (!target?.sourceFile) {
      let host = url;
      try {
        host = new URL(url).host;
      } catch {
        // Keep raw string if not a valid URL.
      }
      return { short: host, full: url };
    }
    const full = target.line ? `${target.sourceFile}:${target.line}` : target.sourceFile;
    return { short: full.split(/[\\/]/).at(-1) ?? full, full };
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
            <Show
              when={image()?.id !== annotation.id || image()?.url}
              fallback={
                <p class="ura-annotation-popover-missing">
                  {t('chat.composer.annotation.imageMissing')}
                </p>
              }
            >
              <button
                type="button"
                class="ura-annotation-popover-shot"
                aria-pressed={wholePage() ? 'true' : 'false'}
                aria-label={t('chat.composer.annotation.wholePage')}
                style={{
                  '--ura-annotation-aspect': `${annotation.viewport.width / annotation.viewport.height}`,
                }}
                onClick={() => setWholePage((whole) => !whole)}
              >
                <Show when={image()?.id === annotation.id && image()?.url}>
                  {(url) => (
                    <img
                      src={url()}
                      alt={t('chat.composer.annotation.imageAlt')}
                      style={{
                        'object-view-box': wholePage()
                          ? 'inset(0%)'
                          : annotationCloseUp(annotation, CLOSE_UP_ASPECT),
                      }}
                    />
                  )}
                </Show>
                <span class="ura-annotation-popover-hint" aria-hidden="true">
                  {wholePage()
                    ? t('chat.composer.annotation.closeUp')
                    : t('chat.composer.annotation.wholePage')}
                </span>
              </button>
            </Show>
            <p class="ura-annotation-popover-place" title={annotation.targets[0]?.selector}>
              <strong>{subject(annotation)}</strong>
              <span title={place(annotation).full}>{place(annotation).short}</span>
            </p>
            <div class="ura-annotation-popover-edit">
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
              <Show when={comment().trim() !== annotation.comment}>
                <Button variant="primary" size="sm" onClick={close}>
                  {t('chat.composer.annotation.save')}
                </Button>
              </Show>
            </div>
          </>
        )}
      </Show>
    </ComposerPopover>
  );
}
