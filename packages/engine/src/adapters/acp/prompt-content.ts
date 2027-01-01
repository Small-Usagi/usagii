import type { TurnImage } from '../contract';

/** One ACP `session/prompt` content block. */
export type PromptContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mimeType: string; readonly data: string };

const IMAGE_MARKER = /\[image: ([^\]]+)\]/g;
const IMAGE_UNSUPPORTED_NOTE =
  '(The attached images could not be delivered: this agent does not accept images. Tell the user.)';

/**
 * @primitive buildPromptContent
 * @invariants
 * - Every picture is delivered at its `[image: <label>]` marker: the marker stays in the text block right before
 *   the picture's own image block, so the model can tell which picture sits where in the prompt.
 * - Markers are matched to pictures in order by label; a marker with no matching picture stays plain text, and a
 *   picture with no marker follows the prompt text so it is never dropped.
 * - Context parts (instructions, replay, prior conversation, UI answers) are joined ahead of the prompt as one
 *   text block and never bind pictures.
 * - Without image support, the whole prompt stays one text block with the delivery note after it.
 * @consumers `AcpAdapter`
 */
export function buildPromptContent(input: {
  readonly prefix: readonly string[];
  readonly prompt: string;
  readonly images: readonly TurnImage[];
  readonly imagesSupported: boolean;
}): PromptContentBlock[] {
  const prefix = input.prefix.join('\n\n');
  const withPrefix = (text: string): string => (prefix.length > 0 ? `${prefix}\n\n${text}` : text);
  if (input.images.length === 0) {
    return [{ type: 'text', text: withPrefix(input.prompt) }];
  }
  if (!input.imagesSupported) {
    return [
      { type: 'text', text: [withPrefix(input.prompt), IMAGE_UNSUPPORTED_NOTE].join('\n\n') },
    ];
  }

  const remaining = [...input.images];
  const blocks: PromptContentBlock[] = [];
  let text = prefix.length > 0 ? `${prefix}\n\n` : '';
  let cursor = 0;
  for (const match of input.prompt.matchAll(IMAGE_MARKER)) {
    const label = match[1] ?? '';
    const index = remaining.findIndex((image) => image.label === label);
    if (index === -1) continue;
    const end = match.index + match[0].length;
    text += input.prompt.slice(cursor, end);
    if (text.length > 0) {
      blocks.push({ type: 'text', text });
      text = '';
    }
    const image = remaining.splice(index, 1)[0];
    if (image) blocks.push({ type: 'image', mimeType: image.mediaType, data: image.dataBase64 });
    cursor = end;
  }
  text += input.prompt.slice(cursor);
  if (text.length > 0) blocks.push({ type: 'text', text });
  for (const image of remaining) {
    blocks.push({ type: 'image', mimeType: image.mediaType, data: image.dataBase64 });
  }
  return blocks;
}
