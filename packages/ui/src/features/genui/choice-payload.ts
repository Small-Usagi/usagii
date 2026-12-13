/** Readers for the payloads `Choice` and `MultiChoice` blocks submit and settle with. */

export function extractSubmittedChoiceId(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    const candidate = rec.choiceId ?? rec.id ?? rec.selected;
    if (typeof candidate === 'string') return candidate;
  }
  return null;
}

export function extractSubmittedChoiceIds(value: unknown): string[] | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    if (Array.isArray(rec.choiceIds)) {
      return rec.choiceIds.filter((item): item is string => typeof item === 'string');
    }
  }
  return null;
}

export function isDismissedPayload(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (value as Record<string, unknown>).dismissed === true
  );
}

export function extractNotePayload(value: unknown): string | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const note = (value as Record<string, unknown>).note;
    if (typeof note === 'string' && note.trim().length > 0) return note.trim();
  }
  return undefined;
}

export function extractCustomAnswerPayload(value: unknown): string | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const custom = (value as Record<string, unknown>).customAnswer;
    if (typeof custom === 'string' && custom.trim().length > 0) return custom.trim();
  }
  return undefined;
}
