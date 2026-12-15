import type { JSX } from '@solidjs/web';
import { MarkdownStream } from '../../../primitives/markdown';

export interface MarkdownReplyBodyProps {
  readonly turnId: string;
  readonly text: string;
  readonly isStreaming?: boolean;
  readonly ref?: (el: HTMLDivElement) => void;
}

/** Assistant markdown reply container backed by the streaming-safe `<MarkdownStream />` primitive. */
export function MarkdownReplyBody(props: MarkdownReplyBodyProps): JSX.Element {
  return (
    <MarkdownStream
      ref={props.ref}
      turnId={props.turnId}
      content={props.text}
      isStreaming={props.isStreaming}
      class="ura-chat-markdown"
    />
  );
}
