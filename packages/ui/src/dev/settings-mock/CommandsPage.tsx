/** Commands mock: prompts the user writes and sends with a slash, one page each. `&commands=none` shows it empty. */
import { createMemo, createSignal, createStore, Match, Show, Switch as Switcher } from 'solid-js';
import { Button, Textarea } from '../../components/primitives';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup } from '../../primitives/form';
import { Pencil, SquareTerminal } from '../../primitives/icon';
import { ItemList, ListHead, useSubpage } from './ItemList';
import { MOCK_PARAMS } from './mock-state';
import { FieldRow } from './ProviderForms';
import { ResetSection } from './ResetSection';

interface Command {
  readonly id: string;
  name: string;
  description: string;
  prompt: string;
}

/** Lives in the mock root, so values survive switching sections. */
export function createCommandMock() {
  const [commands, setCommands] = createStore<Command[]>(
    MOCK_PARAMS.get('commands') === 'none'
      ? []
      : [
          {
            id: 'standup',
            name: 'standup',
            description: 'What changed since yesterday.',
            prompt: 'Summarize my commits since yesterday in three short points.',
          },
        ],
  );
  return {
    commands,
    addCommand: (command: Omit<Command, 'id'>) =>
      setCommands((draft) => {
        draft.push({ ...command, id: crypto.randomUUID() });
      }),
    editCommand: (id: string, change: (command: Command) => void) =>
      setCommands((draft) => {
        const command = draft.find((entry) => entry.id === id);
        if (command) change(command);
      }),
    removeCommand: (id: string) =>
      setCommands((draft) => {
        const index = draft.findIndex((entry) => entry.id === id);
        if (index >= 0) draft.splice(index, 1);
      }),
  };
}
export type CommandMockApi = ReturnType<typeof createCommandMock>;

const cleanName = (name: string) => name.trim().replace(/^\//, '').toLowerCase();
function commandNameError(api: CommandMockApi, value: string, except?: string): string | undefined {
  const name = cleanName(value);
  if (!/^[a-z][a-z0-9-]*$/.test(name)) return 'Use letters, numbers and dashes, like fix-tests.';
  return api.commands.some((command) => command.id !== except && command.name === name)
    ? 'Another command has this name.'
    : undefined;
}

type View = 'list' | 'add' | { readonly command: string };

export function CommandsPage(props: { readonly api: CommandMockApi }) {
  const [view, setView] = createSignal<View>('list');
  const back = () => setView('list');
  const open = createMemo(() => {
    const current = view();
    return typeof current === 'object'
      ? props.api.commands.find((command) => command.id === current.command)
      : undefined;
  });
  useSubpage(() => {
    if (view() === 'add')
      return {
        title: 'New command',
        description: 'A prompt you can send with a slash and a name.',
      };
    const command = open();
    return command ? { title: `/${command.name}`, description: command.description } : null;
  }, back);
  return (
    <Switcher
      fallback={
        <div class="ura-set-sections ura-set-sections-single">
          <section class="ura-set-section" aria-labelledby="ura-set-h-commands">
            <ListHead
              id="ura-set-h-commands"
              title="Your commands"
              note="Type / in a chat to send one. They work in every project."
            />
            <Show when={props.api.commands.length > 0}>
              <ItemList
                label="Your commands"
                items={props.api.commands.map((command) => ({
                  id: command.id,
                  name: `/${command.name}`,
                  note: command.description || command.prompt,
                  glyph: SquareTerminal,
                }))}
                onOpen={(command) => setView({ command })}
              />
            </Show>
            <DashedAddButton
              bare
              label="New command"
              empty={props.api.commands.length === 0}
              emptyTitle="No commands yet."
              emptyDescription="Save a prompt once, then send it with a slash."
              onClick={() => setView('add')}
            />
          </section>
        </div>
      }
    >
      <Match when={open()}>
        {(command) => (
          <div class="ura-set-sections ura-set-sections-single ura-set-page-in">
            <CommandFields
              api={props.api}
              command={command()}
              onEdit={(change) => props.api.editCommand(command().id, change)}
            />
            <ResetSection
              id="command"
              action="delete"
              label="Delete this command"
              description="Chats where you used it stay as they are."
              ariaLabel={`Hold to delete /${command().name}`}
              onConfirm={() => {
                const { id } = command();
                back();
                props.api.removeCommand(id);
              }}
            />
          </div>
        )}
      </Match>
      <Match when={view() === 'add'}>
        <AddPage api={props.api} onDone={back} />
      </Match>
    </Switcher>
  );
}

function CommandFields(props: {
  readonly api: CommandMockApi;
  readonly command: Omit<Command, 'id'> & { readonly id?: string };
  /** While adding: drafts are read on every key, and mistakes show after the first try. */
  readonly draft?: boolean;
  readonly errors?: { readonly name?: string; readonly prompt?: string };
  readonly onEdit: (change: (command: Omit<Command, 'id'>) => void) => void;
}) {
  const put = (key: 'name' | 'description') => (value: string) =>
    props.onEdit((command) => {
      command[key] = key === 'name' && !props.draft ? cleanName(value) : value;
    });
  return (
    <section class="ura-set-section" aria-labelledby="ura-set-h-command">
      <h3 id="ura-set-h-command" class="ura-set-section-title">
        Command
      </h3>
      <PropertyGroup label="Command">
        <FieldRow
          label="Name"
          description="What you type after the slash."
          settingId="commands.name"
          glyph={Pencil}
          value={props.draft ? '' : props.command.name}
          placeholder="fix-tests"
          error={props.errors?.name}
          validate={
            props.draft
              ? undefined
              : (value) => commandNameError(props.api, value, props.command.id)
          }
          onSave={props.draft ? () => {} : put('name')}
          onDraft={props.draft ? put('name') : undefined}
        />
        <div class="ura-set-command-prompt ura-set-short-text">
          <Textarea
            label="Description"
            value={props.command.description}
            placeholder="Optional"
            helperText="Shown in the menu, so you know which one it is."
            onInput={put('description')}
          />
        </div>
        <div class="ura-set-command-prompt">
          <Textarea
            label="Prompt"
            value={props.command.prompt}
            error={props.errors?.prompt}
            placeholder="Run the tests, fix what fails, and explain each fix. $ARGUMENTS"
            onInput={(prompt) =>
              props.onEdit((command) => {
                command.prompt = prompt;
              })
            }
          />
          <p class="ura-set-section-note">
            <code>$ARGUMENTS</code> becomes whatever you type after the name.
          </p>
        </div>
      </PropertyGroup>
    </section>
  );
}

function AddPage(props: { readonly api: CommandMockApi; readonly onDone: () => void }) {
  const [draft, setDraft] = createStore({ name: '', description: '', prompt: '' });
  const [tried, setTried] = createSignal(false);
  const errors = () => ({
    name: commandNameError(props.api, draft.name),
    prompt: draft.prompt.trim() === '' ? 'Write what the agent should do.' : undefined,
  });
  return (
    <div class="ura-set-sections ura-set-sections-single ura-set-form">
      <CommandFields
        api={props.api}
        command={draft}
        draft
        errors={tried() ? errors() : undefined}
        onEdit={(change) =>
          setDraft((next) => {
            change(next);
          })
        }
      />
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status">Works in every project and with every harness.</p>
        <Button
          variant="primary"
          onClick={() => {
            setTried(true);
            const { name, prompt } = errors();
            if (name || prompt) return;
            props.api.addCommand({ ...draft, name: cleanName(draft.name) });
            props.onDone();
          }}
        >
          Save command
        </Button>
      </footer>
    </div>
  );
}
