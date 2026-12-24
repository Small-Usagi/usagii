import type { JSX } from '@solidjs/web';
import type { QueuedFollowUpItem, ThreadListItem } from '@usagii/shared';
import { createSignal, For, Show } from 'solid-js';
import { ComposerAttachMenu } from '../../../components/chat/composer/ComposerAttachMenu';
import { ComposerPlanDock } from '../../../components/chat/composer/ComposerPlanDock';
import { PendingSteersList } from '../../../components/chat/timeline/PendingSteersList';
import { CommandPalette } from '../../../features/command-palette/CommandPalette';
import {
  applyArgumentDefaults,
  ComposerArgumentsBar,
  initialArgumentValues,
} from '../../../features/composer/ComposerArgumentsBar';
import { ComposerTriggerPopover } from '../../../features/composer/ComposerTriggerPopover';
import { QueuedFollowUpStrip } from '../../../features/composer/QueuedFollowUpStrip';
import type { HydratedPlanEntry } from '../../../lib/chat-session';
import { Button } from '../../../primitives';
import {
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandRoot,
} from '../../../primitives/command';
import type { MentionCandidate, MentionPrefix } from '../../../registries/mentionRegistry';
import type { SlashCommandArgumentSpec } from '../../../registries/slashCommandRegistry';
import type { ComponentDocEntry } from '../types';

/* Sample rows for each of the five composer triggers. */
const SAMPLE_CANDIDATES: Readonly<Record<MentionPrefix, readonly MentionCandidate[]>> = {
  '@': [
    {
      id: 'a-explore',
      prefix: '@',
      kind: 'agent',
      ref: '@explore',
      label: 'explore',
      detail: 'Read-only search',
    },
    {
      id: 'a-review',
      prefix: '@',
      kind: 'agent',
      ref: '@review',
      label: 'review',
      detail: 'Code review',
    },
    {
      id: 'h-codex',
      prefix: '@',
      kind: 'harness',
      ref: '@codex',
      label: 'codex',
      detail: 'Codex CLI',
    },
  ],
  '/': [
    {
      id: 'c-rewind',
      prefix: '/',
      kind: 'command',
      ref: '/rewind',
      label: 'rewind',
      detail: 'Undo the last turn',
    },
    {
      id: 'c-review',
      prefix: '/',
      kind: 'command',
      ref: '/review:pr',
      label: 'review:pr',
      detail: 'Custom command',
    },
  ],
  $: [
    {
      id: 's-tests',
      prefix: '$',
      kind: 'skill',
      ref: '$write-tests',
      label: 'write-tests',
      detail: 'Skill',
    },
    {
      id: 's-sig',
      prefix: '$',
      kind: 'snippet',
      ref: '$signature',
      label: 'signature',
      detail: 'Snippet',
    },
  ],
  '#': [
    {
      id: 't-login',
      prefix: '#',
      kind: 'thread',
      ref: '#thread:t1',
      label: 'fix-login-redirect',
      detail: '2h ago',
    },
    {
      id: 'p-web',
      prefix: '#',
      kind: 'project',
      ref: '#project',
      label: 'web',
      detail: 'Not available yet',
      disabled: true,
    },
  ],
  '!': [
    { id: 'w-file', prefix: '!', kind: 'file', ref: '!file:', label: 'Files', scope: true },
    { id: 'w-folder', prefix: '!', kind: 'folder', ref: '!folder:', label: 'Folders', scope: true },
    {
      id: 'w-diff',
      prefix: '!',
      kind: 'diff',
      ref: '!diff',
      label: 'Working tree diff',
      estimatedTokens: 1240,
    },
    {
      id: 'w-terminal',
      prefix: '!',
      kind: 'terminal',
      ref: '!terminal',
      label: 'Terminal output',
      estimatedTokens: 860,
    },
  ],
};

function TriggerPopoverDemo(): JSX.Element {
  let anchor: HTMLDivElement | undefined;
  const [prefix, setPrefix] = createSignal<MentionPrefix | null>(null);
  const [active, setActive] = createSignal(0);
  const [picked, setPicked] = createSignal<string>('');
  const candidates = (): readonly MentionCandidate[] => {
    const p = prefix();
    return p ? SAMPLE_CANDIDATES[p] : [];
  };
  const pick = (candidate: MentionCandidate): void => {
    setPicked(candidate.ref);
    setPrefix(null);
  };
  /* The open trigger's button keeps focus, so it drives the menu like the composer's caret does. */
  const handleMenuKey = (event: KeyboardEvent): void => {
    const rows = candidates();
    if (rows.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => (i + step + rows.length) % rows.length);
    } else if (event.key === 'Enter') {
      // Cancel Enter first: the trigger is a native button, so Enter would otherwise click it and close the menu.
      event.preventDefault();
      const row = rows[active()];
      if (!row || row.disabled) return;
      pick(row);
    }
  };
  return (
    <div class="flex flex-col justify-end gap-3 ura-kit-frame-h-320">
      <div class="flex gap-2">
        <For each={['@', '/', '$', '#', '!'] as const}>
          {(p) => (
            <Button
              size="xs"
              variant={prefix() === p ? 'primary' : 'secondary'}
              ariaExpanded={prefix() === p}
              onClick={() => {
                setActive(0);
                setPrefix((prev) => (prev === p ? null : p));
              }}
              onKeyDown={(event) => {
                if (prefix() !== p) return;
                handleMenuKey(event);
              }}
            >
              {`Type ${p}`}
            </Button>
          )}
        </For>
      </div>
      <div
        ref={(el) => (anchor = el)}
        class="ura-chat-composer-shell px-3 py-2 text-body text-fg-muted"
      >
        {picked() ? `Picked ${picked()}` : 'Pick a trigger above to open its menu.'}
      </div>
      <ComposerTriggerPopover
        open={prefix() !== null}
        prefix={prefix()}
        candidates={candidates()}
        activeIndex={active()}
        anchorEl={() => anchor}
        onHover={setActive}
        onPick={pick}
        onClose={() => setPrefix(null)}
      />
    </div>
  );
}

const DEMO_SESSIONS: readonly ThreadListItem[] = [
  {
    threadId: 'kit-1',
    title: 'Auth refactor plan',
    archived: false,
    pinned: false,
    updatedAt: 1,
    activeTurnId: null,
  },
  {
    threadId: 'kit-2',
    title: 'Flaky e2e triage',
    archived: false,
    pinned: false,
    updatedAt: 2,
    activeTurnId: null,
  },
];

function AttachMenuDemo(): JSX.Element {
  const [last, setLast] = createSignal('Nothing picked yet.');
  return (
    <div class="flex items-end gap-3 ura-kit-frame-h-440">
      <ComposerAttachMenu
        otherSessions={DEMO_SESSIONS}
        hasGitRepo
        activeRepoBranch="feat/kit"
        onAttachFileClick={() => {
          setLast('File');
        }}
        onAttachSession={(item) => {
          setLast(`Session ${item.title}`);
        }}
        onAttachPr={() => {
          setLast('Pull request');
        }}
      />
      <span class="text-caption text-fg-muted">{last()}</span>
    </div>
  );
}

const ARG_SPECS: readonly SlashCommandArgumentSpec[] = [
  { name: 'number', description: 'Pull request number', required: true },
  { name: 'focus', description: 'What to look at first', default: 'tests' },
];

function ArgumentsBarDemo(): JSX.Element {
  const [values, setValues] = createSignal<Readonly<Record<string, string>>>(
    initialArgumentValues(ARG_SPECS),
  );
  const [result, setResult] = createSignal('');
  return (
    <div class="flex flex-col gap-2">
      <ComposerArgumentsBar
        command="review:pr"
        specs={ARG_SPECS}
        values={values()}
        onChange={(name, value) => setValues((prev) => ({ ...prev, [name]: value }))}
        onSubmit={() =>
          setResult(
            `Runs /review:pr with ${JSON.stringify(applyArgumentDefaults(ARG_SPECS, values()))}`,
          )
        }
        onCancel={() => setResult('Cancelled')}
      />
      <span class="text-caption text-fg-muted">{result()}</span>
    </div>
  );
}

const now = Date.now();
const queueItem = (id: string, prompt: string, mode: 'queue' | 'steer'): QueuedFollowUpItem => ({
  id,
  threadId: 'demo',
  prompt,
  mode,
  status: mode === 'queue' ? 'queued' : 'steer_queued',
  createdAt: now,
});

const QUEUE_DEMO_PLAN: readonly HydratedPlanEntry[] = [
  { content: 'Read the login redirect', priority: 'medium', status: 'completed' },
  { content: 'Fix the redirect loop', priority: 'medium', status: 'in_progress' },
  { content: 'Run the checks', priority: 'medium', status: 'pending' },
];

/** The queue docked on the composer, alone or stacked on the plan dock (where it starts folded). */
function QueuedStripDemo(): JSX.Element {
  const seed = (): readonly QueuedFollowUpItem[] => [
    queueItem('q1', 'Then add a test for the redirect', 'queue'),
    queueItem('q2', 'And update the changelog', 'queue'),
  ];
  const [items, setItems] = createSignal<readonly QueuedFollowUpItem[]>(seed());
  const [withPlan, setWithPlan] = createSignal(false);
  // Remount the strip when the layout changes, so it picks up the folded start the plan gives it.
  const [layoutKey, setLayoutKey] = createSignal(0);
  const drop = (id: string): void => {
    setItems((prev) => prev.filter((i) => i.id !== id));
  };
  return (
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={withPlan() ? 'secondary' : 'ghost'}
          onClick={() => {
            setWithPlan((v) => !v);
            setLayoutKey((k) => k + 1);
          }}
        >
          {withPlan() ? 'Hide the plan' : 'Show with a plan'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setItems(seed())}>
          Reset queue
        </Button>
      </div>
      <div>
        <div class="ura-chat-column ura-chat-composer-dock">
          <For each={[layoutKey()]}>
            {() => (
              <QueuedFollowUpStrip
                items={items()}
                running
                defaultCollapsed={withPlan()}
                onPromoteToSteer={drop}
                onEdit={(item) => drop(item.id)}
                onCancel={drop}
              />
            )}
          </For>
          <Show when={withPlan()}>
            <ComposerPlanDock entries={QUEUE_DEMO_PLAN} live />
          </Show>
        </div>
        <div class="ura-chat-column ura-chat-composer-shell p-4 text-caption text-fg-muted">
          Composer
        </div>
      </div>
    </div>
  );
}

function PendingSteersDemo(): JSX.Element {
  const [steers, setSteers] = createSignal<readonly QueuedFollowUpItem[]>([
    queueItem('s1', 'Use the existing session helper instead', 'steer'),
  ]);
  return (
    <PendingSteersList
      steers={steers()}
      onEditSteer={(item) => {
        setSteers((prev) => prev.filter((i) => i.id !== item.id));
      }}
      onCancelSteer={(id) => {
        setSteers((prev) => prev.filter((i) => i.id !== id));
      }}
    />
  );
}

function CommandDemo(): JSX.Element {
  const [picked, setPicked] = createSignal('');
  const rows = ['Open Settings', 'Toggle Theme', 'New Thread', 'Split Right: Browser'];
  return (
    <div class="flex flex-col gap-2">
      <div class="rounded-panel border border-border-subtle bg-bg-elevated ura-kit-max-w-420">
        <CommandRoot label="Demo commands">
          <CommandInput placeholder="Type a command…" />
          <CommandList>
            <CommandEmpty>No matches</CommandEmpty>
            <CommandGroup heading="Actions">
              <For each={rows}>
                {(row, i) => (
                  <CommandItem
                    id={`row-${i()}`}
                    value={row}
                    shortcut={i() === 0 ? 'Ctrl+,' : undefined}
                    onSelect={() => setPicked(row)}
                  >
                    <span class="truncate">{row}</span>
                  </CommandItem>
                )}
              </For>
            </CommandGroup>
          </CommandList>
        </CommandRoot>
      </div>
      <span class="text-caption text-fg-muted">{picked() ? `Picked ${picked()}` : ''}</span>
    </div>
  );
}

function CommandPaletteDemo(): JSX.Element {
  const [last, setLast] = createSignal('');
  const say = (what: string) => (): void => {
    setLast(what);
  };
  return (
    <div class="flex flex-col gap-2">
      <div class="rounded-panel border border-border-subtle bg-bg-elevated ura-kit-max-w-560">
        <CommandPalette
          modalId="command-palette"
          onClose={say('Closed')}
          payload={{
            rightPaneCount: 1,
            splitPanes: [
              { id: 'browser', label: 'Browser' },
              { id: 'terminal', label: 'Terminal' },
            ],
            onSplitRight: (id) => {
              setLast(`Split right: ${id}`);
            },
            onToggleBottomTerminal: say('Toggle terminal'),
            onOpenSettings: say('Settings'),
            onToggleTheme: say('Switch light or dark'),
            onNewThread: say('New thread'),
            onNewWorktreeThread: say('New worktree thread'),
            onCompactContext: say('Compact context'),
            threads: [
              { threadId: 't1', title: 'Fix the login redirect', updatedLabel: '2h ago' },
              { threadId: 't2', title: 'Composer trigger grammar', updatedLabel: 'Yesterday' },
            ],
            onSelectThread: (id) => {
              setLast(`Thread ${id}`);
            },
            projects: [{ projectId: 'p1', name: 'usagii', rootPath: '~/code/usagii' }],
            onSelectProject: (id) => {
              setLast(`Project ${id}`);
            },
          }}
        />
      </div>
      <span class="text-caption text-fg-muted">{last()}</span>
    </div>
  );
}

export const composerTriggerDocs: readonly ComponentDocEntry[] = [
  {
    id: 'composer-trigger-popover',
    name: 'ComposerTriggerPopover',
    section: 'chat',
    status: 'canonical',
    summary:
      'The menu that opens above the composer when you type one of the five triggers at the start of a word: @ for agents and harnesses, / for commands, $ for skills and snippets, # for threads and projects, and ! for workspace context such as files, folders, diffs and terminal output.',
    importStatement:
      "import { ComposerTriggerPopover } from '../features/composer/ComposerTriggerPopover';",
    sourcePath: 'packages/ui/src/features/composer/ComposerTriggerPopover.tsx',
    guidelines: {
      doUse: [
        'Drive it from createComposerTriggerController, so the composer keeps focus and owns the arrow keys.',
        'Put workspace context under ! only. @ is for agents and execution targets.',
        'Show a scope row (Files, Folders) for kinds that need a second step, and a disabled row for a kind that is not available here.',
      ],
      avoid: [
        'Opening it inside inline code or a fenced block: the shared grammar keeps those literal.',
        'Filtering rows yourself: the registry ranks them, and the list runs with filter off.',
      ],
    },
    props: [
      { name: 'open', type: 'boolean', description: 'Shows the menu.' },
      {
        name: 'prefix',
        type: "'@' | '/' | '$' | '#' | '!' | null",
        description: 'The trigger being typed; it picks the group heading.',
      },
      {
        name: 'candidates',
        type: 'readonly MentionCandidate[]',
        description: 'Rows from the mention registry, already ranked.',
      },
      { name: 'activeIndex', type: 'number', description: 'The highlighted row.' },
      {
        name: 'anchorEl',
        type: '() => HTMLElement | undefined',
        description: 'The composer shell; the menu opens above it.',
      },
      {
        name: 'onHover / onPick / onClose',
        type: 'handlers',
        description: 'Hover moves the highlight; pick inserts the mention chip at the caret.',
      },
    ],
    playground: () => <TriggerPopoverDemo />,
    keywords: ['mention', 'trigger', 'at', 'slash', 'hash', 'bang', 'skill', 'composer'],
  },
  {
    id: 'composer-attach-menu',
    name: 'ComposerAttachMenu',
    section: 'chat',
    status: 'canonical',
    summary:
      "The composer's + button. A small menu with a Context section (Attach file, and Session with a sub-list of up to six other sessions) and a Git section (Pull Request on the active branch; Git Issue, always disabled). Typed triggers (@ / $ # !) are the way to reach registry context; this menu never queries the registries.",
    importStatement:
      "import { ComposerAttachMenu } from '../components/chat/composer/ComposerAttachMenu';",
    sourcePath: 'packages/ui/src/components/chat/composer/ComposerAttachMenu.tsx',
    guidelines: {
      doUse: [
        'Let the composer decide what a picked file becomes: a png, jpeg, webp or gif it can read is an image part, anything else a file: reference.',
        'Set hasGitRepo from the live git state; without a repo the Pull Request row is disabled with a hint.',
      ],
      avoid: ['Listing trigger candidates here: the typed trigger popovers own them.'],
    },
    props: [
      {
        name: 'otherSessions',
        type: 'readonly ThreadListItem[]',
        description: 'Sessions offered under Session. Empty disables the row with a hint.',
      },
      {
        name: 'hasGitRepo / activeRepoBranch',
        type: 'boolean / string',
        description: 'Enables Pull Request and shows the branch it links.',
      },
      {
        name: 'onAttachFileClick / onAttachSession / onAttachPr',
        type: 'handlers',
        description: 'The row actions.',
      },
    ],
    playground: () => <AttachMenuDemo />,
    keywords: ['attach', 'plus', 'menu', 'context', 'image', 'file', 'session', 'composer'],
  },
  {
    id: 'composer-arguments-bar',
    name: 'ComposerArgumentsBar',
    section: 'chat',
    status: 'canonical',
    summary:
      'A slim bar over the composer for a / command that declares arguments. Each argument gets its own field, required ones are marked, and Enter runs the command once the required fields are filled. Blank fields fall back to their defaults.',
    importStatement:
      "import { ComposerArgumentsBar } from '../features/composer/ComposerArgumentsBar';",
    sourcePath: 'packages/ui/src/features/composer/ComposerArgumentsBar.tsx',
    guidelines: {
      doUse: [
        'Open it from a command with argumentsSchema, and pass the filled values to its run.',
        'Seed the fields with initialArgumentValues so defaults show as you type.',
      ],
      avoid: ['Sending the command as a prompt while required fields are empty.'],
    },
    props: [
      { name: 'command', type: 'string', description: 'The command, without its slash.' },
      {
        name: 'specs',
        type: 'readonly SlashCommandArgumentSpec[]',
        description: 'One field per argument: name, description, required, default.',
      },
      { name: 'values', type: 'Record<string, string>', description: 'Current field values.' },
      {
        name: 'onChange / onSubmit / onCancel',
        type: 'handlers',
        description: 'Enter submits; Escape cancels and goes back to the draft.',
      },
    ],
    playground: () => <ArgumentsBarDemo />,
    keywords: ['arguments', 'slash', 'command', 'template', 'composer'],
  },
  {
    id: 'queued-follow-up-strip',
    name: 'QueuedFollowUpStrip',
    section: 'chat',
    status: 'canonical',
    summary:
      'Messages you send while a turn is running wait here, in a tab docked on the composer’s top edge, and go out in order when the turn ends. Each can be turned into a steer (sent into the running turn), edited back into the composer, or cancelled. The header row folds the list to a count and the next message. When the plan dock is showing too, the queue sits on top of it as a narrower tab and starts folded, so the two never stack up as separate cards.',
    importStatement:
      "import { QueuedFollowUpStrip } from '../features/composer/QueuedFollowUpStrip';",
    sourcePath: 'packages/ui/src/features/composer/QueuedFollowUpStrip.tsx',
    guidelines: {
      doUse: [
        'Show only what the person typed: attached-context blocks are stripped from the text.',
        'Offer Steer only while a turn is running.',
        "Pass it to the composer's queuedFollowUps prop, so it docks with the plan.",
      ],
      avoid: ['Importing it from features/chat: that path is only a re-export now.'],
    },
    props: [
      {
        name: 'items',
        type: 'readonly QueuedFollowUpItem[]',
        description: 'Queued items; only queue-mode items still waiting are shown.',
      },
      { name: 'running', type: 'boolean', description: 'A turn is running, so Steer is offered.' },
      {
        name: 'defaultCollapsed',
        type: 'boolean',
        description:
          'Start folded to the header row. The composer sets it when the plan dock is showing.',
      },
      {
        name: 'onPromoteToSteer / onEdit / onCancel',
        type: 'handlers',
        description: 'The three row actions.',
      },
    ],
    playground: () => <QueuedStripDemo />,
    keywords: ['queue', 'follow-up', 'steer', 'pending', 'composer'],
  },
  {
    id: 'pending-steers-list',
    name: 'PendingSteersList',
    section: 'chat',
    status: 'canonical',
    summary:
      'Steers waiting to reach the running turn, shown at the end of the timeline. Each one can be edited back into the composer or cancelled until the harness accepts it.',
    importStatement:
      "import { PendingSteersList } from '../components/chat/timeline/PendingSteersList';",
    sourcePath: 'packages/ui/src/components/chat/timeline/PendingSteersList.tsx',
    props: [
      {
        name: 'steers',
        type: 'readonly QueuedFollowUpItem[]',
        description: 'Steer-mode items not yet accepted.',
      },
      {
        name: 'onEditSteer / onCancelSteer',
        type: 'handlers',
        description: 'Each action shows only when its handler is set.',
      },
    ],
    playground: () => <PendingSteersDemo />,
    keywords: ['steer', 'queue', 'timeline', 'pending'],
  },
  {
    id: 'command',
    name: 'Command',
    section: 'overlays',
    status: 'canonical',
    summary:
      'The keyboard-first list behind the command palette and the composer menus: a search field, grouped rows with optional shortcut badges, and an empty state. Arrow keys, Home, End, Enter, Tab and Escape all work, and clicking a row never takes focus from an outside input.',
    importStatement:
      "import { CommandRoot, CommandInput, CommandList, CommandGroup, CommandItem, CommandEmpty } from '../primitives/command';",
    sourcePath: 'packages/ui/src/primitives/command/Command.tsx',
    guidelines: {
      doUse: [
        'Use filter={false} when the rows come already ranked, as in the composer menus.',
        'Use controllerRef and handleKeyDown to drive it from an input that lives elsewhere.',
      ],
      avoid: ['Building another listbox with its own arrow-key handling.'],
    },
    props: [
      {
        name: 'filter',
        type: 'CommandFilterFn | false',
        defaultValue: 'fuzzy',
        description: 'How rows are matched to the search; false keeps every row.',
      },
      { name: 'value / onValueChange', type: 'string | null', description: 'The highlighted row.' },
      { name: 'loop', type: 'boolean', description: 'Arrow keys wrap around.' },
      { name: 'onEscape', type: '() => void', description: 'Escape in the list.' },
      {
        name: 'CommandItem.shortcut',
        type: 'string | string[]',
        description: 'Keyboard badge shown at the end of the row.',
      },
    ],
    playground: () => <CommandDemo />,
    keywords: ['command', 'list', 'combobox', 'listbox', 'fuzzy', 'search'],
  },
  {
    id: 'command-palette',
    name: 'CommandPalette',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Ctrl+K (Cmd+K) opens the command palette. Each row has an icon, a label, a muted detail and, where it has one, its shortcut. Groups run Actions (new thread, new worktree thread, switch harness or model, compact context), View (terminal, light or dark, settings), Open beside the chat (panes, disabled with a note at the pane limit), Recent threads and Projects. Key hints sit at the bottom. It stays shut while the engine is reconnecting and while you are composing text with an input method.',
    importStatement: "import { CommandPalette } from '../features/command-palette/CommandPalette';",
    sourcePath: 'packages/ui/src/features/command-palette/CommandPalette.tsx',
    guidelines: {
      doUse: [
        'Open it through the modal registry as command-palette, so native panes park under it.',
        'Leave an action out when its handler is not set: Compact shows only with an active thread.',
      ],
      avoid: [
        'Sending /compact or similar as chat text. Each row calls the real action.',
        'Listing Verify until there is a verify action to call.',
      ],
    },
    props: [
      {
        name: 'payload.splitPanes / onSplitRight',
        type: 'options, (id) => void',
        description:
          'Opens a pane beside the chat. At the pane limit the row is disabled and says how many panes are open.',
      },
      {
        name: 'payload.onNewWorktreeThread',
        type: '() => void',
        description: 'Creates a worktree and opens a thread bound to it.',
      },
      {
        name: 'payload.onCompactContext',
        type: '() => void',
        description: "Compacts the active thread's context.",
      },
      {
        name: 'payload.threads / projects',
        type: 'items + select handlers',
        description: 'Recent threads and projects to jump to.',
      },
    ],
    playground: () => <CommandPaletteDemo />,
    keywords: ['palette', 'ctrl+k', 'cmd+k', 'command', 'search', 'actions', 'quick open', 'jump'],
  },
];
