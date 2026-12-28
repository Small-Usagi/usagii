import { BrowserControlError } from './control-lease';

const MAX_INPUT_CHARS = 16_384;

function invalid(message: string): BrowserControlError {
  return new BrowserControlError('INVALID_ARGUMENTS', message);
}

/** Bounded single-line text that is safe to show in a native prompt. */
export function promptText(value: string, max: number): string {
  return (
    value
      // Bidi and control characters could make the prompt read differently from what it says.
      .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
  );
}

export function stringArg(
  args: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > MAX_INPUT_CHARS) {
    throw invalid(`${name} must be a string.`);
  }
  return value;
}

export function flagArg(args: Readonly<Record<string, unknown>>, name: string): boolean {
  const value = args[name];
  if (value !== undefined && typeof value !== 'boolean') {
    throw invalid(`${name} must be a boolean.`);
  }
  return value === true;
}

export function requiredArg(args: Readonly<Record<string, unknown>>, name: string): string {
  const value = stringArg(args, name);
  if (!value) throw invalid(`${name} is required.`);
  return value;
}

/** A tab's pipe name is `<shell process prefix>-<tabId>`. */
export function shellOf({ pipeName, tabId }: { pipeName: string; tabId: string }): string {
  return pipeName.endsWith(tabId) ? pipeName.slice(0, -tabId.length) : pipeName;
}
