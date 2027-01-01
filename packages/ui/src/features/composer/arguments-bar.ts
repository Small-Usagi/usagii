import { type Accessor, createEffect, createSignal, onCleanup, untrack } from 'solid-js';
import { type OrderedDraftState, replaceDraftText, undo } from '../../lib/ordered-draft';
import type {
  SlashCommandArgumentSpec,
  SlashCommandRegistration,
} from '../../registries/slashCommandRegistry';
import {
  applyArgumentDefaults,
  initialArgumentValues,
  missingArgumentNames,
} from './ComposerArgumentsBar';

/** Values of the declared arguments from the words typed after the command, else their defaults. */
export function positionalArgumentValues(
  specs: readonly SlashCommandArgumentSpec[],
  typed: string,
): Record<string, string> {
  const values = initialArgumentValues(specs);
  typed
    .split(/\s+/)
    .filter(Boolean)
    .forEach((value, i) => {
      const spec = specs[i];
      if (spec) values[spec.name] = value;
    });
  return values;
}

const draftText = (state: OrderedDraftState): string =>
  state.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('');

/**
 * State of the arguments bar (`<ComposerArgumentsBar />`): the command it fills in and its fields. The bar belongs
 * to the draft that opened it and closes when another draft is shown.
 */
export function createArgumentsBar(options: {
  readonly draft: Accessor<OrderedDraftState>;
  readonly draftKey: Accessor<string>;
  readonly update: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  readonly clearCommandText: () => void;
}) {
  const [command, setCommand] = createSignal<SlashCommandRegistration | null>(null);
  const [values, setValues] = createSignal<Record<string, string>>({});
  /** What opening the bar replaced, so Cancel can put it back. */
  let opened: {
    readonly key: string;
    readonly parts: OrderedDraftState['parts'];
    readonly priorText: string;
    readonly token: string;
  } | null = null;
  const close = (): void => {
    opened = null;
    setCommand(null);
    setValues({});
  };
  const show = (entry: SlashCommandRegistration, fields: Record<string, string>): void => {
    setValues(fields);
    setCommand(entry);
    // Attachments already in the draft stay; only the text becomes the command token.
    const token = `/${entry.command} `;
    const priorText = draftText(options.draft());
    options.update((prev) => replaceDraftText(prev, token));
    opened = { key: options.draftKey(), parts: options.draft().parts, priorText, token };
  };
  /** Filled-in fields of the commands that failed while another draft was open, until their own is shown again. */
  const failed = new Map<
    string,
    { entry: SlashCommandRegistration; fields: Record<string, string>; text: string }[]
  >();
  let gone = false;
  onCleanup(() => {
    gone = true;
  });
  let lastKey: string | undefined;
  createEffect(options.draftKey, (key) => {
    if (lastKey !== undefined && lastKey !== key) close();
    lastKey = key;
    const all = failed.get(key);
    failed.delete(key);
    // The text of one of them went back into the draft; anything else there was typed since and stays.
    untrack(() => {
      const text = draftText(options.draft()).trim();
      const was = all?.find((one) => one.text === text);
      if (was) show(was.entry, was.fields);
    });
  });
  return {
    command,
    values,
    setValue: (name: string, value: string): void => {
      setValues((prev) => ({ ...prev, [name]: value }));
    },
    openFor(entry: SlashCommandRegistration, typed = ''): void {
      show(entry, positionalArgumentValues(entry.argumentsSchema ?? [], typed));
    },
    /**
     * Cancel puts back the text the command token replaced, so the cancelled command is not left
     * ready to run on the next Send. Text typed since, and attachments, are kept.
     */
    cancel(): void {
      const was = opened;
      close();
      if (!was || was.key !== options.draftKey()) return;
      const now = options.draft();
      if (now.parts === was.parts) options.update((prev) => undo(prev));
      else if (draftText(now) === was.token) {
        options.update((prev) => replaceDraftText(prev, was.priorText));
      }
    },
    submit(): void {
      const entry = command();
      if (!entry) return;
      const specs = entry.argumentsSchema ?? [];
      const filled = applyArgumentDefaults(specs, values());
      if (missingArgumentNames(specs, filled).length > 0) return;
      const args = specs
        .map((spec) => filled[spec.name]?.trim() ?? '')
        .filter(Boolean)
        .join(' ');
      const text = `/${entry.command} ${args}`.trim();
      const key = options.draftKey();
      const fields = values();
      // As one line of text, `a b` in the first field would come back as two fields.
      const reopen = (): boolean => {
        if (gone) return false;
        if (options.draftKey() !== key) {
          failed.set(key, [...(failed.get(key) ?? []), { entry, fields, text }]);
          return false;
        }
        if (command() || draftText(options.draft()).trim() !== '') return false;
        show(entry, fields);
        return true;
      };
      const result = entry.run?.({ args, text, values: filled, reopen });
      close();
      if (result !== false) options.clearCommandText();
    },
  };
}
