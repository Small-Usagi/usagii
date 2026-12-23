/** One subagent role's page: what it is, its model, how it works, its tools and its hooks. */
import type { JSX } from '@solidjs/web';
import {
  AGENT_HOOK_MAX_RULES,
  type AgentHookAction,
  type AgentHookEvent,
  SUBAGENT_COLOR_IDS,
  SUBAGENT_ICON_IDS,
  SUBAGENT_MAX_DESCRIPTION_CHARS,
  SUBAGENT_MAX_FALLBACK_MODELS,
  SUBAGENT_MAX_INSTRUCTIONS_CHARS,
  type SubagentWorkspaceMode,
} from '@usagii/shared';
import { createSignal, createStore, For, Show, untrack } from 'solid-js';
import { Button, SegmentedControl, Select, Switch, Textarea } from '../../components/primitives';
import { HarnessLogo } from '../../lib/HarnessLogo';
import { IconButton, NumberStepper } from '../../primitives/controls';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  ChevronDown,
  Clock,
  Cpu,
  FileText,
  Filter,
  FolderTree,
  Layers,
  ListChecks,
  Lock,
  Palette,
  Pencil,
  Plus,
  Power,
  QuoteChat,
  RefreshCw,
  Terminal,
  Wrench,
  X,
  Zap,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { ReorderList } from '../../primitives/reorder/ReorderList';
import { AnchorTabs } from './AnchorTabs';
import { firstHarnessModel, HarnessModelField, harnessModelLabel } from './HarnessModelField';
import type { HarnessMockApi } from './harness-mock';
import { FieldRow, nameError } from './ProviderForms';
import { ResetSection } from './ResetSection';
import { ROLE_GLYPHS, RoleTile } from './RoleTile';
import { RoleTools, type Tool } from './RoleTools';
import { type RowGlyph, rowIcon } from './row-icon';
import type { Looks, MockRole, RoleHook, SubagentMockApi } from './subagent-mock';

const TABS = [
  { id: 'about', label: 'About' },
  { id: 'model', label: 'Model' },
  { id: 'work', label: 'How it works' },
  { id: 'tools', label: 'Tools' },
  { id: 'hooks', label: 'Hooks' },
] as const;
export const sectionId = (id: string) => `ura-set-role-${id}`;

const WORKSPACES: {
  value: SubagentWorkspaceMode;
  label: string;
  description: string;
}[] = [
  {
    value: 'read_only',
    label: 'Read-only',
    description:
      "Can't edit files or run commands, except tests and type checks if you allow them.",
  },
  {
    value: 'worktree',
    label: 'Own worktree',
    description: 'Changes files in its own copy of the repo, away from yours.',
  },
  {
    value: 'inherit',
    label: 'Same folder as chat',
    description: 'Changes files right where the chat is working.',
  },
];

const EVENTS: { value: AgentHookEvent; label: string }[] = [
  { value: 'onBeforeToolCall', label: 'Before a tool runs' },
  { value: 'onFileMutated', label: 'After a file changes' },
  { value: 'onTurnCompleted', label: 'When it finishes' },
];
const ACTIONS: { value: AgentHookAction; label: string; description: string; glyph: RowGlyph }[] = [
  {
    value: 'command',
    label: 'Check',
    description: 'Runs a command. If it fails, the step fails too.',
    glyph: ListChecks,
  },
  {
    value: 'auto-fix',
    label: 'Fix',
    description: 'Runs a command and carries on, whatever the result.',
    glyph: Wrench,
  },
  {
    value: 'block',
    label: 'Block',
    description: 'Stops it from happening, or fails the step if it already did.',
    glyph: Lock,
  },
];

export function RoleEditor(props: {
  readonly api: SubagentMockApi;
  readonly harnesses: HarnessMockApi;
  readonly servers: readonly Tool[];
  readonly role: MockRole;
  readonly onDelete: () => void;
}) {
  const role = () => props.role;
  const edit = (change: (draft: MockRole) => void) => props.api.edit(props.role.id, change);
  const workspace = () => WORKSPACES.find((entry) => entry.value === role().workspace);
  const addBackup = () =>
    edit((draft) => {
      draft.backups.push({ id: crypto.randomUUID(), model: firstHarnessModel(props.harnesses) });
    });
  const backupModel = (id: string) => role().backups.find((entry) => entry.id === id)?.model ?? '';

  return (
    <div class="ura-set-appearance ura-set-page-in">
      <AnchorTabs ariaLabel="Role sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <Section id="about" title="About">
          <PropertyRow
            label="Use this role"
            description={`When off, the main agent can't pick it and /spawn:${role().id} is hidden.`}
            settingId="subagents.role.enabled"
            leading={rowIcon(Power)}
          >
            <Switch
              ariaLabel="Use this role"
              checked={role().on}
              onChange={(on) =>
                edit((draft) => {
                  draft.on = on;
                })
              }
            />
          </PropertyRow>
          {/* Keyed: a reset throws away half-typed text. */}
          <Show when={`r${role().revision}`} keyed>
            <FieldRow
              label="Name"
              description="What you'll see in chats and in the list."
              settingId="subagents.role.name"
              glyph={Pencil}
              value={role().name}
              validate={nameError}
              onSave={(name) =>
                edit((draft) => {
                  draft.name = name;
                })
              }
            />
          </Show>
          <LooksRow role={role()} edit={edit} />
          <PropertyRow
            label="Description"
            description="The main agent reads this to decide when to use the role."
            settingId="subagents.role.description"
            leading={rowIcon(QuoteChat)}
          >
            {null}
          </PropertyRow>
          <div class="ura-set-repo-body ura-subagent-desc-textarea">
            <Textarea
              label="Description"
              hideLabel
              placeholder="Finds where things are defined and explains how they fit together."
              maxLength={SUBAGENT_MAX_DESCRIPTION_CHARS}
              showCountFrom={200}
              value={role().description}
              onInput={(description) =>
                edit((draft) => {
                  draft.description = description;
                })
              }
            />
          </div>
        </Section>

        <Section id="model" title="Model">
          <ModelChoice
            role={role()}
            edit={edit}
            harnesses={props.harnesses}
            sameLabel="Same as chat"
            sameDescription="Runs on the chat's harness, with that harness's default model."
            ownDescription="Always runs on the model below."
          />
          <PropertyRow
            label="Backup models"
            description={
              role().backups.length >= SUBAGENT_MAX_FALLBACK_MODELS
                ? `Tried in this order when the model can't start. ${SUBAGENT_MAX_FALLBACK_MODELS} is the most you can have.`
                : "Tried in order when the model can't start."
            }
            settingId="subagents.role.backups"
            leading={rowIcon(Layers)}
          >
            <Button
              variant="secondary"
              disabled={role().backups.length >= SUBAGENT_MAX_FALLBACK_MODELS}
              leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              onClick={addBackup}
            >
              Add
            </Button>
          </PropertyRow>
          <Collapse open={role().backups.length > 0} fade>
            <div class="ura-set-repo-body">
              <ReorderList<string>
                items={role().backups.map((entry) => entry.id)}
                getId={(id) => id}
                showMoveButtons={false}
                itemClass="ura-subagent-fallback-row"
                ariaLabel="Backup models"
                dragHandleLabel={(_id, index) =>
                  `Move backup ${index + 1}. Use the up and down arrow keys.`
                }
                onReorder={(ids) =>
                  edit((draft) => {
                    draft.backups = ids.flatMap(
                      (id) => draft.backups.find((entry) => entry.id === id) ?? [],
                    );
                  })
                }
                renderItem={(id) => (
                  <div class="flex-1 min-w-0">
                    <HarnessModelField
                      surface="row"
                      harnesses={props.harnesses}
                      value={backupModel(id)}
                      onChange={(model) =>
                        edit((draft) => {
                          const entry = draft.backups.find((backup) => backup.id === id);
                          if (entry) entry.model = model;
                        })
                      }
                    />
                  </div>
                )}
                trailing={(id, context) => (
                  <IconButton
                    size="sm"
                    ariaLabel={`Remove backup ${context.index() + 1}`}
                    dataTooltip="Remove"
                    icon={<X class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                    onClick={() =>
                      edit((draft) => {
                        draft.backups = draft.backups.filter((entry) => entry.id !== id);
                      })
                    }
                  />
                )}
              />
            </div>
          </Collapse>
        </Section>

        <Section id="work" title="How it works">
          <PropertyRow
            label="Works in"
            description={workspace()?.description}
            settingId="subagents.role.workspace"
            leading={rowIcon(FolderTree)}
          >
            <Select
              label="Works in"
              hideLabel
              value={role().workspace}
              options={WORKSPACES.map(({ value, label }) => ({ value, label }))}
              onChange={(next) =>
                edit((draft) => {
                  draft.workspace = next;
                })
              }
            />
          </PropertyRow>
          <PropertyRow
            label="Step limit"
            description="How many turns it gets before it has to wrap up."
            settingId="subagents.role.maxTurns"
            leading={rowIcon(RefreshCw)}
          >
            <NumberStepper
              ariaLabel="Step limit"
              value={role().steps}
              min={1}
              max={100}
              onChange={(steps) =>
                edit((draft) => {
                  draft.steps = steps;
                })
              }
            />
          </PropertyRow>
          <PropertyRow
            label="Instructions"
            description="Its own AGENTS.md. It reads this before every task."
            settingId="subagents.role.instructions"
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
              placeholder={'- Keep answers short.\n- Name the files you looked at.'}
              maxLength={SUBAGENT_MAX_INSTRUCTIONS_CHARS}
              showCountFrom={SUBAGENT_MAX_INSTRUCTIONS_CHARS - 1000}
              value={role().instructions}
              onInput={(instructions) =>
                edit((draft) => {
                  draft.instructions = instructions;
                })
              }
            />
          </div>
        </Section>

        <RoleTools
          servers={props.servers}
          role={role()}
          readOnly={role().workspace === 'read_only'}
          note="No role can start other subagents."
          edit={edit}
        />
        <HooksSection role={role()} edit={edit} />

        <Show
          when={role().builtin}
          fallback={
            <ResetSection
              id="subagents.role"
              label="Delete this role"
              description="Removes the role and everything you set here. You can't undo this."
              action="delete"
              ariaLabel={`Hold to delete ${role().name}`}
              onConfirm={() => props.onDelete()}
            />
          }
        >
          <ResetSection
            id="subagents.role"
            label="Reset this role"
            description="Puts everything here back to how it came with Usagii."
            ariaLabel={`Hold to reset ${role().name}`}
            onConfirm={() => props.api.reset(props.role.id)}
          />
        </Show>
      </div>
    </div>
  );
}

export function Section(props: {
  readonly id: string;
  readonly title: string;
  readonly children: JSX.Element;
}) {
  const heading = () => `ura-set-h-role-${props.id}`;
  return (
    <section id={sectionId(props.id)} class="ura-set-section" aria-labelledby={heading()}>
      <h3 id={heading()} class="ura-set-section-title">
        {props.title}
      </h3>
      <PropertyGroup label={props.title}>{props.children}</PropertyGroup>
    </section>
  );
}

interface ModelPick {
  sameModel: boolean;
  model: string;
}

/** Leave the model to the chat, or pick one with the composer's own picker. */
export function ModelChoice(props: {
  readonly role: ModelPick;
  readonly edit: (change: (draft: ModelPick) => void) => void;
  readonly harnesses: HarnessMockApi;
  readonly sameLabel: string;
  readonly sameDescription: string;
  readonly ownDescription: string;
}) {
  return (
    <>
      <PropertyRow
        label="Model"
        description={props.role.sameModel ? props.sameDescription : props.ownDescription}
        settingId="subagents.role.model"
        leading={rowIcon(Cpu)}
      >
        <SegmentedControl<'chat' | 'own'>
          ariaLabel="Model"
          value={props.role.sameModel ? 'chat' : 'own'}
          options={[
            { value: 'chat', label: props.sameLabel },
            { value: 'own', label: 'Choose' },
          ]}
          onChange={(mode) =>
            props.edit((draft) => {
              draft.sameModel = mode === 'chat';
              if (draft.model === '') draft.model = firstHarnessModel(props.harnesses);
            })
          }
        />
      </PropertyRow>
      <Collapse open={!props.role.sameModel} fade class="ura-set-allo-options">
        <PropertyRow
          label="Runs on"
          description="Harness, model and reasoning level."
          settingId="subagents.role.model.pick"
        >
          <HarnessModelField
            harnesses={props.harnesses}
            value={props.role.model || firstHarnessModel(props.harnesses)}
            onChange={(model) =>
              props.edit((draft) => {
                draft.model = model;
              })
            }
          />
        </PropertyRow>
      </Collapse>
    </>
  );
}

/** What a list row says about its model. */
export function RoleModelNote(props: {
  readonly role: ModelPick;
  readonly harnesses: HarnessMockApi;
  /** Shown while the model is left to the chat. */
  readonly same: string;
}) {
  const label = () => harnessModelLabel(props.harnesses, props.role.model);
  return (
    <span class="ura-set-role-model">
      <Show when={!props.role.sameModel} fallback={props.same}>
        <Show when={label()} fallback={<span class="ura-set-error-text">Model not available</span>}>
          {(text) => (
            <>
              <HarnessLogo harnessId={props.role.model.split('|')[0] ?? ''} compact />
              {text().replace('Default model, ', '')}
            </>
          )}
        </Show>
      </Show>
    </span>
  );
}

type Edit = (change: (draft: MockRole) => void) => void;

export function LooksRow(props: {
  readonly role: Looks;
  readonly edit: (change: (draft: Looks) => void) => void;
  readonly description?: string;
}) {
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  return (
    <PropertyRow
      label="Icon and color"
      description={props.description ?? 'How you tell it apart in chats.'}
      settingId="subagents.role.looks"
      leading={rowIcon(Palette)}
    >
      <button
        ref={setAnchor}
        type="button"
        class="ura-subagent-appearance-field-btn"
        aria-label="Icon and color"
        aria-haspopup="dialog"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen(!open())}
      >
        <span
          class="ura-role-tint ura-subagent-appearance-preview-tile"
          data-role-color={props.role.color}
          aria-hidden="true"
        >
          <RoleTile icon={props.role.icon} color={props.role.color} />
        </span>
        <span class="ura-subagent-appearance-color-name">{props.role.color}</span>
        <ChevronDown
          class="ura-cmp-field-chevron stroke-icon"
          data-open={open() ? 'true' : undefined}
          aria-hidden="true"
        />
      </button>
      <GlassPopover
        open={open()}
        onClose={() => setOpen(false)}
        anchorEl={anchor}
        placement="down"
        align="end"
        role="dialog"
        ariaLabel="Icon and color"
        class="ura-subagent-appearance-pop"
      >
        <div class="ura-subagent-appearance-body">
          <fieldset class="ura-subagent-swatch-row border-0 p-0 m-0" aria-label="Color">
            <For each={SUBAGENT_COLOR_IDS}>
              {(color) => (
                <button
                  type="button"
                  class="ura-role-tint ura-subagent-swatch"
                  aria-label={color}
                  aria-pressed={props.role.color === color ? 'true' : 'false'}
                  data-role-color={color}
                  onClick={() =>
                    props.edit((draft) => {
                      draft.color = color;
                    })
                  }
                />
              )}
            </For>
          </fieldset>
          <fieldset class="ura-subagent-icon-grid border-0 p-0 m-0" aria-label="Icon">
            <For each={SUBAGENT_ICON_IDS}>
              {(icon) => {
                const Glyph = ROLE_GLYPHS[icon];
                return (
                  <button
                    type="button"
                    class="ura-role-tint ura-subagent-icon-choice"
                    aria-label={icon}
                    aria-pressed={props.role.icon === icon ? 'true' : 'false'}
                    data-role-color={props.role.color}
                    onClick={() =>
                      props.edit((draft) => {
                        draft.icon = icon;
                      })
                    }
                  >
                    <Glyph class="stroke-icon w-4 h-4" aria-hidden="true" />
                  </button>
                );
              }}
            </For>
          </fieldset>
        </div>
      </GlassPopover>
    </PropertyRow>
  );
}

const newHook = (): RoleHook => ({
  id: crypto.randomUUID(),
  event: 'onFileMutated',
  action: 'command',
  matcher: '',
  command: '',
  seconds: 30,
});

function HooksSection(props: { readonly role: MockRole; readonly edit: Edit }) {
  const [form, setForm] = createSignal<RoleHook>();
  const actionOf = (hook: RoleHook) =>
    ACTIONS.find((entry) => entry.value === hook.action) ?? ACTIONS[0];
  const openForm = (hook: RoleHook) => {
    setForm(hook);
    // Hooks is the last section, so the form would open below the visible part.
    requestAnimationFrame(() =>
      document.querySelector('.ura-set-hook-form')?.scrollIntoView({ block: 'nearest' }),
    );
  };
  const saved = (id: string) => props.role.hooks.some((hook) => hook.id === id);
  const full = () => props.role.hooks.length >= AGENT_HOOK_MAX_RULES;
  return (
    <section id={sectionId('hooks')} class="ura-set-section" aria-labelledby="ura-set-h-role-hooks">
      <div class="ura-set-section-head">
        <h3 id="ura-set-h-role-hooks" class="ura-set-section-title">
          Hooks
        </h3>
        <p class="ura-set-section-note">
          Things Usagii does by itself while the role works, in this order.
        </p>
      </div>
      <Show when={props.role.hooks.length > 0 || form() === undefined}>
        <PropertyGroup label="Hooks">
          <For each={props.role.hooks} keyed={(hook) => hook.id}>
            {(hook) => (
              <PropertyRow
                label={EVENTS.find((entry) => entry.value === hook().event)?.label}
                description={
                  <span class="ura-set-status-line">
                    <span>{actionOf(hook())?.label}</span>
                    <Show when={hook().action !== 'block'}>
                      <code>{hook().command}</code>
                    </Show>
                    <Show when={hook().matcher}>
                      <span>
                        only for <code>{hook().matcher}</code>
                      </span>
                    </Show>
                  </span>
                }
                leading={rowIcon(actionOf(hook())?.glyph ?? Zap)}
              >
                <IconButton
                  ariaLabel="Edit hook"
                  dataTooltip="Edit"
                  icon={<Pencil class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => openForm({ ...hook() })}
                />
                <IconButton
                  ariaLabel="Remove hook"
                  dataTooltip="Remove"
                  icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => {
                    const { id } = hook();
                    if (form()?.id === id) setForm(undefined);
                    props.edit((draft) => {
                      draft.hooks = draft.hooks.filter((entry) => entry.id !== id);
                    });
                  }}
                />
              </PropertyRow>
            )}
          </For>
          <DashedAddButton
            label="Add hook"
            empty={props.role.hooks.length === 0}
            emptyTitle="No hooks yet."
            emptyDescription="Add one to run a command or block something while this role works."
            hidden={form() !== undefined || full()}
            onClick={() => openForm(newHook())}
          />
        </PropertyGroup>
      </Show>
      <Show when={form()} keyed>
        {(hook) => (
          <HookForm
            hook={hook}
            isNew={!saved(hook.id)}
            onCancel={() => setForm(undefined)}
            onSave={(next) => {
              props.edit((draft) => {
                const index = draft.hooks.findIndex((entry) => entry.id === next.id);
                if (index < 0) draft.hooks.push(next);
                else draft.hooks[index] = next;
              });
              setForm(undefined);
            }}
          />
        )}
      </Show>
    </section>
  );
}

function HookForm(props: {
  readonly hook: RoleHook;
  readonly isNew: boolean;
  readonly onCancel: () => void;
  readonly onSave: (hook: RoleHook) => void;
}) {
  const [draft, setDraft] = createStore<RoleHook>(untrack(() => ({ ...props.hook })));
  const [tried, setTried] = createSignal(false);
  const needsCommand = () => draft.action !== 'block';
  const missing = () => needsCommand() && draft.command === '';
  const put = <K extends keyof Omit<RoleHook, 'id'>>(key: K, value: RoleHook[K]) =>
    setDraft((next) => {
      next[key] = value;
    });
  return (
    <div class="ura-set-hook-form ura-set-page-in">
      <PropertyGroup label={props.isNew ? 'New hook' : 'Edit hook'}>
        <PropertyRow label="When" description="The moment this happens." leading={rowIcon(Zap)}>
          <Select
            label="When"
            hideLabel
            value={draft.event}
            options={EVENTS}
            onChange={(event) => put('event', event)}
          />
        </PropertyRow>
        <Show when={draft.event !== 'onTurnCompleted'}>
          <FieldRow
            label="Only for"
            description={
              draft.event === 'onFileMutated'
                ? 'Files it applies to. Leave empty for all of them.'
                : 'Tools it applies to. Leave empty for all of them.'
            }
            settingId="subagents.hook.matcher"
            glyph={Filter}
            monospace
            value={untrack(() => draft.matcher)}
            placeholder={draft.event === 'onFileMutated' ? 'src/**' : 'run_*'}
            onSave={() => {}}
            onDraft={(matcher) => put('matcher', matcher)}
          />
        </Show>
        <PropertyRow
          label="Do"
          description={ACTIONS.find((entry) => entry.value === draft.action)?.description}
          leading={rowIcon(Wrench)}
        >
          <SegmentedControl
            ariaLabel="Do"
            value={draft.action}
            options={ACTIONS.map(({ value, label }) => ({ value, label }))}
            onChange={(action) => put('action', action)}
          />
        </PropertyRow>
        <Show when={needsCommand()}>
          <FieldRow
            label="Command"
            description="Runs in the folder the role works in."
            settingId="subagents.hook.command"
            glyph={Terminal}
            monospace
            value={untrack(() => draft.command)}
            placeholder="bun test"
            error={tried() && missing() ? 'Enter a command to run.' : undefined}
            onSave={() => {}}
            onDraft={(command) => put('command', command)}
          />
          <PropertyRow
            label="Time limit"
            description="A command that takes longer counts as failed."
            leading={rowIcon(Clock)}
          >
            <NumberStepper
              ariaLabel="Time limit"
              value={draft.seconds}
              min={1}
              max={600}
              step={5}
              unit="s"
              onChange={(seconds) => put('seconds', seconds)}
            />
          </PropertyRow>
        </Show>
      </PropertyGroup>
      <div class="ura-set-hook-actions">
        <Button variant="ghost" onClick={() => props.onCancel()}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            setTried(true);
            if (missing()) return;
            props.onSave({
              ...draft,
              // Parts the chosen event or action does not use.
              matcher: draft.event === 'onTurnCompleted' ? '' : draft.matcher,
              command: needsCommand() ? draft.command : '',
            });
          }}
        >
          {props.isNew ? 'Add hook' : 'Save'}
        </Button>
      </div>
    </div>
  );
}
