/** Tool rules of a subagent role or an agent: what tools do by default, then only the ones that differ, added from a searchable menu. */
import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import {
  ANY_SERVER_TOOL,
  type SubagentProfile,
  type SubagentToolPolicy,
  USAGII_CANONICAL_TOOL_IDS,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { IconButton } from '../../../primitives/controls';
import { DashedAddButton } from '../../../primitives/controls/DashedAddButton';
import { Select } from '../../../primitives/controls/Select';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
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
  Plug,
  Search,
  Terminal,
  Wrench,
  X,
} from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { type RowGlyph, rowIcon } from '../shared/SettingsRows';

const POLICIES: readonly { value: SubagentToolPolicy; labelKey: CatalogKey }[] = [
  { value: 'inherit', labelKey: 'subagentsPage.policy.inherit' },
  { value: 'allow', labelKey: 'subagentsPage.policy.allow' },
  { value: 'ask', labelKey: 'subagentsPage.policy.ask' },
  { value: 'deny', labelKey: 'subagentsPage.policy.deny' },
];

interface ToolInfo {
  readonly id: string;
  readonly glyph: RowGlyph;
  readonly group: 'reading' | 'changing' | 'running' | 'servers';
  /** For tools that are not Usagii's own. */
  readonly name?: string;
}

const TOOL_INFO: readonly ToolInfo[] = [
  { id: 'read_file', glyph: FileText, group: 'reading' },
  { id: 'list_files', glyph: Folder, group: 'reading' },
  { id: 'grep_search', glyph: Search, group: 'reading' },
  { id: 'ast_outline', glyph: Code, group: 'reading' },
  { id: 'git_diff', glyph: GitPullRequest, group: 'reading' },
  { id: 'git_log', glyph: History, group: 'reading' },
  { id: 'web_fetch', glyph: Globe, group: 'reading' },
  { id: 'edit_file', glyph: Pencil, group: 'changing' },
  { id: 'write_file', glyph: PenLine, group: 'changing' },
  { id: 'run_tests', glyph: FlaskConical, group: 'running' },
  { id: 'typecheck', glyph: ListChecks, group: 'running' },
  { id: 'run_command', glyph: Terminal, group: 'running' },
];
const GROUPS = ['reading', 'changing', 'running', 'servers'] as const;
const TOOL_BY_ID = new Map(TOOL_INFO.map((tool) => [tool.id, tool]));
const CANONICAL = new Set<string>(USAGII_CANONICAL_TOOL_IDS);
const CHANGING = new Set<string>(['write_file', 'edit_file', 'run_command']);

function restPolicyOf(
  policies: Record<string, SubagentToolPolicy> | undefined,
): SubagentToolPolicy {
  const map = policies ?? {};
  if (!USAGII_CANONICAL_TOOL_IDS.every((id) => map[id] !== undefined)) return 'inherit';
  const counts: Record<SubagentToolPolicy, number> = { inherit: 0, allow: 0, ask: 0, deny: 0 };
  for (const id of USAGII_CANONICAL_TOOL_IDS) {
    const policy = map[id] ?? 'inherit';
    counts[policy] += 1;
  }
  const order: SubagentToolPolicy[] = ['deny', 'allow', 'ask', 'inherit'];
  return order.reduce((best, policy) => (counts[policy] > counts[best] ? policy : best), 'deny');
}

export function RoleTools(props: {
  readonly profile: Pick<SubagentProfile, 'toolPolicies' | 'workspaceMode'>;
  /** The user's MCP servers and integrations; the rule covers all tools of one. */
  readonly servers?: readonly { readonly id: string; readonly name: string }[];
  readonly note?: string;
  readonly patch: (change: { toolPolicies: Record<string, SubagentToolPolicy> }) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const readOnly = (): boolean => props.profile.workspaceMode === 'read_only';
  const policies = (): Record<string, SubagentToolPolicy> => ({ ...props.profile.toolPolicies });
  const rest = createMemo(() => restPolicyOf(policies()));
  const rules = createMemo(() => {
    const map = policies();
    const base = rest();
    return Object.keys(map).filter((id) => {
      const policy = map[id] ?? 'inherit';
      if (id === ANY_SERVER_TOOL) return false;
      if (CANONICAL.has(id)) return policy !== base;
      return policy !== base || !CANONICAL.has(id);
    });
  });
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  const [field, setField] = createSignal<HTMLInputElement>();
  createEffect(
    () => open(),
    (isOpen) => {
      if (!isOpen) return;
      requestAnimationFrame(() => field()?.focus({ preventScroll: true }));
    },
  );
  const blocked = (id: string): boolean => readOnly() && CHANGING.has(id);
  const servers = createMemo<readonly ToolInfo[]>(() =>
    (props.servers ?? []).map(({ id, name }) => ({ id, name, glyph: Plug, group: 'servers' })),
  );
  const known = (id: string): ToolInfo | undefined =>
    TOOL_BY_ID.get(id) ?? servers().find((server) => server.id === id);
  const nameOf = (tool: ToolInfo): string =>
    tool.name ?? t(`subagentsPage.tool.${tool.id}` as CatalogKey);
  const labelOf = (id: string): string => {
    const tool = known(id);
    return tool ? nameOf(tool) : id;
  };
  const setRule = (id: string, policy: SubagentToolPolicy): void => {
    const next = policies();
    next[id] = policy;
    props.patch({ toolPolicies: next });
  };
  const removeRule = (id: string): void => {
    const next = policies();
    if (CANONICAL.has(id)) {
      if (rest() === 'inherit') delete next[id];
      else next[id] = rest();
    } else {
      delete next[id];
    }
    props.patch({ toolPolicies: next });
  };
  const setRest = (policy: SubagentToolPolicy): void => {
    const next = policies();
    for (const id of USAGII_CANONICAL_TOOL_IDS) {
      if (policy === 'inherit') delete next[id];
      else next[id] = policy;
    }
    // Servers without their own rule follow too, where they can be named at all.
    if (props.servers && policy !== 'inherit') next[ANY_SERVER_TOOL] = policy;
    else delete next[ANY_SERVER_TOOL];
    props.patch({ toolPolicies: next });
  };
  const add = (id: string): void => {
    let policy: SubagentToolPolicy;
    if (rest() === 'allow') policy = 'deny';
    else if (rest() === 'inherit')
      policy = TOOL_BY_ID.get(id)?.group === 'reading' ? 'allow' : 'ask';
    else policy = 'allow';
    setRule(id, policy);
    setOpen(false);
    setQuery('');
  };
  const matches = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return GROUPS.map((group) => ({
      group,
      tools: [...TOOL_INFO, ...servers()].filter(
        (entry) =>
          entry.group === group &&
          !rules().includes(entry.id) &&
          (entry.id.includes(needle) || nameOf(entry).toLowerCase().includes(needle)),
      ),
    })).filter((entry) => entry.tools.length > 0);
  });
  /** What was typed, when it can only be the name of a tool Usagii doesn't know. */
  const custom = createMemo(() => {
    const name = query().trim();
    return /^[\w.:*/~-]+$/.test(name) && !known(name) && !rules().includes(name) ? name : '';
  });
  /** What the arrow keys step through: the tools that can be added, then the typed name. */
  const choices = createMemo(() => [
    ...matches().flatMap((entry) =>
      entry.tools.filter((tool) => !blocked(tool.id)).map((tool) => tool.id),
    ),
    ...(custom() ? [custom()] : []),
  ]);
  const [marked, setMarked] = createSignal('');
  /** The highlighted row; the first one until the arrows or the mouse move it. */
  const active = (): string | undefined => (choices().includes(marked()) ? marked() : choices()[0]);
  const step = (by: number): void => {
    const all = choices();
    if (all.length === 0) return;
    const next = all[(all.indexOf(active() ?? '') + by + all.length) % all.length] ?? '';
    setMarked(next);
    document.getElementById(optionId(next))?.scrollIntoView({ block: 'nearest' });
  };
  const restInfo = (): string => t(`subagentsPage.tools.rest.${rest()}.info` as CatalogKey);
  return (
    <section id="ura-set-role-tools" class="ura-set-section" aria-labelledby="ura-set-h-role-tools">
      <div class="ura-set-section-head">
        <h3 id="ura-set-h-role-tools" class="ura-set-section-title">
          {t('subagentsPage.tools.title')}
        </h3>
        <p class="ura-set-section-note">{props.note ?? t('subagentsPage.tools.note')}</p>
      </div>
      <PropertyGroup label={t('subagentsPage.tools.title')}>
        <PropertyRow
          label={t('subagentsPage.tools.rest.label')}
          description={`${restInfo()}${
            readOnly() && rest() !== 'deny' ? t('subagentsPage.tools.readOnlyNote') : ''
          }`}
          settingId="subagents.role.tools.rest"
          leading={rowIcon(Wrench)}
        >
          <span class="ura-set-tool-policy" data-lone={rules().length > 0 ? 'true' : undefined}>
            <Select<SubagentToolPolicy>
              label={t('subagentsPage.tools.restAria')}
              hideLabel
              value={rest()}
              options={POLICIES.map((entry) => ({ value: entry.value, label: t(entry.labelKey) }))}
              onChange={(policy) => setRest(policy)}
            />
          </span>
        </PropertyRow>
        <For each={rules()}>
          {(id) => {
            const label = (): string => labelOf(id);
            const isBlocked = (): boolean => blocked(id);
            return (
              <PropertyRow
                label={label()}
                description={
                  isBlocked() ? (
                    t('subagentsPage.tools.blockedNote')
                  ) : TOOL_BY_ID.has(id) ? (
                    <code>{id}</code>
                  ) : known(id) ? (
                    t('subagentsPage.tools.serverNote')
                  ) : (
                    t('subagentsPage.tools.customNote')
                  )
                }
                leading={rowIcon(known(id)?.glyph ?? Wrench)}
              >
                <span class="ura-set-tool-policy">
                  <Select<SubagentToolPolicy>
                    label={label()}
                    hideLabel
                    value={isBlocked() ? 'deny' : (policies()[id] ?? 'inherit')}
                    disabled={isBlocked()}
                    options={POLICIES.map((entry) => ({
                      value: entry.value,
                      label: t(entry.labelKey),
                    }))}
                    onChange={(policy) => setRule(id, policy)}
                  />
                </span>
                <IconButton
                  ariaLabel={t('subagentsPage.tools.remove', { name: label() })}
                  dataTooltip={t('subagentsPage.tools.removeTip')}
                  icon={<X class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => removeRule(id)}
                />
              </PropertyRow>
            );
          }}
        </For>
        <DashedAddButton
          ref={setAnchor}
          label={t('subagentsPage.tools.add')}
          empty={rules().length === 0}
          emptyTitle={t('subagentsPage.tools.empty')}
          emptyDescription={t('subagentsPage.tools.emptyInfo')}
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
        ariaLabel={t('subagentsPage.tools.menuTitle')}
        class="ura-set-tool-menu"
      >
        <div class="ura-select-search">
          <Search class="ura-select-search-icon stroke-icon" aria-hidden="true" />
          <input
            ref={setField}
            type="search"
            class="ura-select-search-input"
            placeholder={t('subagentsPage.tools.search')}
            aria-label={t('subagentsPage.tools.search')}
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
              const picked = active();
              if (event.key === 'ArrowDown') step(1);
              else if (event.key === 'ArrowUp') step(-1);
              else if (event.key === 'Enter' && picked) add(picked);
              else return;
              event.preventDefault();
            }}
          />
        </div>
        <div
          id="ura-set-tool-menu-list"
          role="listbox"
          aria-label={t('subagentsPage.tools.listLabel')}
          class="ura-select-search-list scrollbar-ura smart-scroll"
        >
          <For each={matches()}>
            {(entry) => (
              <>
                <span class="ura-set-tool-menu-label" aria-hidden="true">
                  {t(`subagentsPage.tools.group.${entry.group}`)}
                </span>
                <For each={entry.tools}>
                  {(tool) => (
                    <ToolOption
                      id={tool.id}
                      glyph={tool.glyph}
                      active={active() === tool.id}
                      disabled={blocked(tool.id)}
                      onMark={() => setMarked(tool.id)}
                      onPick={() => add(tool.id)}
                    >
                      {nameOf(tool)}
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
                  {t('subagentsPage.tools.unknownGroup')}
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
                ? t('subagentsPage.tools.already')
                : t('subagentsPage.tools.noMatch')}
            </p>
          </Show>
        </div>
        <Show when={query().trim() === ''}>
          <p class="ura-set-tool-menu-hint">{t('subagentsPage.tools.hint')}</p>
        </Show>
      </GlassPopover>
    </section>
  );
}

const optionId = (id: string): string => `ura-set-tool-option-${id}`;

function ToolOption(props: {
  readonly id: string;
  readonly glyph: RowGlyph;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly onMark: () => void;
  readonly onPick: () => void;
  readonly children: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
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
        <span class="ura-set-tool-option-note">{t('subagentsPage.tools.offReadOnly')}</span>
      </Show>
    </button>
  );
}
