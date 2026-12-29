/** What Aider prints before and after its answer (0.86). */
const NOT_THE_ANSWER = [
  'Aider v',
  'Model:',
  'Main model:',
  'Weak model:',
  'Editor model:',
  'Git repo:',
  'Repo-map:',
  'Restored previous conversation history.',
  'Tokens:',
  'Cost:',
  'Update git name with:',
  'Update git email with:',
];
/** It could not refresh its list of model prices. Its history does not mention this one. */
const NO_PRICES = "HTTPSConnectionPool(host='raw.githubusercontent.com'";
const ADDED_FILE = /^(?:Added .+ to the chat\.?|.+: file (?:is )?already in the chat.*)$/;
const EDITED = /^Applied edit to (.+)$/;
/** It names a file on a line of its own when it takes the file into the chat. */
const ONE_WORD = /^\S+$/;
/** Only a line that may still turn into one of the lines above waits for its end. */
const mayBeSpecial = (start: string): boolean =>
  ONE_WORD.test(start) ||
  [...NOT_THE_ANSWER, NO_PRICES, 'Added ', 'Applied edit to ', 'litellm.'].some(
    (text) => text.startsWith(start) || start.startsWith(text),
  );

export interface AiderOutputHandlers {
  readonly onText: (text: string) => void;
  readonly onEdit: (path: string) => void;
  /** Whether Aider wrote this line itself, not the model. */
  readonly isOwnNote: (line: string) => boolean;
}

/**
 * @primitive AiderOutput
 * @invariants
 * - Turns what `aider --no-pretty` prints into the answer's text and the files it changed. Its banner, model names and
 *   token counts are left out, but only when `isOwnNote` confirms that Aider wrote the line: an answer may hold the same.
 * - Text passes on as it arrives, except a line that starts like one Aider writes itself: that one waits for its end.
 * - `error` holds the last line in which its model library reported a failure. Aider still exits with 0 then.
 * @consumers `runAiderBridge`
 */
export class AiderOutput {
  error: string | null = null;
  private line = '';
  /** Part of `line` is out already, so the rest follows as it is. */
  private streaming = false;
  private started = false;
  private blank = '';

  constructor(private readonly handlers: AiderOutputHandlers) {}

  write(chunk: string): void {
    for (const part of chunk.replaceAll('\r', '').split(/(?<=\n)/)) {
      this.line += part;
      if (this.line.endsWith('\n')) this.endLine();
      // Spaces alone wait: they may be the indentation of the first line.
      else if (this.streaming || (this.line.trim() && !mayBeSpecial(this.line))) {
        this.text(this.line);
        this.line = '';
        this.streaming = true;
      }
    }
  }

  end(): void {
    if (this.line) this.endLine();
  }

  private endLine(): void {
    const line = this.line;
    const text = line.trimEnd();
    const whole = !this.streaming;
    this.line = '';
    this.streaming = false;
    if (whole) {
      if (text.startsWith(NO_PRICES)) return;
      const edited = EDITED.exec(text)?.[1];
      const special =
        edited !== undefined ||
        ONE_WORD.test(text) ||
        ADDED_FILE.test(text) ||
        NOT_THE_ANSWER.some((start) => text.startsWith(start));
      if (special && this.handlers.isOwnNote(text)) {
        if (edited) this.handlers.onEdit(edited);
        return;
      }
      if (text.startsWith('litellm.')) this.error = text;
    }
    this.text(line);
  }

  /** Empty lines around the answer stay out of it. */
  private text(text: string): void {
    if (!text.trim()) {
      if (this.started) this.blank += text;
      return;
    }
    this.handlers.onText(this.blank + text);
    this.started = true;
    this.blank = '';
  }
}
