import type { JSX } from '@solidjs/web';
import { createMemo } from 'solid-js';
import { MarkdownStream, type MarkdownStreamProps } from '../../../primitives/markdown';
import { createPacedText } from '../../../primitives/motion';

export interface MarkdownReplyBodyProps {
  readonly turnId: string;
  readonly text: string;
  readonly isStreaming?: boolean;
  /** The text already grows at a steady speed, so it is shown as it comes. */
  readonly paced?: boolean;
  readonly ref?: (el: HTMLDivElement) => void;
  /** Header actions / footer for top-level code fences (e.g. Run on shell blocks). */
  readonly codeBlockAddon?: MarkdownStreamProps['codeBlockAddon'];
}

/** Assistant markdown reply container backed by the streaming-safe `<MarkdownStream />` primitive. */
export function MarkdownReplyBody(props: MarkdownReplyBodyProps): JSX.Element {
  const text = createMemo(() => props.text);
  const live = createMemo(() => props.isStreaming === true);
  const shown = createPacedText(text, live, { instant: () => props.paced === true });
  const content = () => (props.paced ? text() : shown());
  return (
    <MarkdownStream
      ref={props.ref}
      turnId={props.turnId}
      content={content()}
      isStreaming={live() || content() !== text()}
      class="ura-chat-markdown"
      codeBlockAddon={props.codeBlockAddon}
    />
  );
}
