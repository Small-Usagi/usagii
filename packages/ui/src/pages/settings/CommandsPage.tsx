/**
 * Settings → Commands: the app's own slash commands, and the user's in their groups. Each of theirs is a markdown file in `~/.usagii/commands`; a new
 * or changed command is saved there and shows up in the composer's `/` menu.
 */
import type { JSX } from '@solidjs/web';
import {
  type AppCommand,
  COMMAND_DESCRIPTION_MAX,
  COMMAND_NAME_PATTERN,
  COMMAND_PROMPT_MAX,
  RESERVED_COMMAND_NAMES,
} from '@usagii/shared';
import { createMemo, createSignal, For, flush, onCleanup, Show } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { AppCallError, type AppRpc, useAppRpc } from '../../lib/app-rpc';
import { USAGII_COMMANDS } from '../../lib/usagii-commands';
import { DashedAddButton } from '../../primitives/controls';
import { Button } from '../../primitives/controls/Button';
import { SquareTerminal } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { useLeaveGuard } from '../../primitives/tabs';
import { ItemIdentity, ItemOptions, ItemSaveBar, ItemText, onSaveKey } from './shared/ItemEditor';
import { type GroupChoice, GroupRow, groupChoices, groupItems } from './shared/ItemGroups';
import { ItemList, ListHead, useSubpage } from './shared/ItemList';
import { ResetSection } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'add' }
  | { readonly kind: 'edit'; readonly name: string };

/** What the user types after the slash, without a leading slash and in lower case. */
const cleanName = (value: string): string => value.trim().replace(/^\//, '').toLowerCase();

const ERROR_KEYS: Record<string, CatalogKey> = {
  invalid_name: 'commands.error.invalid_name',
  reserved_name: 'commands.error.reserved_name',
  reserved_group: 'commands.error.reserved_group',
  already_exists: 'commands.error.already_exists',
  empty_prompt: 'commands.error.empty_prompt',
  prompt_too_long: 'commands.error.prompt_too_long',
  description_too_long: 'commands.error.description_too_long',
  conflict: 'commands.error.conflict',
  not_found: 'commands.error.not_found',
};

const errorKey = (code: string): CatalogKey => ERROR_KEYS[code] ?? 'commands.error.failed';

const codeOf = (error: unknown): string => (error instanceof AppCallError ? error.code : 'failed');

/** Whether `value` can be the name of a new command; `except` is the command being renamed. */
function nameProblem(
  t: (key: CatalogKey) => string,
  commands: readonly AppCommand[],
  value: string,
  except?: string,
): string | undefined {
  const name = cleanName(value);
  if (!COMMAND_NAME_PATTERN.test(name)) return t('commands.error.invalid_name');
  if (RESERVED_COMMAND_NAMES.has(name)) return t('commands.error.reserved_name');
  if (commands.some((command) => command.name === name && command.name !== except)) {
    return t('commands.error.already_exists');
  }
  return undefined;
}

/** Settings → Commands. */
export function CommandsPage(): JSX.Element {
  const t = usePrimitiveTranslate();
  const rpc = useAppRpc();
  const [commands, setCommands] = createSignal<readonly AppCommand[]>([]);
  const [ready, setReady] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [view, setView] = createSignal<View>({ kind: 'list' });
  let alive = true;
  let loadSeq = 0;

  const reload = (): void => {
    const seq = ++loadSeq;
    void rpc.call('commands.list', {}).then(
      ({ commands: list }) => {
        if (!alive || seq !== loadSeq) return;
        setCommands(list);
        setReady(true);
        setLoadError(null);
      },
      (error: unknown) => {
        if (!alive || seq !== loadSeq) return;
        setLoadError(codeOf(error));
        setReady(true);
      },
    );
  };

  const stopChanges = rpc.on('commands.changed', () => reload());
  const stopReconnect = rpc.onReconnect(() => reload());
  reload();
  onCleanup(() => {
    alive = false;
    stopChanges();
    stopReconnect();
  });

  const back = (): void => {
    setView({ kind: 'list' });
  };
  const ownCommands = createMemo(() => commands().filter((command) => command.origin === 'own'));
  const open = createMemo(() => {
    const current = view();
    return current.kind === 'edit'
      ? ownCommands().find((command) => command.name === current.name)
      : undefined;
  });

  const sorted = createMemo(() => groupItems(ownCommands(), (command) => command.group));
  const choices = () => groupChoices(sorted().groups);
  const CommandList = (props: { label: string; items: readonly AppCommand[] }): JSX.Element => (
    <ItemList
      label={props.label}
      items={props.items.map((command) => ({
        id: command.name,
        name: `/${command.name}`,
        note: command.description || command.template || '',
        glyph: SquareTerminal,
      }))}
      onOpen={(name) => setView({ kind: 'edit', name })}
    />
  );

  useSubpage(() => {
    if (view().kind === 'add') {
      return { title: t('commands.add.title'), description: t('commands.add.description') };
    }
    return open() ? { title: t('commands.edit.title'), description: '' } : null;
  }, back);

  return (
    <Show
      when={view().kind === 'add'}
      fallback={
        <Show
          when={open()}
          fallback={
            <div class="ura-set-sections ura-set-sections-single">
              <section class="ura-set-section" aria-labelledby="ura-set-h-usagii-commands">
                <ListHead
                  id="ura-set-h-usagii-commands"
                  title={t('slash.group.usagii')}
                  note={t('settingsShared.group.builtIn')}
                />
                <ItemList
                  label={t('slash.group.usagii')}
                  items={USAGII_COMMANDS.map((command) => ({
                    id: command.name,
                    name: `/${command.name}`,
                    note: t(command.descriptionKey),
                    glyph: SquareTerminal,
                  }))}
                />
              </section>
              <For each={sorted().groups} keyed={(group) => group.name}>
                {(group) => (
                  <section class="ura-set-section" aria-label={group().name}>
                    <h3 class="ura-set-section-title">{group().name}</h3>
                    <CommandList label={group().name} items={group().items} />
                  </section>
                )}
              </For>
              <section class="ura-set-section" aria-labelledby="ura-set-h-commands">
                <ListHead
                  id="ura-set-h-commands"
                  title={t('commands.list.title')}
                  note={t('commands.list.note')}
                />
                <Show when={loadError()}>
                  {(code) => (
                    <p class="ura-set-error-text" role="status">
                      {t(errorKey(code()))}
                    </p>
                  )}
                </Show>
                <Show when={sorted().rest.length > 0}>
                  <CommandList label={t('commands.list.title')} items={sorted().rest} />
                </Show>
                <Show when={!ready()}>
                  <ListSkeleton />
                </Show>
                <DashedAddButton
                  bare
                  label={t('commands.add.label')}
                  empty={ready() && ownCommands().length === 0}
                  emptyTitle={t('commands.empty.title')}
                  emptyDescription={t('commands.empty.description')}
                  onClick={() => setView({ kind: 'add' })}
                />
              </section>
            </div>
          }
        >
          {(command) => (
            <EditCommand
              command={command()}
              commands={ownCommands()}
              groups={choices()}
              rpc={rpc}
              onSaved={(from, saved) => {
                // Shown at once, so a rename doesn't fall back to the list while it reloads.
                setCommands((list) => list.map((item) => (item.name === from ? saved : item)));
                setView({ kind: 'edit', name: saved.name });
                reload();
              }}
              onStale={reload}
              onDeleted={back}
            />
          )}
        </Show>
      }
    >
      <AddCommand
        rpc={rpc}
        commands={ownCommands()}
        groups={choices()}
        disabled={!ready()}
        onCreated={() => {
          reload();
          back();
        }}
      />
    </Show>
  );
}

interface CommandValues {
  readonly name: string;
  readonly description: string;
  readonly prompt: string;
}

/** What is wrong with each field; empty when it can be saved. `except` is the command being edited. */
function fieldProblems(
  t: (key: CatalogKey) => string,
  values: CommandValues,
  commands: readonly AppCommand[],
  except?: string,
): Partial<Record<'name' | 'prompt', string>> {
  const name = nameProblem(t, commands, values.name, except);
  const prompt =
    values.prompt.trim() === ''
      ? t('commands.error.empty_prompt')
      : values.prompt.length > COMMAND_PROMPT_MAX
        ? t('commands.error.prompt_too_long')
        : undefined;
  return { ...(name ? { name } : {}), ...(prompt ? { prompt } : {}) };
}

/** Name, description, group and prompt; adding and editing show the same page. */
function CommandFields(props: {
  readonly values: CommandValues;
  readonly problems: Partial<Record<'name' | 'prompt', string>>;
  readonly group: string | undefined;
  readonly groups: readonly GroupChoice[];
  readonly isNew?: boolean;
  readonly disabled?: boolean;
  readonly onPatch: (patch: Partial<CommandValues>) => void;
  readonly onGroup: (group: string | undefined) => void;
  readonly onSave: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const saveKey = onSaveKey(() => props.onSave());
  return (
    <>
      <ItemIdentity
        label={t('commands.section.title')}
        settingId="commands"
        sign="/"
        name={{
          label: t('commands.field.name.label'),
          info: t('commands.field.name.info'),
          value: props.values.name,
          placeholder: t('commands.field.name.placeholder'),
          error: props.problems.name,
          onInput: (name) => props.onPatch({ name }),
        }}
        description={{
          label: t('commands.field.description.label'),
          info: t('commands.field.description.info'),
          value: props.values.description,
          placeholder: t('commands.field.description.placeholder'),
          maxLength: COMMAND_DESCRIPTION_MAX,
          onInput: (description) => props.onPatch({ description }),
        }}
        isNew={props.isNew}
        disabled={props.disabled}
        onKeyDown={saveKey}
      />
      <ItemOptions>
        <GroupRow
          settingId="commands.group"
          value={props.group}
          groups={props.groups}
          description={t('commands.field.group.info')}
          onSave={props.onGroup}
        />
      </ItemOptions>
      <ItemText
        field={{
          label: t('commands.field.prompt.label'),
          info: t('commands.field.prompt.note'),
          value: props.values.prompt,
          placeholder: t('commands.field.prompt.placeholder'),
          error: props.problems.prompt,
          onInput: (prompt) => props.onPatch({ prompt }),
        }}
        variables={[
          {
            token: '$ARGUMENTS',
            label: t('commands.field.prompt.variable'),
            hint: t('commands.field.prompt.note'),
          },
        ]}
        disabled={props.disabled}
        onKeyDown={saveKey}
      />
    </>
  );
}

const EMPTY: CommandValues = { name: '', description: '', prompt: '' };

function AddCommand(props: {
  readonly rpc: AppRpc;
  readonly commands: readonly AppCommand[];
  readonly groups: readonly GroupChoice[];
  readonly disabled: boolean;
  readonly onCreated: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [values, setValues] = createSignal(EMPTY);
  const [group, setGroup] = createSignal<string>();
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const problems = () => fieldProblems(t, values(), props.commands);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  const submit = async (): Promise<boolean> => {
    setTried(true);
    if (props.disabled || busy() || Object.keys(problems()).length > 0) return false;
    setBusy(true);
    setSaveError(null);
    const { name, description, prompt } = values();
    const inGroup = group();
    try {
      await props.rpc.call('commands.create', {
        name: cleanName(name),
        description: description.trim(),
        prompt: prompt.trim(),
        ...(inGroup ? { group: inGroup } : {}),
      });
      if (alive) props.onCreated();
      return true;
    } catch (error) {
      if (alive) setSaveError(codeOf(error));
      return false;
    } finally {
      if (alive) setBusy(false);
    }
  };
  useLeaveGuard(() => Object.values(values()).some((text) => text.trim() !== ''), submit, busy);
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-form">
      <CommandFields
        isNew
        values={values()}
        problems={tried() ? problems() : {}}
        disabled={props.disabled || busy()}
        group={group()}
        groups={props.groups}
        onGroup={setGroup}
        onPatch={(patch) => {
          setSaveError(null);
          setValues((prev) => ({ ...prev, ...patch }));
        }}
        onSave={() => void submit()}
      />
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status">
          <Show when={saveError()} fallback={t('commands.add.footer')}>
            {(code) => <span class="ura-set-error-text">{t(errorKey(code()))}</span>}
          </Show>
        </p>
        <Button variant="primary" disabled={props.disabled || busy()} onClick={() => void submit()}>
          {t('commands.add.save')}
        </Button>
      </footer>
    </div>
  );
}

function EditCommand(props: {
  readonly command: AppCommand;
  readonly commands: readonly AppCommand[];
  readonly groups: readonly GroupChoice[];
  readonly rpc: AppRpc;
  readonly onSaved: (from: string, command: AppCommand) => void;
  /** The file changed or went away somewhere else. */
  readonly onStale: () => void;
  readonly onDeleted: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const saved = (): CommandValues => ({
    name: props.command.name,
    description: props.command.description ?? '',
    prompt: props.command.template ?? '',
  });
  // The text while it differs from the file. `revision` is the file it was written from, so a save can't overwrite
  // a change made somewhere else.
  const [draft, setDraft] = createSignal<(CommandValues & { readonly revision: string }) | null>(
    null,
  );
  const [busy, setBusy] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const values = (): CommandValues => draft() ?? saved();
  const dirty = (): boolean => {
    const now = values();
    const file = saved();
    return (
      now.name !== file.name || now.description !== file.description || now.prompt !== file.prompt
    );
  };
  const problems = () => fieldProblems(t, values(), props.commands, props.command.name);
  const canSave = (): boolean => dirty() && !busy() && Object.keys(problems()).length === 0;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const write = async (
    next: CommandValues,
    group: string | undefined,
    base: string,
  ): Promise<string | undefined> => {
    setBusy(true);
    setSaveError(null);
    const from = props.command.name;
    const fields = {
      name: cleanName(next.name),
      description: next.description.trim(),
      prompt: next.prompt.trim(),
      ...(group ? { group } : {}),
    };
    try {
      const { revision } = await props.rpc.call('commands.save', {
        from,
        ...fields,
        revision: base,
      });
      if (!alive) return revision;
      const { group: _old, ...command } = props.command;
      props.onSaved(from, {
        ...command,
        name: fields.name,
        description: fields.description,
        template: fields.prompt,
        ...(group ? { group } : {}),
        revision,
      });
      return revision;
    } catch (error) {
      if (!alive) return undefined;
      const code = codeOf(error);
      setSaveError(code);
      // Load what is on disk now; the text here stays for copying.
      if (code === 'conflict' || code === 'not_found') props.onStale();
      return undefined;
    } finally {
      if (alive) {
        setBusy(false);
        flush();
      }
    }
  };
  // One at a time: each save starts from the revision the one before it made.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(run: () => Promise<T>): Promise<T> => {
    const done = queue.then(run);
    queue = done;
    return done;
  };

  const saveText = (): Promise<boolean> =>
    inTurn(async () => {
      const sent = draft();
      if (!alive || !sent || !canSave()) return false;
      const revision = await write(sent, props.command.group, sent.revision);
      if (revision === undefined) return false;
      // Letters typed during the save go on from the new file.
      if (alive) setDraft((now) => (now === sent || !now ? null : { ...now, revision }));
      return true;
    });
  const saveGroup = (group: string | undefined): Promise<void> =>
    inTurn(async () => {
      const base = props.command.revision ?? '';
      if (!alive || group === props.command.group) return;
      const revision = await write(saved(), group, base);
      if (!alive || revision === undefined) return;
      setDraft((now) => (now?.revision === base ? { ...now, revision } : now));
    });
  useLeaveGuard(dirty, saveText, busy);

  const remove = async (): Promise<void> => {
    setBusy(true);
    setSaveError(null);
    try {
      await props.rpc.call('commands.delete', { name: props.command.name });
      if (alive) props.onDeleted();
    } catch (error) {
      if (!alive) return;
      const code = codeOf(error);
      if (code === 'not_found') props.onDeleted();
      else setSaveError(code);
    } finally {
      if (alive) setBusy(false);
    }
  };
  const errorText = (): string | undefined => {
    const code = saveError();
    return code === null ? undefined : t(errorKey(code));
  };

  return (
    <div class="ura-set-sections ura-set-sections-single">
      <CommandFields
        values={values()}
        problems={problems()}
        group={props.command.group}
        groups={props.groups}
        onGroup={(group) => void saveGroup(group)}
        onPatch={(patch) => {
          setSaveError(null);
          setDraft((now) => ({
            ...(now ?? { ...saved(), revision: props.command.revision ?? '' }),
            ...patch,
          }));
        }}
        onSave={() => void saveText()}
      />
      <Show when={!dirty() && errorText()}>
        <p class="ura-set-error-text" role="status">
          {errorText()}
        </p>
      </Show>
      <ResetSection
        id="command"
        action="delete"
        label={t('commands.delete.label')}
        description={t('commands.delete.description')}
        ariaLabel={t('commands.delete.aria', { name: props.command.name })}
        disabled={busy()}
        onConfirm={() => void remove()}
      />
      <ItemSaveBar
        dirty={dirty()}
        canSave={canSave()}
        error={errorText()}
        onDiscard={() => {
          setSaveError(null);
          setDraft(null);
        }}
        onSave={() => void saveText()}
      />
    </div>
  );
}
