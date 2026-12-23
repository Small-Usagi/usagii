/**
 * Subagents redesign mock: one list of roles, each opening its own page, and a page to import roles from the repo.
 * Seeds: `&role=<id>`, `&view=import`.
 */
import { SUBAGENT_MAX_SWARM_CONCURRENCY, SUBAGENT_MIN_SWARM_CONCURRENCY } from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch as Switcher,
} from 'solid-js';
import { Button, Checkbox, Switch } from '../../components/primitives';
import { NumberStepper } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { Bot, ChevronRight, Folder, FolderOpen, Layers, Plus } from '../../primitives/icon';
import { useIndexSubpage } from '../../primitives/tabs';
import type { HarnessMockApi } from './harness-mock';
import { MOCK_PARAMS } from './mock-state';
import { RoleEditor, RoleModelNote } from './RoleEditor';
import { RoleTile } from './RoleTile';
import type { Tool } from './RoleTools';
import { rowIcon } from './row-icon';
import {
  MAX_ROLES,
  type MockRole,
  REPO_AGENTS,
  type RepoAgent,
  type SubagentMockApi,
  UNREADABLE_AGENTS,
} from './subagent-mock';

type View = { readonly page: 'list' | 'import' } | { readonly page: 'role'; readonly id: string };

const seededView = (): View => {
  const role = MOCK_PARAMS.get('role');
  if (role) return { page: 'role', id: role };
  return { page: MOCK_PARAMS.get('view') === 'import' ? 'import' : 'list' };
};

interface PageProps {
  readonly api: SubagentMockApi;
  readonly harnesses: HarnessMockApi;
  readonly servers: readonly Tool[];
}

export function SubagentsPage(props: PageProps) {
  const [view, setView] = createSignal<View>(seededView());
  const role = createMemo(() => {
    const current = view();
    return current.page === 'role'
      ? props.api.state.roles.find((entry) => entry.id === current.id)
      : undefined;
  });
  const announce = useIndexSubpage();
  const back = () => setView({ page: 'list' });
  createEffect(
    () => {
      const open = role();
      if (open)
        return {
          title: open.name,
          description: open.source
            ? `Imported from ${open.source}. Start it yourself with /spawn:${open.id}.`
            : `Start it yourself with /spawn:${open.id}.`,
        };
      return view().page === 'import'
        ? { title: 'Import from repo', description: 'Nothing is added until you press Import.' }
        : null;
    },
    (page) => {
      announce(page && { ...page, onBack: back });
    },
  );
  createEffect(view, () => {
    document.querySelector('.ura-index-sheet-body')?.scrollTo(0, 0);
  });
  onCleanup(() => announce(null));
  return (
    <Switcher fallback={<RoleList {...props} onView={setView} />}>
      <Match when={role()}>
        {(open) => (
          <RoleEditor
            api={props.api}
            servers={props.servers}
            harnesses={props.harnesses}
            role={open()}
            onDelete={() => {
              const { id } = open();
              back();
              props.api.remove(id);
            }}
          />
        )}
      </Match>
      <Match when={view().page === 'import'}>
        <ImportPage api={props.api} onDone={back} />
      </Match>
    </Switcher>
  );
}

function RoleList(props: PageProps & { readonly onView: (view: View) => void }) {
  const state = () => props.api.state;
  const full = () => state().roles.length >= MAX_ROLES;
  return (
    <div class="ura-set-sections ura-set-sections-single">
      <section class="ura-set-section" aria-labelledby="ura-set-h-subagents-general">
        <h3 id="ura-set-h-subagents-general" class="ura-set-section-title">
          General
        </h3>
        <PropertyGroup label="General">
          <PropertyRow
            label="Use subagents"
            description="Lets the main agent hand smaller tasks to helpers and wait for their answers."
            settingId="subagents.enabled"
            leading={rowIcon(Bot)}
          >
            <Switch
              ariaLabel="Use subagents"
              checked={state().on}
              onChange={(on) => props.api.set({ on })}
            />
          </PropertyRow>
          <PropertyRow
            label="At the same time"
            description="How many may run at once. Related tasks still run one after another."
            settingId="subagents.maxConcurrency"
            leading={rowIcon(Layers)}
            disabled={!state().on}
          >
            <NumberStepper
              ariaLabel="At the same time"
              value={state().limit}
              min={SUBAGENT_MIN_SWARM_CONCURRENCY}
              max={SUBAGENT_MAX_SWARM_CONCURRENCY}
              defaultValue={SUBAGENT_MAX_SWARM_CONCURRENCY}
              disabled={!state().on}
              onChange={(limit) => props.api.set({ limit })}
            />
          </PropertyRow>
        </PropertyGroup>
      </section>

      <section class="ura-set-section" aria-labelledby="ura-set-h-roles">
        <div class="ura-set-section-head ura-set-role-head">
          <div>
            <h3 id="ura-set-h-roles" class="ura-set-section-title">
              Roles
            </h3>
            <p class="ura-set-section-note">
              {state().on
                ? 'The main agent picks one by its description.'
                : 'Subagents are off, so none of these run.'}
            </p>
          </div>
          <span data-tooltip={full() ? `You can have up to ${MAX_ROLES} roles.` : undefined}>
            <Button
              variant="secondary"
              disabled={full()}
              leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              onClick={() => props.onView({ page: 'role', id: props.api.add() })}
            >
              New role
            </Button>
          </span>
        </div>
        <ul class="ura-harness-list ura-set-harness-list" aria-label="Roles">
          <For each={state().roles} keyed={(role) => role.id}>
            {(role) => (
              <RoleItem
                role={role()}
                harnesses={props.harnesses}
                onOpen={() => props.onView({ page: 'role', id: role().id })}
                onToggle={(on) =>
                  props.api.edit(role().id, (draft) => {
                    draft.on = on;
                  })
                }
              />
            )}
          </For>
        </ul>
      </section>

      <section class="ura-set-section" aria-labelledby="ura-set-h-roles-more">
        <h3 id="ura-set-h-roles-more" class="ura-set-section-title">
          Add more
        </h3>
        <PropertyGroup label="Add more">
          <PropertyRow
            label="Import from repo"
            description="Finds roles this repo already has for Usagii, Claude Code, OpenCode, Gemini or Cursor."
            settingId="subagents.import"
            leading={rowIcon(FolderOpen)}
          >
            <Button
              variant="secondary"
              ariaLabel="Browse roles in this repo"
              trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => props.onView({ page: 'import' })}
            >
              Browse
            </Button>
          </PropertyRow>
        </PropertyGroup>
      </section>
    </div>
  );
}

function RoleItem(props: {
  readonly role: MockRole;
  readonly harnesses: HarnessMockApi;
  readonly onOpen: () => void;
  readonly onToggle: (on: boolean) => void;
}) {
  return (
    <li class="ura-harness-item">
      <div class="ura-harness-card">
        <div class="ura-harness-row-head">
          <RoleTile icon={props.role.icon} color={props.role.color} />
          <div class="ura-set-harness-copy">
            <button type="button" class="ura-set-harness-name" onClick={() => props.onOpen()}>
              {props.role.name}
              <ChevronRight class="stroke-icon w-3 h-3" aria-hidden="true" />
            </button>
            <span class="ura-set-harness-note">
              {props.role.description || 'No description, so the main agent never picks it.'}
            </span>
          </div>
          <div class="ura-harness-row-controls">
            <RoleModelNote
              role={props.role}
              harnesses={props.harnesses}
              same="Same model as chat"
            />
            <Switch
              ariaLabel={`Use ${props.role.name}`}
              checked={props.role.on}
              onChange={(on) => props.onToggle(on)}
            />
          </div>
        </div>
      </div>
    </li>
  );
}

const commandsOf = (agent: RepoAgent) =>
  agent.role.hooks.flatMap((hook) => (hook.command ? [hook.command] : []));

function ImportPage(props: { readonly api: SubagentMockApi; readonly onDone: () => void }) {
  const [others, setOthers] = createSignal(true);
  const [ticks, setTicks] = createSignal<Readonly<Record<string, boolean>>>({});
  const listed = createMemo(() =>
    REPO_AGENTS.filter((agent) => others() || agent.folder === '.usagii'),
  );
  const replaces = (agent: RepoAgent) =>
    props.api.state.roles.find((role) => role.id === agent.role.id);
  // Whatever replaces a role or runs commands from the repo has to be picked on purpose.
  const ticked = (agent: RepoAgent) =>
    ticks()[agent.path] ?? (!replaces(agent) && commandsOf(agent).length === 0);
  const chosen = createMemo(() => listed().filter(ticked));
  const tooMany = () =>
    props.api.state.roles.length + chosen().filter((agent) => !replaces(agent)).length > MAX_ROLES;
  return (
    <div class="ura-set-gallery ura-set-sections-single">
      <PropertyGroup label="Where to look">
        <PropertyRow
          label="Other tools' folders"
          description="Also look in .claude, .opencode, .gemini and .cursor, not just .usagii."
          settingId="subagents.import.others"
          leading={rowIcon(Folder)}
        >
          <Switch ariaLabel="Other tools' folders" checked={others()} onChange={setOthers} />
        </PropertyRow>
      </PropertyGroup>
      <PropertyGroup label="Found in this repo">
        <For each={listed()}>
          {(agent) => (
            <PropertyRow
              label={agent.role.name}
              description={
                <span class="ura-set-import-notes">
                  <span>{agent.role.description}</span>
                  <span>{agent.path}</span>
                  <Show when={replaces(agent)}>
                    {(role) => (
                      <span class="ura-set-warn-text">Replaces your {role().name} role.</span>
                    )}
                  </Show>
                  <For each={commandsOf(agent)}>
                    {(command) => (
                      <span class="ura-set-warn-text">
                        Runs <code>{command}</code> on this computer.
                      </span>
                    )}
                  </For>
                  <For each={agent.notes}>{(note) => <span>{note}</span>}</For>
                </span>
              }
              leading={<RoleTile icon={agent.role.icon} color={agent.role.color} />}
            >
              <Checkbox
                ariaLabel={`Import ${agent.role.name}`}
                checked={ticked(agent)}
                onChange={(on) => setTicks((before) => ({ ...before, [agent.path]: on }))}
              />
            </PropertyRow>
          )}
        </For>
        <Show when={others()}>
          <For each={UNREADABLE_AGENTS}>
            {(file) => (
              <PropertyRow
                label={file.path}
                description={<span class="ura-set-error-text">Can't be read. {file.reason}</span>}
                leading={rowIcon(Folder)}
              >
                {null}
              </PropertyRow>
            )}
          </For>
        </Show>
      </PropertyGroup>
      <footer class="ura-set-kb-footer">
        <p class="ura-set-kb-footer-status" role="status">
          {tooMany() ? `That would be more than ${MAX_ROLES} roles. Untick some first.` : ''}
        </p>
        <Button
          variant="primary"
          disabled={chosen().length === 0 || tooMany()}
          onClick={() => {
            props.api.importRoles(chosen());
            props.onDone();
          }}
        >
          {chosen().length === 0 ? 'Import' : `Import ${chosen().length}`}
        </Button>
      </footer>
    </div>
  );
}
