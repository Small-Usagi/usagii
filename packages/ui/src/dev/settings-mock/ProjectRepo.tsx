/** Project mock: the repo's AGENTS.md and the project's environment variables. Both belong to one project only. */
import { createSignal, For, onSettled, Show, untrack } from 'solid-js';
import { Button, Input, Textarea } from '../../components/primitives';
import { IconButton } from '../../primitives/controls';
import { PropertyRow } from '../../primitives/form';
import { Code, FileText, Plus, X } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { rowIcon } from './row-icon';

export interface RulesFile {
  /** What the file on disk says; null when the repo has none. */
  saved: string | null;
  /** What the editor shows; null while there is no file and nobody started one. */
  draft: string | null;
}

export interface EnvVariable {
  readonly id: string;
  name: string;
  value: string;
}

/** A file in the repo is only written on Save, unlike the settings around it. */
export function RulesRows(props: {
  readonly file: RulesFile;
  readonly onDraft: (draft: string | null) => void;
  readonly onSave: () => void;
}) {
  const dirty = () => props.file.draft !== props.file.saved;
  const canSave = () => dirty() && (props.file.saved !== null || props.file.draft?.trim() !== '');
  return (
    <>
      <PropertyRow
        label="AGENTS.md"
        description={
          props.file.draft === null
            ? 'Rules agents read before they work here. This repo has none yet.'
            : 'Rules agents read before they work here. Saved in the repo, so commit it to share it.'
        }
        settingId="project.rules"
        leading={rowIcon(FileText)}
      >
        <Show when={props.file.draft === null}>
          <Button variant="secondary" onClick={() => props.onDraft('')}>
            Create
          </Button>
        </Show>
      </PropertyRow>
      <Collapse open={props.file.draft !== null} fade>
        <div class="ura-set-repo-body">
          <Textarea
            label="AGENTS.md"
            hideLabel
            mono
            spellcheck={false}
            placeholder={'# Rules\n\n- Run the tests before you finish.'}
            value={props.file.draft ?? ''}
            onInput={(draft) => props.onDraft(draft)}
            onKeyDown={(event) => {
              if (event.key !== 's' || !(event.ctrlKey || event.metaKey)) return;
              event.preventDefault();
              if (canSave()) props.onSave();
            }}
          />
          <Collapse open={dirty()} fade>
            <div class="ura-set-repo-actions">
              <span class="ura-set-section-note" role="status">
                {dirty() ? 'Not saved yet' : ''}
              </span>
              <Button variant="ghost" onClick={() => props.onDraft(props.file.saved)}>
                Discard
              </Button>
              <Button variant="primary" disabled={!canSave()} onClick={() => props.onSave()}>
                Save
              </Button>
            </div>
          </Collapse>
        </div>
      </Collapse>
    </>
  );
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Usagii strips these before it starts a harness, so a value set here would silently do nothing. */
const PROVIDER_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
];
/** These decide which profile's sign-ins a harness finds. */
const PROFILE_NAMES = [
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'GEMINI_CLI_HOME',
];

/** Windows ignores case in names, so two that differ only in case clash. */
const sameName = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();

function nameError(
  variable: EnvVariable,
  all: readonly EnvVariable[],
  check: (name: string) => string | undefined,
): string | undefined {
  const { id, name } = variable;
  if (name === '') return 'Give it a name.';
  if (all.some((other) => other.id !== id && sameName(other.name, name)))
    return 'This name is already in the list.';
  return check(name);
}

function projectNameError(name: string): string | undefined {
  if (!NAME.test(name)) return 'Use letters, numbers and underscores, not starting with a number.';
  if (PROVIDER_KEYS.some((key) => sameName(key, name)))
    return 'Add this key under Model providers instead.';
  if (PROFILE_NAMES.some((key) => sameName(key, name))) return 'Usagii sets this one per profile.';
  return undefined;
}

/** `NAME=value` lines, as in a .env file; comments and anything else are skipped. */
function parseLines(text: string): { name: string; value: string }[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) return [];
    const [, name = '', raw = ''] = match;
    return [{ name, value: raw.replace(/^(["'])(.*)\1$/, '$2') }];
  });
}

/** A project's environment variables, unless the caller names them otherwise. */
export function VariableRows(props: {
  readonly label?: string;
  readonly description?: string;
  readonly settingId?: string;
  readonly placeholder?: string;
  /** What is wrong with a name, if anything. */
  readonly check?: (name: string) => string | undefined;
  readonly variables: readonly EnvVariable[];
  readonly onChange: (next: EnvVariable[]) => void;
}) {
  const [added, setAdded] = createSignal<string>();
  const label = () => props.label ?? 'Environment variables';
  const plain = () => props.variables.map((variable) => ({ ...variable }));
  const patch = (id: string, change: Partial<Omit<EnvVariable, 'id'>>) =>
    props.onChange(plain().map((entry) => (entry.id === id ? { ...entry, ...change } : entry)));
  const remove = (id: string) => props.onChange(plain().filter((entry) => entry.id !== id));
  const add = () => {
    const id = crypto.randomUUID();
    setAdded(id);
    props.onChange([...plain(), { id, name: '', value: '' }]);
  };
  /** Pasted lines fill the row they were pasted into; a name already in the list gets the new value. */
  const paste = (id: string, lines: { name: string; value: string }[]) => {
    const next = plain();
    for (const line of lines) {
      const target =
        next.find((entry) => sameName(entry.name, line.name)) ??
        next.find((entry) => entry.id === id && entry.name === '');
      if (target) Object.assign(target, line);
      else next.push({ id: crypto.randomUUID(), ...line });
    }
    props.onChange(next.filter((entry) => entry.id !== id || entry.name !== ''));
  };
  return (
    <>
      <PropertyRow
        label={label()}
        description={
          props.description ??
          'Agents, terminals and checks here can read these. Kept on this computer, not in the repo.'
        }
        settingId={props.settingId ?? 'project.env'}
        leading={rowIcon(Code)}
      >
        <Button
          variant="secondary"
          leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
          onClick={add}
        >
          Add
        </Button>
      </PropertyRow>
      <Collapse open={props.variables.length > 0} fade>
        <ul class="ura-set-repo-body ura-set-env-list" aria-label={label()}>
          <For each={props.variables} keyed={(variable) => variable.id}>
            {(variable) => (
              <VariableRow
                variable={variable()}
                placeholder={props.placeholder}
                error={nameError(variable(), props.variables, props.check ?? projectNameError)}
                isNew={untrack(added) === untrack(() => variable().id)}
                onPatch={(change) => patch(variable().id, change)}
                onPaste={(lines) => paste(variable().id, lines)}
                onRemove={() => remove(variable().id)}
              />
            )}
          </For>
        </ul>
      </Collapse>
    </>
  );
}

function VariableRow(props: {
  readonly variable: EnvVariable;
  readonly placeholder?: string;
  readonly error: string | undefined;
  readonly isNew: boolean;
  readonly onPatch: (change: Partial<Omit<EnvVariable, 'id'>>) => void;
  readonly onPaste: (lines: { name: string; value: string }[]) => void;
  readonly onRemove: () => void;
}) {
  // A name is only judged once it has been left, not while it is being typed.
  const [left, setLeft] = createSignal(untrack(() => !props.isNew));
  const shown = () => (left() ? props.error : undefined);
  const title = () => props.variable.name || 'new variable';
  let nameField: HTMLInputElement | undefined;
  onSettled(() => {
    if (props.isNew) nameField?.focus();
  });
  return (
    <li
      class="ura-set-env-row"
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        // Switching windows also moves focus out; the row is still being filled in then.
        if (!document.hasFocus()) return;
        if (props.variable.name === '' && props.variable.value === '') props.onRemove();
        else setLeft(true);
      }}
    >
      <div
        class="ura-set-env-name"
        data-invalid={shown() ? 'true' : undefined}
        onPaste={(event) => {
          const lines = parseLines(event.clipboardData?.getData('text') ?? '');
          if (lines.length === 0) return;
          event.preventDefault();
          props.onPaste(lines);
        }}
      >
        <Input
          label="Name"
          hideLabel
          monospace
          spellcheck={false}
          autocomplete="off"
          placeholder={props.placeholder ?? 'NAME, or paste .env lines'}
          value={props.variable.name}
          inputRef={(el) => {
            nameField = el;
          }}
          onInput={(name) => props.onPatch({ name: name.trim() })}
        />
      </div>
      <Input
        label={`Value of ${title()}`}
        hideLabel
        type="password"
        revealable
        monospace
        autocomplete="off"
        placeholder="Value"
        value={props.variable.value}
        onInput={(value) => props.onPatch({ value })}
      />
      <IconButton
        ariaLabel={`Remove ${title()}`}
        dataTooltip="Remove"
        icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => props.onRemove()}
      />
      <Show when={shown()}>
        {(message) => (
          <p class="ura-set-env-error ura-set-error-text" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </li>
  );
}
