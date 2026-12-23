/**
 * Agents mock: the ones you pick under the message box, in the menu's order, each opening its own page.
 * Seed: `&agent=<id>`.
 */
import { SUBAGENT_MAX_INSTRUCTIONS_CHARS } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { Button, SegmentedControl, Switch, Textarea } from '../../components/primitives';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Bot,
  ChevronRight,
  Comment,
  FileText,
  GripVertical,
  Lock,
  Pencil,
  Plus,
  Power,
  QuoteChat,
  Workflow,
} from '../../primitives/icon';
import { useIndexSubpage } from '../../primitives/tabs';
import { AgentMenuField } from './AgentMenuField';
import { AnchorTabs } from './AnchorTabs';
import type { AgentMockApi, MockAgent } from './agent-mock';
import type { HarnessMockApi } from './harness-mock';
import { createListDrag } from './list-drag';
import { MOCK_PARAMS } from './mock-state';
import { FieldRow, nameError } from './ProviderForms';
import { ResetSection } from './ResetSection';
import { LooksRow, ModelChoice, RoleModelNote, Section, sectionId } from './RoleEditor';
import { RoleTile } from './RoleTile';
import { RoleTools, type Tool } from './RoleTools';
import { rowIcon } from './row-icon';
import type { SubagentMockApi } from './subagent-mock';

const MAX_NOTE = 16;
const noteError = (note: string) =>
  note.length > MAX_NOTE ? `Use up to ${MAX_NOTE} characters.` : undefined;

interface PageProps {
  readonly api: AgentMockApi;
  readonly harnesses: HarnessMockApi;
  readonly servers: readonly Tool[];
  readonly subagents: SubagentMockApi;
}

export function AgentsPage(props: PageProps) {
  const [openId, setOpenId] = createSignal(MOCK_PARAMS.get('agent') ?? undefined);
  const agent = createMemo(() => props.api.state.agents.find((entry) => entry.id === openId()));
  const announce = useIndexSubpage();
  const back = () => setOpenId(undefined);
  createEffect(
    () => {
      const open = agent();
      return open
        ? { title: open.name, description: open.description || 'An agent you made.' }
        : null;
    },
    (page) => {
      announce(page && { ...page, onBack: back });
    },
  );
  createEffect(openId, () => {
    document.querySelector('.ura-index-sheet-body')?.scrollTo(0, 0);
  });
  onCleanup(() => announce(null));
  return (
    <Show when={agent()} fallback={<AgentList {...props} onOpen={setOpenId} />}>
      {(open) => (
        <AgentEditor
          {...props}
          agent={open()}
          onDelete={() => {
            const { id } = open();
            back();
            props.api.remove(id);
          }}
        />
      )}
    </Show>
  );
}

/** The menu can't be empty, so the last agent in it stays on. */
const isLast = (api: AgentMockApi, agent: MockAgent) => agent.on && api.active().length === 1;

function AgentList(props: PageProps & { readonly onOpen: (id: string) => void }) {
  const ids = createMemo(() => props.api.state.agents.map((agent) => agent.id));
  const drag = createListDrag(ids, props.api.move);
  return (
    <div class="ura-set-sections ura-set-sections-single">
      <section class="ura-set-section" aria-labelledby="ura-set-h-agents-general">
        <h3 id="ura-set-h-agents-general" class="ura-set-section-title">
          General
        </h3>
        <PropertyGroup label="General">
          <PropertyRow
            label="New sessions start with"
            description="You can switch under the message box at any time."
            settingId="agents.default"
            leading={rowIcon(Bot)}
          >
            <AgentMenuField
              api={props.api}
              value={props.api.startsWith()}
              onChange={props.api.setDefault}
            />
          </PropertyRow>
        </PropertyGroup>
      </section>

      <section class="ura-set-section" aria-labelledby="ura-set-h-agents">
        <div class="ura-set-section-head ura-set-role-head">
          <div>
            <h3 id="ura-set-h-agents" class="ura-set-section-title">
              Agents
            </h3>
            <p class="ura-set-section-note">Shown in the menu in this order. Drag to change it.</p>
          </div>
          <Button
            variant="secondary"
            leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
            onClick={() => props.onOpen(props.api.add())}
          >
            New agent
          </Button>
        </div>
        <ol ref={drag.ref} class="ura-harness-list ura-set-harness-list" aria-label="Agents">
          <For each={props.api.state.agents} keyed={(agent) => agent.id}>
            {(agent) => (
              <li
                class="ura-harness-item"
                data-flip-item=""
                data-dragging={drag.dragging() === agent().id ? 'true' : undefined}
              >
                <div class="ura-harness-card">
                  <div class="ura-harness-row-head">
                    <button
                      type="button"
                      class="ura-harness-drag-handle"
                      aria-label={`Move ${agent().name}. Use the up and down arrow keys.`}
                      data-tooltip="Drag to reorder"
                      onPointerDown={(event) => {
                        if (event.button !== 0) return;
                        event.preventDefault();
                        drag.start(agent().id);
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                        event.preventDefault();
                        drag.step(agent().id, event.key === 'ArrowUp' ? -1 : 1);
                      }}
                    >
                      <GripVertical class="stroke-icon w-4 h-4" aria-hidden="true" />
                    </button>
                    <RoleTile icon={agent().icon} color={agent().color} />
                    <div class="ura-set-harness-copy">
                      <button
                        type="button"
                        class="ura-set-harness-name"
                        onClick={() => props.onOpen(agent().id)}
                      >
                        {agent().name}
                        <ChevronRight class="stroke-icon w-3 h-3" aria-hidden="true" />
                      </button>
                      <span class="ura-set-harness-note">
                        {agent().description || 'No description'}
                      </span>
                    </div>
                    <div class="ura-harness-row-controls">
                      <RoleModelNote
                        role={agent()}
                        harnesses={props.harnesses}
                        same={agent().readOnly ? 'Read-only' : ''}
                      />
                      <OnSwitch api={props.api} agent={agent()} />
                    </div>
                  </div>
                </div>
              </li>
            )}
          </For>
        </ol>
      </section>
    </div>
  );
}

function OnSwitch(props: { readonly api: AgentMockApi; readonly agent: MockAgent }) {
  const last = () => isLast(props.api, props.agent);
  return (
    <span data-tooltip={last() ? 'The menu needs at least one agent' : undefined}>
      <Switch
        ariaLabel={`Show ${props.agent.name} in the menu`}
        checked={props.agent.on}
        disabled={last()}
        onChange={(on) =>
          props.api.edit(props.agent.id, (draft) => {
            draft.on = on;
          })
        }
      />
    </span>
  );
}

const TABS = [
  { id: 'about', label: 'About' },
  { id: 'model', label: 'Model' },
  { id: 'work', label: 'How it works' },
  { id: 'tools', label: 'Tools' },
  { id: 'subagents', label: 'Subagents' },
] as const;

const ACCESS = [
  { value: 'chat', label: 'Same as chat' },
  { value: 'read', label: 'Read-only' },
] as const;

function AgentEditor(
  props: PageProps & { readonly agent: MockAgent; readonly onDelete: () => void },
) {
  const agent = () => props.agent;
  const edit = (change: (draft: MockAgent) => void) => props.api.edit(props.agent.id, change);
  const helpers = () => props.subagents.state;
  const delegates = () => helpers().on && agent().subagents;
  return (
    <div class="ura-set-appearance ura-set-page-in">
      <AnchorTabs ariaLabel="Agent sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <Section id="about" title="About">
          <PropertyRow
            label="Show in the menu"
            description={
              isLast(props.api, agent())
                ? 'The menu needs at least one agent.'
                : "When off, you can't pick it. Chats that already use it keep it."
            }
            settingId="agents.agent.enabled"
            leading={rowIcon(Power)}
          >
            <OnSwitch api={props.api} agent={agent()} />
          </PropertyRow>
          {/* Keyed: a reset throws away half-typed text. */}
          <Show when={`r${agent().revision}`} keyed>
            <FieldRow
              label="Name"
              description="What the menu and your chats call it."
              settingId="agents.agent.name"
              glyph={Pencil}
              value={agent().name}
              validate={nameError}
              onSave={(name) =>
                edit((draft) => {
                  draft.name = name;
                })
              }
            />
            <FieldRow
              label="Menu note"
              description="A word or two beside its name in the menu."
              settingId="agents.agent.note"
              glyph={Comment}
              value={agent().note}
              placeholder="Audit"
              validate={noteError}
              onSave={(note) =>
                edit((draft) => {
                  draft.note = note;
                })
              }
            />
            <FieldRow
              label="Description"
              description="A reminder for you. The agent doesn't see it."
              settingId="agents.agent.description"
              glyph={QuoteChat}
              value={agent().description}
              placeholder="What it's for"
              onSave={(description) =>
                edit((draft) => {
                  draft.description = description;
                })
              }
            />
          </Show>
          <LooksRow role={agent()} edit={edit} description="Its name in the menu has this color." />
        </Section>

        <Section id="model" title="Model">
          <ModelChoice
            role={agent()}
            edit={edit}
            harnesses={props.harnesses}
            sameLabel="Don't change"
            sameDescription="Keeps the model your chat is already using."
            ownDescription="Switches your chat to this model when you pick the agent."
          />
        </Section>

        <Section id="work" title="How it works">
          <PropertyRow
            label="Files and commands"
            description={
              agent().readOnly
                ? "It can't change anything. Harnesses that can't guarantee that won't run it."
                : 'Follows the permissions you set under the message box.'
            }
            settingId="agents.agent.access"
            leading={rowIcon(Lock)}
          >
            <SegmentedControl
              ariaLabel="Files and commands"
              value={agent().readOnly ? 'read' : 'chat'}
              options={ACCESS}
              onChange={(access) =>
                edit((draft) => {
                  draft.readOnly = access === 'read';
                })
              }
            />
          </PropertyRow>
          <PropertyRow
            label="Instructions"
            description="Added to every message, after your AGENTS.md."
            settingId="agents.agent.instructions"
            leading={rowIcon(FileText)}
          >
            {null}
          </PropertyRow>
          <div class="ura-set-repo-body">
            <Textarea
              label="Instructions"
              hideLabel
              mono
              spellcheck={false}
              placeholder={'- Show me a plan before you change anything.\n- Keep answers short.'}
              maxLength={SUBAGENT_MAX_INSTRUCTIONS_CHARS}
              showCountFrom={SUBAGENT_MAX_INSTRUCTIONS_CHARS - 1000}
              value={agent().instructions}
              onInput={(instructions) =>
                edit((draft) => {
                  draft.instructions = instructions;
                })
              }
            />
          </div>
        </Section>

        <RoleTools servers={props.servers} role={agent()} readOnly={agent().readOnly} edit={edit} />

        <Section id="subagents" title="Subagents">
          <PropertyRow
            label="Use subagents"
            description={
              helpers().on
                ? 'Lets it hand smaller tasks to the roles below.'
                : 'Subagents are off for the whole app.'
            }
            settingId="agents.agent.subagents"
            leading={rowIcon(Workflow)}
            disabled={!helpers().on}
          >
            <Switch
              ariaLabel="Use subagents"
              checked={delegates()}
              disabled={!helpers().on}
              onChange={(on) =>
                edit((draft) => {
                  draft.subagents = on;
                })
              }
            />
          </PropertyRow>
          <For each={helpers().roles} keyed={(role) => role.id}>
            {(role) => {
              // The engine refuses these too: a read-only chat can't change files through a helper.
              const blocked = () => agent().readOnly && role().workspace !== 'read_only';
              const off = () => !delegates() || !role().on || blocked();
              return (
                <PropertyRow
                  label={role().name}
                  description={
                    !role().on
                      ? 'This role is off on the Subagents page.'
                      : blocked()
                        ? "Can change files, so a read-only agent can't use it."
                        : role().description || 'No description'
                  }
                  leading={<RoleTile icon={role().icon} color={role().color} />}
                  disabled={off()}
                >
                  <Switch
                    ariaLabel={`Let it use ${role().name}`}
                    checked={!off() && !agent().blockedRoles[role().id]}
                    disabled={off()}
                    onChange={(on) =>
                      edit((draft) => {
                        draft.blockedRoles[role().id] = !on;
                      })
                    }
                  />
                </PropertyRow>
              );
            }}
          </For>
        </Section>

        <Show
          when={agent().builtin}
          fallback={
            <ResetSection
              id="agents.agent"
              action="delete"
              label="Delete this agent"
              description={
                isLast(props.api, agent())
                  ? 'Turn on another agent first. The menu needs at least one.'
                  : "Removes the agent and everything you set here. You can't undo this."
              }
              disabled={isLast(props.api, agent())}
              ariaLabel={`Hold to delete ${agent().name}`}
              onConfirm={() => props.onDelete()}
            />
          }
        >
          <ResetSection
            id="agents.agent"
            label="Reset this agent"
            description="Puts everything here back to how it came with Usagii."
            ariaLabel={`Hold to reset ${agent().name}`}
            onConfirm={() => props.api.reset(props.agent.id)}
          />
        </Show>
      </div>
    </div>
  );
}
