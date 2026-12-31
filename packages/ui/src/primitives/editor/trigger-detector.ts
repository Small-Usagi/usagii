/** A trigger being typed, with the caret as its end. */
export interface EditorTriggerMatch {
  readonly prefix: EditorTriggerPrefix;
  /** Where the trigger character stands in the text. */
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export type EditorTriggerPrefix = '@' | '/' | '$' | '#' | '!';

/**
 * Finds the trigger at the caret. The grammar is the app's (`findActiveTrigger` in
 * `@usagii/shared`), so the editor is given one and keeps no copy.
 */
export type DetectEditorTrigger = (
  text: string,
  caret: number,
) => Omit<EditorTriggerMatch, 'end'> | null;

/** The trigger `detect` finds at the caret, with the caret as its end. */
export function triggerAt(
  detect: DetectEditorTrigger | undefined,
  text: string,
  caret: number | null,
): EditorTriggerMatch | null {
  const trigger = caret === null ? null : detect?.(text, caret);
  return trigger && caret !== null ? { ...trigger, end: caret } : null;
}
