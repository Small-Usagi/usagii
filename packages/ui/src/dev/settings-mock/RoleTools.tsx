/** A role's tool rules: what tools do by default, then only the ones that differ, added from a searchable menu. */

import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import type { SubagentToolPolicy } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Select } from '../../components/primitives';
import { IconButton } from '../../primitives/controls';
import { DashedAddButton } from '../../primitives/controls/DashedAddButton';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Code,
  FileText,
  FlaskConical,
  Folder,
  GitPullRequest,
  Globe,
  History,
  ListChecks,
  Pencil,
  PenLine,
  Search,
  Terminal,
  Wrench,
  X,
} from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { type RowGlyph, rowIcon } from './row-icon';
import { CHANGING_TOOLS } from './subagent-mock';

export interface ToolRules {
  /** For every tool without a rule of its own. */
  rest: SubagentToolPolicy;
  /** Only the tools that differ from `rest`. */
  tools: Record<string, SubagentToolPolicy>;
}

const POLICIES: { value: SubagentToolPolicy; label: string }[] = [
  { value: 'inherit', label: 'Same as chat' },
  { value: 'allow', label: 'Allow' },
  { value: 'ask', label: 'Ask first' },
  { value: 'deny', label: 'Never' },
];

const REST_COPY: Record<SubagentToolPolicy, string> = {
  inherit: "They follow the chat's permissions.",
  allow: 'It can use them without asking.',
  ask: 'It has to ask you each time.',
  deny: "It can't use them, so list everything it needs below.",
};

export interface Tool {
  readonly id: string;
  readonly label: string;
  readonly glyph: RowGlyph;
}
const tool = (id: string, label: string, glyph: RowGlyph): Tool => ({ id, label, glyph });

const GROUPS: { label: string; tools: Tool[] }[] = [
  {
    label: 'Reading',
    tools: [
      tool('read_file', 'Read files', FileText),
      tool('list_files', 'List folders', Folder),
      tool('grep_search', 'Search in files', Search),
      tool('ast_outline', 'Outline code', Code),
      tool('git_diff', 'See Git changes', GitPullRequest),
      tool('git_log', 'See Git history', History),
      tool('web_fetch', 'Open web pages', Globe),
    ],
  },
  {
    label: 'Changing files',
    tools: [
      tool('edit_file', 'Edit files', Pencil),
      tool('write_file', 'Create or replace files', PenLine),
    ],
  },
  {
    label: 'Running things',
    tools: [
      tool('run_tests', 'Run tests', FlaskConical),
      tool('typecheck', 'Check types', ListChecks),
      tool('run_command', 'Run any command', Terminal),
    ],
  },
];
const KNOWN = new Map(GROUPS.flatMap((group) => group.tools.map((entry) => [entry.id, entry])));
const READING = new Set(GROUPS[0]?.tools.map((entry) => entry.id));

export function RoleTools(props: {
  readonly role: ToolRules;
  readonly readOnly: boolean;
  readonly note?: string;
  /** One entry per MCP server, standing for all its tools. */
  readonly servers: readonly Tool[];
  readonly edit: (change: (draft: ToolRules) => void) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  // Names, not entries, so changing a rule keeps its row.
  const rules = createMemo(() => Object.keys(props.role.tools));
  const blocked = (id: string) => props.readOnly && CHANGING_TOOLS.has(id);
  const matches = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return [...GROUPS, { label: 'Integrations and MCP servers', tools: props.servers }]
      .map((group) => ({
        label: group.label,
        tools: group.tools.filter(
          (entry) =>
            !rules().includes(entry.id) &&
            (entry.id.includes(needle) || entry.label.toLowerCase().includes(needle)),
        ),
      }))
      .filter((group) => group.tools.length > 0);
  });
  const known = (id: string) => KNOWN.get(id) ?? props.servers.find((server) => server.id === id);
  /** What was typed, when it can only be the name of a tool Usagii doesn't know. */
  const custom = createMemo(() => {
    const name = query().trim();
    return /^[\w.:*/-]+$/.test(name) && !known(name) && !rules().includes(name) ? name : '';
  });
  /** What the arrow keys step through: the tools that can be added, then the typed name. */
  const choices = createMemo(() => [
    ...matches().flatMap((group) =>
      group.tools.filter((entry) => !blocked(entry.id)).map((entry) => entry.id),
    ),
    ...(custom() ? [custom()] : []),
  ]);
  const [marked, setMarked] = createSignal('');
  /** The highlighted row; the first one until the arrows or the mouse move it. */
  const active = () => (choices().includes(marked()) ? marked() : choices()[0]);
  const step = (by: number) => {
    const all = choices();
    if (all.length === 0) return;
    const next = all[(all.indexOf(active() ?? '') + by + all.length) % all.length] ?? '';
    setMarked(next);
    document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' });
  };
  const [field, setField] = createSignal<HTMLInputElement>();
  createEffect(
    () => (open() ? field() : undefined),
    (input) => {
      if (!input) return undefined;
      const frame = requestAnimationFrame(() => input.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    },
  );

  /** A new rule starts as something other than the default, or it would do nothing. */
  const startingPolicy = (id: string): SubagentToolPolicy => {
    if (props.role.rest === 'allow') return 'deny';
    if (props.role.rest === 'inherit') return READING.has(id) ? 'allow' : 'ask';
    return 'allow';
  };
  const add = (id: string | undefined) => {
    if (!id) return;
    const policy = startingPolicy(id);
    props.edit((draft) => {
      draft.tools[id] = policy;
    });
    setOpen(false);
  };

  return (
    <section id="ura-set-role-tools" class="ura-set-section" aria-labelledby="ura-set-h-role-tools">
      <div class="ura-set-section-head">
        <h3 id="ura-set-h-role-tools" class="ura-set-section-title">
          Tools
        </h3>
        <Show when={props.note}>
          <p class="ura-set-section-note">{props.note}</p>
        </Show>
      </div>
      <PropertyGroup label="Tools">
        <PropertyRow
          label="Tools without a rule"
          description={`${REST_COPY[props.role.rest]}${
            props.readOnly && props.role.rest !== 'deny'
              ? " Editing files and running commands stay off, because it's read-only."
              : ''
          }`}
          settingId="subagents.role.tools.rest"
          leading={rowIcon(Wrench)}
        >
          <span class="ura-set-tool-policy" data-lone={rules().length > 0 ? 'true' : undefined}>
            <Select
              label="Tools without a rule"
              hideLabel
              value={props.role.rest}
              options={POLICIES}
              onChange={(rest) =>
                props.edit((draft) => {
                  draft.rest = rest;
                })
              }
            />
          </span>
        </PropertyRow>
        <For each={rules()}>
          {(id) => {
            const label = () => known(id)?.label ?? id;
            return (
              <PropertyRow
                label={label()}
                description={
                  blocked(id) ? (
                    'Has no effect, because editing and commands are off in read-only.'
                  ) : known(id) ? (
                    <code>{id}</code>
                  ) : (
                    'From a harness or an MCP server'
                  )
                }
                leading={rowIcon(known(id)?.glyph ?? Wrench)}
              >
                <span class="ura-set-tool-policy">
                  <Select
                    label={label()}
                    hideLabel
                    value={blocked(id) ? 'deny' : (props.role.tools[id] ?? 'inherit')}
                    options={POLICIES}
                    disabled={blocked(id)}
                    onChange={(policy) =>
                      props.edit((draft) => {
                        draft.tools[id] = policy;
                      })
                    }
                  />
                </span>
                <IconButton
                  ariaLabel={`Remove the rule for ${label()}`}
                  dataTooltip="Remove rule"
                  icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() =>
                    props.edit((draft) => {
                      delete draft.tools[id];
                    })
                  }
                />
              </PropertyRow>
            );
          }}
        </For>
        <DashedAddButton
          ref={setAnchor}
          label="Add tool rule"
          empty={rules().length === 0}
          emptyTitle="No tool rules yet."
          emptyDescription="Add one to treat a tool differently from the rest."
          onClick={() => {
            setQuery('');
            setMarked('');
            setOpen(!open());
          }}
        />
      </PropertyGroup>
      <GlassPopover
        open={open()}
        onClose={() => setOpen(false)}
        anchorEl={anchor}
        placement="up"
        align="start"
        role="dialog"
        ariaLabel="Add tool rule"
        class="ura-set-tool-menu"
      >
        <div class="ura-select-search">
          <Search class="ura-select-search-icon stroke-icon" aria-hidden="true" />
          <input
            ref={setField}
            type="search"
            class="ura-select-search-input"
            placeholder="Search tools or type a name"
            aria-label="Search tools or type a name"
            role="combobox"
            aria-expanded="true"
            aria-controls="ura-set-tool-menu-list"
            aria-activedescendant={active() ? optionId(active() ?? '') : undefined}
            autocomplete="off"
            spellcheck={false}
            value={query()}
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              setMarked('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') step(1);
              else if (event.key === 'ArrowUp') step(-1);
              else if (event.key === 'Enter') add(active());
              else return;
              event.preventDefault();
            }}
          />
        </div>
        <div
          id="ura-set-tool-menu-list"
          role="listbox"
          aria-label="Tools"
          class="ura-select-search-list scrollbar-ura smart-scroll"
        >
          <For each={matches()}>
            {(group) => (
              <>
                <span class="ura-set-tool-menu-label" aria-hidden="true">
                  {group.label}
                </span>
                <For each={group.tools}>
                  {(entry) => (
                    <ToolOption
                      id={entry.id}
                      glyph={entry.glyph}
                      active={active() === entry.id}
                      disabled={blocked(entry.id)}
                      onMark={() => setMarked(entry.id)}
                      onPick={() => add(entry.id)}
                    >
                      {entry.label}
                    </ToolOption>
                  )}
                </For>
              </>
            )}
          </For>
          <Show when={custom()}>
            {(name) => (
              <>
                <span class="ura-set-tool-menu-label" aria-hidden="true">
                  Harness or MCP tool
                </span>
                <ToolOption
                  id={name()}
                  glyph={Wrench}
                  active={active() === name()}
                  onMark={() => setMarked(name())}
                  onPick={() => add(name())}
                >
                  <code>{name()}</code>
                </ToolOption>
              </>
            )}
          </Show>
          <Show when={matches().length === 0 && !custom()}>
            <p class="ura-set-tool-menu-empty">
              {rules().includes(query().trim())
                ? 'This tool already has a rule.'
                : 'No tool found.'}
            </p>
          </Show>
        </div>
        <Show when={query().trim() === ''}>
          <p class="ura-set-tool-menu-hint">Not listed? Type the tool's exact name.</p>
        </Show>
      </GlassPopover>
    </section>
  );
}

const optionId = (id: string) => `ura-set-tool-option-${id}`;

function ToolOption(props: {
  readonly id: string;
  readonly glyph: RowGlyph;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly onMark: () => void;
  readonly onPick: () => void;
  readonly children: JSX.Element;
}) {
  return (
    <button
      id={optionId(props.id)}
      type="button"
      role="option"
      tabindex={-1}
      class="ura-set-tool-option"
      aria-selected={props.active ? 'true' : 'false'}
      disabled={props.disabled}
      onPointerMove={() => props.onMark()}
      onClick={() => props.onPick()}
    >
      <Dynamic component={props.glyph} class="stroke-icon w-4 h-4" aria-hidden="true" />
      <span class="ura-set-tool-option-name">{props.children}</span>
      <Show when={props.disabled}>
        <span class="ura-set-tool-option-note">Off in read-only</span>
      </Show>
    </button>
  );
}
