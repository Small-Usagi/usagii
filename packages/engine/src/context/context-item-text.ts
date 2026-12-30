import { CONTEXT_ITEM_PREVIEW_CHARS } from '@usagii/shared';
import type { AttachedImage } from './build-context-items';

const LABEL_CHARS = 160;
/** Turns whose pictures are asked for at once, so other database work gets its turn in between. */
const IMAGE_READS = 8;

type Payload = Readonly<Record<string, unknown>>;

export const oneLine = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > LABEL_CHARS ? `${line.slice(0, LABEL_CHARS - 1).trimEnd()}…` : line;
};

/** A picture's cost, by the usual tile rule; vendors differ, so this is an estimate too. */
export const imageTokens = (image: AttachedImage): number =>
  Math.min(1_600, Math.ceil(((image.width ?? 1_000) * (image.height ?? 1_000)) / 750));

const storedOutput = (payload: Payload) =>
  payload.outputRef as { readonly digest?: unknown; readonly byteLength?: unknown } | undefined;

export const outputTokens = (payload: Payload, count: (text: string) => number): number => {
  if (typeof payload.output === 'string') return count(payload.output);
  const size = storedOutput(payload)?.byteLength;
  return typeof size === 'number' ? Math.ceil(size / 4) : 0;
};

/** The newest value a tool call's events gave a field. */
export const toolField = (payloads: readonly Payload[], name: string): string =>
  String(payloads.findLast((p) => typeof p[name] === 'string' && p[name] !== '')?.[name] ?? '');

/** A tool call as a person reads it: the command, then what came back. A long output is only named. */
export function toolText(payloads: readonly Payload[]): { text: string; outputDigest?: string } {
  const command = toolField(payloads, 'command');
  const hasText = (p: Payload) => typeof p.output === 'string' && p.output !== '';
  // The newest event with output, whether it holds the text itself or names where it is stored.
  const last = payloads.findLast((p) => hasText(p) || typeof storedOutput(p)?.digest === 'string');
  const output = last && hasText(last) ? String(last.output) : '';
  const digest = last && storedOutput(last)?.digest;
  const text = [command, output || (digest ? '' : toolField(payloads, 'summary'))]
    .filter(Boolean)
    .join('\n\n');
  return !output && typeof digest === 'string' ? { text, outputDigest: digest } : { text };
}

/** The start of a text, never cut inside a character. */
export function previewOf(text: string): { readonly text: string; readonly length: number } {
  const whole = text.trim();
  const start = whole.slice(0, CONTEXT_ITEM_PREVIEW_CHARS).replace(/[\uD800-\uDBFF]$/, '');
  return { text: start, length: whole.length };
}

/** The pictures of every turn, a few turns at a time. */
export async function readTurnImages(
  turnIds: readonly string[],
  read: (turnId: string) => Promise<readonly AttachedImage[]>,
): Promise<ReadonlyMap<string, readonly AttachedImage[]>> {
  const images = new Map<string, readonly AttachedImage[]>();
  for (let at = 0; at < turnIds.length; at += IMAGE_READS) {
    const batch = turnIds.slice(at, at + IMAGE_READS);
    const found = await Promise.all(batch.map(read));
    for (const [index, turnId] of batch.entries()) images.set(turnId, found[index] ?? []);
  }
  return images;
}
