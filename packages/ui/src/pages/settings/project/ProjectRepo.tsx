/** One project's AGENTS.md and environment variables. Both belong to the project alone, the app has no value for them. */
import type { JSX } from '@solidjs/web';
import { projectEnvNameProblem } from '@usagii/shared';
import { createSignal, For, onCleanup, onSettled, Show, untrack } from 'solid-js';
import { Button, Input, Textarea, usePrimitiveTranslate } from '../../../components/primitives';
import type { CatalogKey } from '../../../i18n/types';
import { AppCallError, useAppRpc } from '../../../lib/app-rpc';
import { IconButton } from '../../../primitives/controls';
import { PropertyRow } from '../../../primitives/form';
import { Code, FileText, Plus, X } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { useLeaveGuard } from '../../../primitives/tabs';
import { rowIcon } from '../shared/SettingsRows';

const codeOf = (error: unknown): string => (error instanceof AppCallError ? error.code : 'failed');

const RULES_ERRORS: Readonly<Record<string, CatalogKey>> = {
  changed_on_disk: 'projectPage.rules.error.changed_on_disk',
  rules_too_long: 'projectPage.rules.error.rules_too_long',
  folder_missing: 'projectPage.rules.error.folder_missing',
  outside_project: 'projectPage.rules.error.outside_project',
};

/** The repo's rules file. It is only written on Save, unlike the settings around it. */
export function RulesRows(props: { readonly project: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const project = untrack(() => props.project);
  const [saved, setSaved] = createSignal<{ text: string | null; revision: string } | null>(null);
  /** What the editor shows; `null` while there is no file and nobody started one. */
  const [draft, setDraft] = createSignal<string | null>(null);
  const [error, setError] = createSignal<{ readonly on: 'load' | 'save'; readonly code: string }>();
  const [saving, setSaving] = createSignal(false);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const load = (): void => {
    void rpc.call('project.rules', { project }).then(
      (file) => {
        if (!alive) return;
        setSaved(file);
        setDraft(file.text);
        setError(undefined);
      },
      (cause: unknown) => {
        if (alive) setError({ on: 'load', code: codeOf(cause) });
      },
    );
  };
  load();

  const dirty = (): boolean => saved() !== null && draft() !== saved()?.text;
  const canSave = (): boolean =>
    dirty() && !saving() && (saved()?.text !== null || draft()?.trim() !== '');
  useLeaveGuard(dirty);

  const save = async (): Promise<void> => {
    const before = saved();
    const text = draft();
    if (!before || text === null || !canSave()) return;
    setSaving(true);
    try {
      const file = await rpc.call('project.saveRules', {
        project,
        text,
        revision: before.revision,
      });
      if (!alive) return;
      setSaved(file);
      setError(undefined);
    } catch (cause) {
      if (alive) setError({ on: 'save', code: codeOf(cause) });
    } finally {
      if (alive) setSaving(false);
    }
  };
  const errorText = () => {
    const failed = error();
    if (!failed) return undefined;
    return t(
      RULES_ERRORS[failed.code] ??
        (failed.on === 'load' ? 'settingsShared.loadFailed' : 'settingsShared.saveFailed'),
    );
  };

  return (
    <>
      <PropertyRow
        label={t('projectPage.rules.label')}
        description={
          <span role="status">
            <Show
              when={errorText()}
              fallback={t(draft() === null ? 'projectPage.rules.none' : 'projectPage.rules.info')}
            >
              {(message) => <span class="ura-set-error-text">{message()}</span>}
            </Show>
          </span>
        }
        settingId="project.rules"
        leading={rowIcon(FileText)}
      >
        <Show when={error()?.on === 'load' || error()?.code === 'changed_on_disk'}>
          <Button variant="secondary" onClick={load}>
            {t('projectPage.rules.reload')}
          </Button>
        </Show>
        <Show when={saved() !== null && draft() === null}>
          <Button variant="secondary" onClick={() => setDraft('')}>
            {t('projectPage.rules.create')}
          </Button>
        </Show>
      </PropertyRow>
      <Collapse open={draft() !== null} fade>
        <div class="ura-set-repo-body">
          <Textarea
            label={t('projectPage.rules.label')}
            hideLabel
            mono
            spellcheck={false}
            placeholder={t('projectPage.rules.placeholder')}
            value={draft() ?? ''}
            onInput={(text) => setDraft(text)}
            onKeyDown={(event) => {
              if (event.key !== 's' || !(event.ctrlKey || event.metaKey)) return;
              event.preventDefault();
              void save();
            }}
          />
          <Collapse open={dirty()} fade>
            <div class="ura-set-repo-actions">
              <span class="ura-set-section-note" role="status">
                {dirty() ? t('projectPage.rules.unsaved') : ''}
              </span>
              <Button variant="ghost" onClick={() => setDraft(saved()?.text ?? null)}>
                {t('projectPage.rules.discard')}
              </Button>
              <Button
                variant="primary"
                disabled={!canSave()}
                loading={saving()}
                onClick={() => void save()}
              >
                {t('projectPage.rules.save')}
              </Button>
            </div>
          </Collapse>
        </div>
      </Collapse>
    </>
  );
}

const ENV_ERRORS: Readonly<Record<string, CatalogKey>> = {
  name: 'projectPage.env.error.name',
  provider: 'projectPage.env.error.provider',
  reserved: 'projectPage.env.error.reserved',
  name_taken: 'projectPage.env.error.taken',
  missing_value: 'projectPage.env.error.value',
  secret_store_unavailable: 'projectPage.env.error.secret_store_unavailable',
  too_many: 'projectPage.env.error.too_many',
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

/**
 * A project's environment variables. Values are sent to the engine once and never come back, so a saved one shows
 * only that it is there and typing replaces it. A row is saved when it is left.
 */
export function VariableRows(props: { readonly project: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const project = untrack(() => props.project);
  const [names, setNames] = createSignal<readonly string[]>([]);
  const [fresh, setFresh] = createSignal<readonly string[]>([]);
  const [loadFailed, setLoadFailed] = createSignal(false);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  const load = (): void => {
    void rpc.call('project.env', { project }).then(
      (result) => {
        if (!alive) return;
        setNames(result.names);
        setLoadFailed(false);
      },
      () => {
        if (alive) setLoadFailed(true);
      },
    );
  };
  load();

  const set = async (change: {
    from?: string;
    name: string;
    value?: string;
  }): Promise<string | null> => {
    try {
      const result = await rpc.call('project.setEnv', { project, ...change });
      if (alive) setNames(result.names);
      return null;
    } catch (cause) {
      return codeOf(cause);
    }
  };
  const remove = async (name: string): Promise<void> => {
    try {
      const result = await rpc.call('project.removeEnv', { project, name });
      if (alive) setNames(result.names);
    } catch {
      load();
    }
  };
  const drop = (id: string): void => {
    setFresh((rows) => rows.filter((row) => row !== id));
  };
  /** Pasted lines are saved one after another; the first one that can't be stops and says why. */
  const paste = async (lines: readonly { name: string; value: string }[]) => {
    for (const line of lines) {
      const problem = projectEnvNameProblem(line.name) ?? (await set(line));
      if (problem) return problem;
    }
    return null;
  };

  return (
    <>
      <PropertyRow
        label={t('projectPage.env.label')}
        description={
          <span role="status">
            <Show when={loadFailed()} fallback={t('projectPage.env.info')}>
              <span class="ura-set-error-text">{t('settingsShared.loadFailed')}</span>
            </Show>
          </span>
        }
        settingId="project.env"
        leading={rowIcon(Code)}
      >
        <Show when={loadFailed()}>
          <Button variant="ghost" onClick={load}>
            {t('settingsShared.retry')}
          </Button>
        </Show>
        <Button
          variant="secondary"
          leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
          disabled={loadFailed()}
          onClick={() => setFresh((rows) => [...rows, crypto.randomUUID()])}
        >
          {t('projectPage.env.add')}
        </Button>
      </PropertyRow>
      <Collapse open={names().length + fresh().length > 0} fade>
        <ul class="ura-set-repo-body ura-set-env-list" aria-label={t('projectPage.env.label')}>
          <For each={names()}>
            {(name) => (
              <VariableRow
                saved={name}
                taken={names()}
                onSave={set}
                onPaste={paste}
                onRemove={() => void remove(name)}
              />
            )}
          </For>
          <For each={fresh()}>
            {(id) => (
              <VariableRow
                taken={names()}
                onSave={set}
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
  readonly taken: readonly string[];
  readonly onSave: (change: {
    from?: string;
    name: string;
    value?: string;
  }) => Promise<string | null>;
  readonly onPaste: (lines: readonly { name: string; value: string }[]) => Promise<string | null>;
  readonly onRemove: () => void;
  /** A new row that was saved: the list shows it from now on. */
  readonly onDone?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const saved = untrack(() => props.saved);
  const [name, setName] = createSignal(saved ?? '');
  const [value, setValue] = createSignal('');
  const [error, setError] = createSignal<CatalogKey>();
  const title = () => name() || t('projectPage.env.new');
  const fail = (code: string | null): void => {
    setError(code ? (ENV_ERRORS[code] ?? 'settingsShared.saveFailed') : undefined);
  };
  let nameField: HTMLInputElement | undefined;
  let busy = false;
  onSettled(() => {
    if (saved === undefined) nameField?.focus();
  });

  const leave = async (): Promise<void> => {
    if (busy) return;
    const typedName = name();
    const typedValue = value();
    if (saved === undefined && typedName === '' && typedValue === '') {
      props.onRemove();
      return;
    }
    if (saved !== undefined && typedName === saved && typedValue === '') {
      setError(undefined);
      return;
    }
    if (typedName === '') {
      setError('projectPage.env.error.empty');
      return;
    }
    const problem = projectEnvNameProblem(typedName);
    if (problem) return fail(problem);
    const taken = props.taken.some((other) => other !== saved && sameName(other, typedName));
    if (taken) return fail('name_taken');
    if (saved === undefined && typedValue === '') return fail('missing_value');
    busy = true;
    const code = await props.onSave({
      ...(saved === undefined ? {} : { from: saved }),
      name: typedName,
      ...(typedValue === '' ? {} : { value: typedValue }),
    });
    busy = false;
    fail(code);
    if (code) return;
    setValue('');
    props.onDone?.();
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
          void props.onPaste(lines).then((code) => {
            busy = false;
            fail(code);
            if (!code) props.onDone?.();
          });
        }}
      >
        <Input
          label={t('projectPage.env.name')}
          hideLabel
          monospace
          spellcheck={false}
          autocomplete="off"
          placeholder={t('projectPage.env.namePlaceholder')}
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
          saved === undefined ? 'projectPage.env.valuePlaceholder' : 'projectPage.env.saved',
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
