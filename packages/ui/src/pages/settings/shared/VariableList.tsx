/** A list of names with secret values, for environment variables and headers. */
import type { JSX } from '@solidjs/web';
import { createSignal, For, onSettled, Show, untrack } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { IconButton } from '../../../primitives/controls';
import { Button } from '../../../primitives/controls/Button';
import { Input } from '../../../primitives/controls/Input';
import { PropertyRow } from '../../../primitives/form';
import { Code, Plus, X } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { rowIcon } from './SettingsRows';

const ENV_ERRORS: Readonly<Record<string, CatalogKey>> = {
  name: 'projectPage.env.error.name',
  provider: 'projectPage.env.error.provider',
  reserved: 'projectPage.env.error.reserved',
  name_taken: 'projectPage.env.error.taken',
  missing_value: 'projectPage.env.error.value',
  secret_store_unavailable: 'projectPage.env.error.secret_store_unavailable',
  too_many: 'projectPage.env.error.too_many',
  header: 'mcp.variables.error.header',
};

/** Windows ignores case in names, so two that differ only in case clash. */
const sameName = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

/** `NAME=value` lines, as in a .env file; comments and anything else are skipped. */
export function parseEnvLines(text: string): { name: string; value: string }[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) return [];
    const [, name = '', raw = ''] = match;
    return [{ name, value: raw.replace(/^(["'])(.*)\1$/, '$2') }];
  });
}

export interface VariableChange {
  /** Its name until now, when it is renamed. */
  readonly from?: string;
  readonly name: string;
  /** Left out: the saved value stays. */
  readonly value?: string;
}

/**
 * Names with a hidden value each. Saved values never come back from the engine, so a saved one shows only that it is
 * there and typing replaces it. A row is saved when it is left.
 */
export function VariableList(props: {
  readonly label: string;
  readonly description: string;
  readonly settingId: string;
  readonly names: readonly string[];
  /** Names set in another profile and not here: each shows a row that asks for its value. */
  readonly missing?: readonly string[];
  readonly namePlaceholder?: string;
  /** What is wrong with a name: a key of `ENV_ERRORS`. */
  readonly check: (name: string) => string | null;
  /** Answers with a refusal code, or `null` when it is saved. */
  readonly onSave: (change: VariableChange) => Promise<string | null>;
  readonly onRemove: (name: string) => void;
  readonly failed?: boolean;
  readonly onRetry?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [fresh, setFresh] = createSignal<readonly string[]>([]);
  const drop = (id: string): void => {
    setFresh((rows) => rows.filter((row) => row !== id));
  };
  /** Pasted lines are saved one after another; the first one that can't be stops and says why. */
  const paste = async (lines: readonly { name: string; value: string }[]) => {
    for (const line of lines) {
      const problem = props.check(line.name) ?? (await props.onSave(line));
      if (problem) return problem;
    }
    return null;
  };
  return (
    <>
      <PropertyRow
        label={props.label}
        description={
          <span role="status">
            <Show when={props.failed} fallback={props.description}>
              <span class="ura-set-error-text">{t('settingsShared.loadFailed')}</span>
            </Show>
          </span>
        }
        settingId={props.settingId}
        leading={rowIcon(Code)}
      >
        <Show when={props.failed}>
          <Button variant="ghost" onClick={() => props.onRetry?.()}>
            {t('settingsShared.retry')}
          </Button>
        </Show>
        <Button
          variant="secondary"
          leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
          disabled={props.failed}
          onClick={() => setFresh((rows) => [...rows, crypto.randomUUID()])}
        >
          {t('projectPage.env.add')}
        </Button>
      </PropertyRow>
      <Collapse open={props.names.length + (props.missing?.length ?? 0) + fresh().length > 0} fade>
        <ul class="ura-set-repo-body ura-set-env-list" aria-label={props.label}>
          <For each={props.names}>
            {(name) => (
              <VariableRow
                saved={name}
                taken={props.names}
                namePlaceholder={props.namePlaceholder}
                check={props.check}
                onSave={props.onSave}
                onPaste={paste}
                onRemove={() => props.onRemove(name)}
              />
            )}
          </For>
          <For each={props.missing ?? []}>
            {(name) => (
              <VariableRow
                missing={name}
                taken={props.names}
                check={props.check}
                onSave={props.onSave}
                onPaste={paste}
                onRemove={() => props.onRemove(name)}
              />
            )}
          </For>
          <For each={fresh()}>
            {(id) => (
              <VariableRow
                taken={props.names}
                namePlaceholder={props.namePlaceholder}
                check={props.check}
                onSave={props.onSave}
                onPaste={paste}
                onRemove={() => drop(id)}
                onDone={() => drop(id)}
              />
            )}
          </For>
        </ul>
      </Collapse>
    </>
  );
}

function VariableRow(props: {
  /** Its saved name; left out for a new row. */
  readonly saved?: string;
  /** Its name when only another profile has a value for it. */
  readonly missing?: string;
  readonly taken: readonly string[];
  readonly namePlaceholder?: string;
  readonly check: (name: string) => string | null;
  readonly onSave: (change: VariableChange) => Promise<string | null>;
  readonly onPaste: (lines: readonly { name: string; value: string }[]) => Promise<string | null>;
  readonly onRemove: () => void;
  /** A new row that was saved: the list shows it from now on. */
  readonly onDone?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const saved = untrack(() => props.saved);
  const missing = untrack(() => props.missing);
  const [name, setName] = createSignal(saved ?? missing ?? '');
  const [value, setValue] = createSignal('');
  const [error, setError] = createSignal<CatalogKey>();
  const title = () => name() || t('projectPage.env.new');
  const fail = (code: string | null): void => {
    setError(code ? (ENV_ERRORS[code] ?? 'settingsShared.saveFailed') : undefined);
  };
  let nameField: HTMLInputElement | undefined;
  let busy = false;
  onSettled(() => {
    if (saved === undefined && missing === undefined) nameField?.focus();
  });

  const leave = async (): Promise<void> => {
    if (busy) return;
    const typedName = name();
    const typedValue = value();
    if (saved === undefined && typedName === '' && typedValue === '') {
      props.onRemove();
      return;
    }
    if ((saved ?? missing) === typedName && typedValue === '') {
      setError(undefined);
      return;
    }
    if (typedName === '') {
      setError('projectPage.env.error.empty');
      return;
    }
    const problem = props.check(typedName);
    if (problem) return fail(problem);
    const taken = props.taken.some((other) => other !== saved && sameName(other, typedName));
    if (taken) return fail('name_taken');
    if (saved === undefined && typedValue === '') return fail('missing_value');
    busy = true;
    try {
      const code = await props.onSave({
        ...(saved === undefined ? {} : { from: saved }),
        name: typedName,
        ...(typedValue === '' ? {} : { value: typedValue }),
      });
      fail(code);
      if (code) return;
      setValue('');
      props.onDone?.();
    } finally {
      busy = false;
    }
  };

  return (
    <li
      class="ura-set-env-row"
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        // Switching windows also moves focus out; the row is still being filled in then.
        if (document.hasFocus()) void leave();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.target as Element).tagName === 'INPUT') void leave();
      }}
    >
      <div
        class="ura-set-env-name"
        data-invalid={error() ? 'true' : undefined}
        onPaste={(event) => {
          const lines = parseEnvLines(event.clipboardData?.getData('text') ?? '');
          if (lines.length === 0) return;
          event.preventDefault();
          busy = true;
          void props
            .onPaste(lines)
            .then((code) => {
              fail(code);
              if (!code) props.onDone?.();
            })
            .finally(() => {
              busy = false;
            });
        }}
      >
        <Input
          label={t('projectPage.env.name')}
          hideLabel
          monospace
          spellcheck={false}
          readOnly={missing !== undefined}
          autocomplete="off"
          placeholder={props.namePlaceholder ?? t('projectPage.env.namePlaceholder')}
          value={name()}
          inputRef={(el) => {
            nameField = el;
          }}
          onInput={(next) => {
            setError(undefined);
            setName(next.trim());
          }}
        />
      </div>
      <Input
        label={t('projectPage.env.value', { name: title() })}
        hideLabel
        type="password"
        revealable={value() !== ''}
        monospace
        autocomplete="off"
        placeholder={t(
          missing !== undefined
            ? 'projectPage.env.missing'
            : saved === undefined
              ? 'projectPage.env.valuePlaceholder'
              : 'projectPage.env.saved',
        )}
        value={value()}
        onInput={(next) => {
          setError(undefined);
          setValue(next);
        }}
      />
      <IconButton
        ariaLabel={t('projectPage.env.remove', { name: title() })}
        dataTooltip={t('settingsShared.remove.title')}
        icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => props.onRemove()}
      />
      <Show when={error()}>
        {(key) => (
          <p class="ura-set-env-error ura-set-error-text" role="alert">
            {t(key())}
          </p>
        )}
      </Show>
    </li>
  );
}
