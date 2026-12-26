/**
 * @primitive SemanticTone
 * @invariants
 * - The one tone vocabulary for primitives and feature visuals. Each component narrows it with
 *   `Extract<SemanticTone, ...>` or `Exclude<SemanticTone, ...>` instead of writing its own union, so a tone
 *   means the same colour role everywhere (`error` is never `danger`, `accent` never `brand`).
 * - `elevated` is the raised neutral used only by `<Badge />`; status visuals use {@link StatusTone}.
 * - Type-only: adds nothing at runtime.
 * @consumers `Badge`, `ProgressBar`, `UsageMeter`, `ChoiceCardGrid`, `InlineAlert`, toasts, GenUI info cards and stacks, inline markdown badges
 */
export type SemanticTone =
  | 'neutral'
  | 'accent'
  | 'info'
  | 'success'
  | 'warning'
  | 'error'
  | 'elevated';

/** Every {@link SemanticTone} but `elevated`: the tones a status bar, card or inline badge can take. */
export type StatusTone = Exclude<SemanticTone, 'elevated'>;
