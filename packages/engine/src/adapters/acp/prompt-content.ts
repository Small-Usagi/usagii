import type { TurnImage } from '../contract';

/** One ACP `session/prompt` content block. */
export type PromptContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mimeType: string; readonly data: string };

const IMAGE_OPEN = '[image: ';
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
  const labels = [...new Set(remaining.map((image) => image.label))].sort(
    (a, b) => b.length - a.length,
  );
  const hits: { index: number; length: number; label: string }[] = [];
  let from = 0;
  while (from < input.prompt.length) {
    const index = input.prompt.indexOf(IMAGE_OPEN, from);
    if (index < 0) break;
    const body = index + IMAGE_OPEN.length;
    const label = labels.find((candidate) => input.prompt.startsWith(`${candidate}]`, body));
    if (!label) {
      from = index + 1;
      continue;
    }
    hits.push({ index, length: IMAGE_OPEN.length + label.length + 1, label });
    from = index + IMAGE_OPEN.length + label.length + 1;
  }
  // A typed mention of the same name comes first; the marker this app appends is the last one.
  const placed = new Map<number, (typeof remaining)[number]>();
  for (const image of [...remaining]) {
    let chosen = -1;
    for (let hit = hits.length - 1; hit >= 0; hit -= 1) {
      if (placed.has(hit) || hits[hit]?.label !== image.label) continue;
      chosen = hit;
      break;
    }
    if (chosen < 0) continue;
    placed.set(chosen, image);
    const at = remaining.indexOf(image);
    if (at >= 0) remaining.splice(at, 1);
  }
  const blocks: PromptContentBlock[] = [];
  let text = prefix.length > 0 ? `${prefix}\n\n` : '';
  let cursor = 0;
  for (const [at, hit] of hits.entries()) {
    const picture = placed.get(at);
    if (!picture) continue;
    const end = hit.index + hit.length;
    text += input.prompt.slice(cursor, end);
    if (text.length > 0) {
      blocks.push({ type: 'text', text });
      text = '';
    }
    blocks.push({ type: 'image', mimeType: picture.mediaType, data: picture.dataBase64 });
    cursor = end;
  }
  text += input.prompt.slice(cursor);
  if (text.length > 0) blocks.push({ type: 'text', text });
  for (const image of remaining) {
    blocks.push({ type: 'image', mimeType: image.mediaType, data: image.dataBase64 });
  }
  return blocks;
}
