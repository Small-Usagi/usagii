/**
 * Settings â†’ Commands: the app's own slash commands, and the user's in their groups. Each of theirs is a markdown file in `~/.usagii/commands`; a new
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
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { Button, Textarea, usePrimitiveTranslate } from '../../components/primitives';
import type { CatalogKey } from '../../i18n/types';
import { AppCallError, type AppRpc, useAppRpc } from '../../lib/app-rpc';
import { USAGII_COMMANDS } from '../../lib/usagii-commands';
import { DashedAddButton } from '../../primitives/controls';
import { PropertyGroup } from '../../primitives/form';
import { Pencil, SquareTerminal } from '../../primitives/icon';
import { GroupRow, groupItems } from './shared/ItemGroups';
import { ItemList, ListHead, useSubpage } from './shared/ItemList';
import { FieldRow, ResetSection } from './shared/SettingsRows';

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

/** Cross-realm safe check for the textarea that left focus. */
const isTextarea = (target: EventTarget | null): boolean =>
  (target as { readonly tagName?: string } | null)?.tagName === 'TEXTAREA';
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

/** Settings â†’ Commands. */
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
  const groupNames = () => sorted().groups.map((group) => group.name);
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
    const command = open();
    if (!command) return null;
    const description = (command.description ?? '').split('\n')[0] ?? '';
    return {
      title: `/${command.name}`,
      description: description || command.template || '',
    };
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
                <DashedAddButton
                  bare
                  label={t('commands.add.label')}
                  empty={ownCommands().length === 0}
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
              groups={groupNames()}
              rpc={rpc}
              onRenamed={(name) => setView({ kind: 'edit', name })}
              onChanged={reload}
              onDeleted={back}
            />
          )}
        </Show>
      }
    >
      <AddCommand
        rpc={rpc}
        commands={ownCommands()}
        groups={groupNames()}
        disabled={!ready()}
        onCreated={() => {
          reload();
          back();
        }}
      />
    </Show>
  );
}

interface FieldsProps {
  /** The saved name while editing; empty while adding, so a typed name is only a draft. */
  readonly savedName: string;
  readonly description: string;
  readonly prompt: string;
  readonly group: string | undefined;
  readonly groups: readonly string[];
  readonly nameError?: string;
  readonly promptError?: string;
  readonly validateName?: (value: string) => string | undefined;
  readonly onNameSave: (value: string) => void;
  readonly onNameDraft: (value: string) => void;
  readonly onGroup: (group: string | undefined) => void;
  readonly onDescription: (value: string) => void;
  readonly onPrompt: (value: string) => void;
  readonly onDescriptionBlur?: () => void;
  readonly onPromptBlur?: () => void;
  readonly disabled?: boolean;
}

function CommandFields(props: FieldsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <section class="ura-set-section" aria-labelledby="ura-set-h-command">
      <h3 id="ura-set-h-command" class="ura-set-section-title">
        {t('commands.section.title')}
      </h3>
      <PropertyGroup label={t('commands.section.title')}>
        <FieldRow
          label={t('commands.field.name.label')}
          description={t('commands.field.name.info')}
          settingId="commands.name"
          glyph={Pencil}
          value={props.savedName}
          placeholder={t('commands.field.name.placeholder')}
          error={props.nameError}
          validate={props.validateName}
          onSave={props.onNameSave}
          onDraft={props.onNameDraft}
        />
        <GroupRow
          settingId="commands.group"
          value={props.group}
          groups={props.groups}
          description={t('commands.field.group.info')}
          onSave={props.onGroup}
        />
        <div
          class="ura-set-command-prompt ura-set-short-text"
          onFocusOut={(event) => {
            if (isTextarea(event.target)) props.onDescriptionBlur?.();
          }}
        >
          <Textarea
            label={t('commands.field.description.label')}
            value={props.description}
            placeholder={t('commands.field.description.placeholder')}
            helperText={t('commands.field.description.info')}
            maxLength={COMMAND_DESCRIPTION_MAX}
            showCountFrom={COMMAND_DESCRIPTION_MAX - 100}
            disabled={props.disabled}
            onInput={(value) => props.onDescription(value)}
          />
        </div>
        <div
          class="ura-set-command-prompt"
          onFocusOut={(event) => {
            if (isTextarea(event.target)) props.onPromptBlur?.();
          }}
        >
          <Textarea
            label={t('commands.field.prompt.label')}
            value={props.prompt}
            placeholder={t('commands.field.prompt.placeholder')}
            error={props.promptError}
            maxLength={COMMAND_PROMPT_MAX}
            showCountFrom={COMMAND_PROMPT_MAX - 1000}
            disabled={props.disabled}
            onInput={(value) => props.onPrompt(value)}
          />
          <p class="ura-set-section-note">{t('commands.field.prompt.note')}</p>
        </div>
      </PropertyGroup>
    </section>
  );
}

function AddCommand(props: {
  readonly rpc: AppRpc;
  readonly commands: readonly AppCommand[];
  readonly groups: readonly string[];
  readonly disabled: boolean;
  readonly onCreated: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [name, setName] = createSignal('');
  const [description, setDescription] = createSignal('');
  const [prompt, setPrompt] = createSignal('');
  const [group, setGroup] = createSignal<string>();
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const nameError = (): string | undefined => nameProblem(t, props.commands, name());
  const promptError = (): string | undefined => {
    if (prompt().trim() === '') return t('commands.error.empty_prompt');
    if (prompt().length > COMMAND_PROMPT_MAX) return t('commands.error.prompt_too_long');
    return undefined;
  };
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  const submit = async (): Promise<void> => {
    setTried(true);
    if (nameError() || promptError() || busy()) return;
    setBusy(true);
    setSaveError(null);
    try {
      await props.rpc.call('commands.create', {
        name: cleanName(name()),
        description: description().trim(),
        prompt: prompt().trim(),
        ...(group() ? { group: group() } : {}),
      });
      if (alive) props.onCreated();
    } catch (error) {
      if (alive) setSaveError(codeOf(error));
    } finally {
      if (alive) setBusy(false);
    }
  };
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-form ura-set-page-in">
      <CommandFields
        savedName=""
        description={description()}
        prompt={prompt()}
        nameError={tried() ? nameError() : undefined}
        promptError={tried() ? promptError() : undefined}
        disabled={props.disabled || busy()}
        group={group()}
        groups={props.groups}
        onGroup={setGroup}
        onNameSave={() => undefined}
        onNameDraft={setName}
        onDescription={setDescription}
        onPrompt={setPrompt}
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
  readonly groups: readonly string[];
  readonly rpc: AppRpc;
  readonly onRenamed: (name: string) => void;
  readonly onChanged: () => void;
  readonly onDeleted: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [description, setDescription] = createSignal(props.command.description ?? '');
  const [prompt, setPrompt] = createSignal(props.command.template ?? '');
  const [savedName, setSavedName] = createSignal(props.command.name);
  const [savedDescription, setSavedDescription] = createSignal(props.command.description ?? '');
  const [savedPrompt, setSavedPrompt] = createSignal(props.command.template ?? '');
  const [savedGroup, setSavedGroup] = createSignal(props.command.group);
  const [revision, setRevision] = createSignal(props.command.revision ?? '');
  const [busy, setBusy] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [promptError, setPromptError] = createSignal<string | null>(null);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  let queue: Promise<void> = Promise.resolve();

  // Keep revision and baseline in sync when disk changes or a conflict reload updates props.command.
  createEffect(
    () => ({
      name: props.command.name,
      description: props.command.description ?? '',
      template: props.command.template ?? '',
      group: props.command.group,
      rev: props.command.revision ?? '',
    }),
    ({ name, description: nextDesc, template, group, rev }) => {
      if (rev && rev !== revision()) {
        setRevision(rev);
        setSavedName(name);
        setSavedDescription(nextDesc);
        setSavedPrompt(template);
        setSavedGroup(group);
      }
    },
  );

  const save = (patch: {
    name?: string;
    description?: string;
    prompt?: string;
    /** Null takes it out of its group. */
    group?: string | null;
  }): Promise<void> => {
    queue = queue.then(async () => {
      if (!alive) return;
      const nextName = patch.name ?? savedName();
      const nextDescription = patch.description ?? savedDescription();
      const nextPrompt = patch.prompt ?? savedPrompt();
      const nextGroup = patch.group === undefined ? savedGroup() : (patch.group ?? undefined);
      if (
        nextName === savedName() &&
        nextDescription === savedDescription() &&
        nextPrompt === savedPrompt() &&
        nextGroup === savedGroup()
      ) {
        return;
      }
      if (nextPrompt.trim() === '') {
        setPromptError(t('commands.error.empty_prompt'));
        return;
      }
      if (nextPrompt.length > COMMAND_PROMPT_MAX) {
        setPromptError(t('commands.error.prompt_too_long'));
        return;
      }
      setPromptError(null);
      setBusy(true);
      setSaveError(null);
      try {
        const from = savedName();
        const { revision: nextRevision } = await props.rpc.call('commands.save', {
          from,
          name: nextName,
          description: nextDescription,
          prompt: nextPrompt,
          ...(nextGroup ? { group: nextGroup } : {}),
          revision: revision(),
        });
        if (!alive) return;
        setRevision(nextRevision);
        setSavedName(nextName);
        setSavedDescription(nextDescription);
        setSavedPrompt(nextPrompt);
        setSavedGroup(nextGroup);
        if (from !== nextName) props.onRenamed(nextName);
        props.onChanged();
      } catch (error) {
        if (!alive) return;
        const code = codeOf(error);
        setSaveError(code);
        // The file changed somewhere else: show what is on disk now; the text stays for copying.
        if (code === 'conflict' || code === 'not_found') props.onChanged();
      } finally {
        if (alive) setBusy(false);
      }
    });
    return queue;
  };

  const remove = async (): Promise<void> => {
    setBusy(true);
    setSaveError(null);
    try {
      await props.rpc.call('commands.delete', { name: savedName() });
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

  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-page-in">
      <CommandFields
        savedName={savedName()}
        description={description()}
        prompt={prompt()}
        promptError={promptError() ?? undefined}
        group={savedGroup()}
        groups={props.groups}
        onGroup={(group) => void save({ group: group ?? null })}
        validateName={(value) => nameProblem(t, props.commands, value, savedName())}
        onNameDraft={() => setSaveError(null)}
        onNameSave={(value) => void save({ name: cleanName(value) })}
        onDescription={(value) => {
          setDescription(value);
          setSaveError(null);
        }}
        onPrompt={(value) => {
          setPrompt(value);
          setSaveError(null);
        }}
        onDescriptionBlur={() => void save({ description: description().trim() })}
        onPromptBlur={() => void save({ prompt: prompt().trim() })}
      />
      <Show when={saveError()}>
        {(code) => (
          <p class="ura-set-error-text" role="status">
            {t(errorKey(code()))}
          </p>
        )}
      </Show>
      <ResetSection
        id="command"
        action="delete"
        label={t('commands.delete.label')}
        description={t('commands.delete.description')}
        ariaLabel={t('commands.delete.aria', { name: savedName() })}
        disabled={busy()}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
