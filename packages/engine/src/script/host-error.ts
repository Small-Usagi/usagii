/** Structured error thrown by host bindings so Psychoscript scripts can catch & self-correct. */
export class ScriptHostError extends Error {
  readonly code: string;
  readonly suggestions: readonly string[];

  constructor(code: string, message: string, suggestions: readonly string[] = []) {
    super(message);
    this.name = 'ScriptHostError';
    this.code = code;
    this.suggestions = suggestions;
  }
}
