import { type JSX, Portal } from '@solidjs/web';
import type { HydratedMessagePart } from '@usagii/shared';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { ModalShell } from '../../../primitives/modal';
import { motionAnimate } from '../../../primitives/motion';

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Where the open picture rests: the image's own shape, inside the viewport. */
function zoomBox(img: HTMLImageElement | undefined): Box {
  const maxW = Math.min(720, window.innerWidth - 48);
  const maxH = Math.min(window.innerHeight * 0.72, 640);
  const ratio = img && img.naturalWidth > 0 ? img.naturalWidth / img.naturalHeight : 1;
  let width = maxW;
  let height = width / ratio;
  if (height > maxH) {
    height = maxH;
    width = height * ratio;
  }
  return {
    left: (window.innerWidth - width) / 2,
    top: (window.innerHeight - height) / 2,
    width,
    height,
  };
}

/** Transform that parks the open frame exactly on the square it came from. */
function overThumb(from: DOMRect, to: Box): string {
  const scale = from.width / to.width;
  const tx = from.left + from.width / 2 - (to.left + to.width / 2);
  const ty = from.top + from.height / 2 - (to.top + to.height / 2);
  return `translate(${tx}px, ${ty}px) scale(${scale})`;
}

/** A sent picture: a square outside the bubble. A click carries it to the middle and back. */
export function SentImage(props: {
  readonly digest: string | undefined;
  readonly label: string;
  readonly read?: (digest: string) => Promise<string | undefined>;
}): JSX.Element {
  const [src, setSrc] = createSignal<string>();
  const [open, setOpen] = createSignal(false);
  const [shown, setShown] = createSignal(false);
  const [flyer, setFlyer] = createSignal<HTMLButtonElement>();
  let thumb: HTMLButtonElement | undefined;
  let motion = 0;
  let picture: HTMLImageElement | undefined;

  createEffect(
    () => ({ digest: props.digest, read: props.read }),
    ({ digest, read }) => {
      setSrc(undefined);
      if (!digest || !read) return undefined;
      let current = true;
      void read(digest)
        .then((url) => {
          if (current) setSrc(url);
        })
        .catch(() => undefined);
      return () => {
        current = false;
      };
    },
  );
  createEffect(
    () => open(),
    (isOpen) => {
      if (isOpen) setShown(true);
    },
  );
  createEffect(
    () => ({ el: flyer(), isOpen: open(), shown: shown() }),
    ({ el, isOpen }) => {
      if (!el || !thumb) return undefined;
      const from = thumb.getBoundingClientRect();
      const to = zoomBox(picture);
      el.style.left = `${to.left}px`;
      el.style.top = `${to.top}px`;
      el.style.width = `${to.width}px`;
      el.style.height = `${to.height}px`;
      const closed = overThumb(from, to);
      const opened = 'translate(0px, 0px) scale(1)';
      // First frame has no live transform yet, so park it on the square before the spring starts.
      if (!el.dataset.placed) {
        el.style.transform = closed;
        el.dataset.placed = 'true';
      }
      if (!isOpen) el.dataset.open = 'false';
      const radius = `${12 / (from.width / to.width)}px`;
      const id = ++motion;
      const handle = motionAnimate(
        el,
        {
          transform: isOpen ? [closed, opened] : [opened, closed],
          borderRadius: isOpen ? [radius, '16px'] : ['16px', radius],
        },
        { spring: isOpen ? 'pane' : 'exit', interruptFromCurrent: true, settle: 'keep' },
      );
      void handle.finished.then(() => {
        if (id !== motion) return;
        if (isOpen) el.dataset.open = 'true';
        else setShown(false);
      });
      return undefined;
    },
  );

  return (
    <Show when={src()}>
      <button
        type="button"
        class="ura-chat-user-image"
        aria-label={props.label}
        ref={(el) => {
          thumb = el;
        }}
        onClick={() => setOpen(true)}
      >
        <img src={src()} alt="" />
      </button>
      <ModalShell
        open={open()}
        title={props.label}
        size="xl"
        layout="bare"
        origin={thumb}
        onClose={() => setOpen(false)}
      >
        <span class="ura-chat-image-zoom-slot" />
      </ModalShell>
      <Show when={shown()}>
        <Portal>
          <button
            type="button"
            class="ura-chat-image-zoom"
            aria-label={props.label}
            ref={setFlyer}
            onClick={() => setOpen(false)}
          >
            <img
              src={src()}
              alt={props.label}
              ref={(el) => {
                picture = el;
              }}
            />
          </button>
        </Portal>
      </Show>
    </Show>
  );
}

/** Squares for a sent message, aligned to the end, outside the bubble. */
export function SentPromptImages(props: {
  readonly parts: readonly HydratedMessagePart[];
  readonly readImage?: (digest: string) => Promise<string | undefined>;
}): JSX.Element {
  const images = () => props.parts.filter((part) => part.kind === 'image');
  return (
    <Show when={images().length > 0}>
      <div class="ura-chat-user-images">
        <For each={images()}>
          {(part) => (
            <SentImage digest={part.digest} label={part.label ?? 'image'} read={props.readImage} />
          )}
        </For>
      </div>
    </Show>
  );
}
