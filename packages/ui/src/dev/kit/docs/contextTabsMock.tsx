import type { JSX } from '@solidjs/web';
import { createEffect, createSignal } from 'solid-js';
import { bindComposerMentionProviders } from '../../../features/composer/bind-mention-providers';
import { ComposerTriggerPopover } from '../../../features/composer/ComposerTriggerPopover';
import {
  applyScopeCandidate,
  createComposerTriggerController,
} from '../../../features/composer/trigger-controller';
import { Input } from '../../../primitives/controls/Input';
import { SegmentedControl } from '../../../primitives/controls/SegmentedControl';
import {
  createMentionProviderRegistry,
  type MentionCandidate,
  type MentionProviderRegistry,
} from '../../../registries/mentionRegistry';
import type { ComponentDocEntry } from '../types';

type ContextTab = 'all' | 'files' | 'changes' | 'running' | 'agents' | 'sessions';

const TABS: readonly { readonly value: ContextTab; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'files', label: 'Files' },
  { value: 'changes', label: 'Changes' },
  { value: 'running', label: 'Running' },
  { value: 'agents', label: 'Agents' },
  { value: 'sessions', label: 'Sessions' },
];

/** The kinds each tab holds, as the words typed before the colon. */
const TAB_SCOPES: Readonly<Record<Exclude<ContextTab, 'all'>, readonly string[]>> = {
  files: ['file', 'folder', 'symbol'],
  changes: ['diff', 'staged', 'commit', 'branch'],
  running: ['terminal', 'errors', 'runtime', 'browser'],
  agents: ['agent'],
  sessions: ['thread'],
};

const FILES = [
  'src/auth/login.ts',
  'src/auth/session.ts',
  'src/routes/index.tsx',
  'docs/DESIGN_SYSTEM.md',
  'package.json',
];
const FOLDERS = ['src/auth', 'src/routes', 'docs'];

function sampleRegistry(): MentionProviderRegistry {
  const registry = createMentionProviderRegistry();
  bindComposerMentionProviders(registry, {
    searchProject: async (kind, query) =>
      (kind === 'file' ? FILES : FOLDERS).filter((path) =>
        path.toLowerCase().includes(query.toLowerCase()),
      ),
    commits: () => [
      { oid: 'a1b2c3d4e5f6', subject: 'Fix the login redirect' },
      { oid: 'b7c8d9e0f1a2', subject: 'Keep the session after a restart' },
    ],
    branches: () => ['dev', 'feat/login'],
    hasGitRepo: () => true,
    terminalOutput: () => 'bun test',
    agents: () => [
      { id: 'explore', name: 'Explorer' },
      { id: 'review', name: 'Reviewer' },
    ],
    threads: () => [
      { threadId: 't1', title: 'Auth refactor plan', detail: 'web' },
      { threadId: 't2', title: 'Flaky e2e triage', detail: 'web' },
    ],
  });
  return registry;
}

/** What one tab lists: the items of each of its kinds, or the one row of a kind such as `@diff`. */
async function rowsOf(
  registry: MentionProviderRegistry,
  tab: Exclude<ContextTab, 'all'>,
  query: string,
): Promise<readonly MentionCandidate[]> {
  const rows = await Promise.all(
    TAB_SCOPES[tab].map(async (scope) => {
      if (registry.get('@', scope)?.mode === 'single') {
        return (await registry.search('@', scope)).filter(
          (row) => row.kind === scope && row.ref.slice(1).includes(query),
        );
      }
      return registry.search('@', `${scope}:${query}`);
    }),
  );
  return rows.flat();
}

/**
 * Proposal, not in the app: the `@` menu with a tab per group of kinds. It runs on the real registry, grammar and
 * menu with sample data, so typing, arrows, `Tab` and Enter behave as they would.
 */
function ContextTabsMock(): JSX.Element {
  let anchor: HTMLDivElement | undefined;
  let field: HTMLInputElement | undefined;
  const real = sampleRegistry();
  const [text, setText] = createSignal('Look at @');
  const [caret, setCaret] = createSignal(text().length);
  const [tab, setTab] = createSignal<ContextTab>('all');
  const [picked, setPicked] = createSignal('');
  const registry = (): MentionProviderRegistry => {
    const chosen = tab();
    if (chosen === 'all') return real;
    return {
      ...real,
      // A typed scope (`@file:`) says more than the tab.
      search: (prefix, query, limit) =>
        prefix === '@' && !query.includes(':')
          ? rowsOf(real, chosen, query)
          : real.search(prefix, query, limit),
    };
  };
  const menu = createComposerTriggerController({ registry, text, caret });
  createEffect(
    () => menu.active() === null,
    (closed) => {
      if (closed) setTab('all');
    },
  );
  const step = (by: number): void => {
    const at = TABS.findIndex((entry) => entry.value === tab());
    setTab(TABS[(at + by + TABS.length) % TABS.length]?.value ?? 'all');
  };
  const pick = (candidate: MentionCandidate): void => {
    const trigger = menu.active();
    if (!trigger || candidate.disabled) return;
    const next = applyScopeCandidate(text(), trigger, caret(), candidate);
    setText(candidate.scope ? next.text : `${next.text} `);
    setCaret(candidate.scope ? next.caret : next.caret + 1);
    if (!candidate.scope) setPicked(candidate.ref);
  };
  return (
    <div class="flex flex-col justify-end gap-3 ura-kit-frame-h-420">
      <span class="text-caption text-fg-muted">
        {picked() ? `Attached ${picked()}` : 'Type after the @, or press Tab for the next tab.'}
      </span>
      <div ref={(el) => (anchor = el)}>
        <Input
          label="Message"
          hideLabel
          inputRef={(el) => (field = el)}
          value={text()}
          onInput={(value) => {
            setText(value);
            setCaret(field?.selectionStart ?? value.length);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Tab' && menu.open()) {
              event.preventDefault();
              step(event.shiftKey ? -1 : 1);
              return;
            }
            const result = menu.handleKey(event);
            if (result.type === 'pick') pick(result.candidate);
          }}
        />
      </div>
      <ComposerTriggerPopover
        open={menu.open()}
        prefix={menu.active()?.prefix ?? null}
        candidates={menu.candidates()}
        activeIndex={menu.activeIndex()}
        anchorEl={() => anchor}
        tabs={
          <div class="pb-1">
            <SegmentedControl
              ariaLabel="Kind of context"
              look="pill"
              compact
              options={TABS}
              value={tab()}
              onChange={(next) => {
                setTab(next);
                // Typing goes on in the message.
                field?.focus();
              }}
            />
          </div>
        }
        onHover={menu.setActiveIndex}
        onPick={pick}
        onClose={() => menu.dismiss()}
      />
    </div>
  );
}

export const contextTabsMockDoc: ComponentDocEntry = {
  id: 'context-tabs-mock',
  name: '@ tabs (mockup)',
  section: 'chat',
  status: 'drift',
  summary:
    'A proposal, not in the app yet: the @ menu with a tab each for files, changes, running things, agents and sessions. Tab and Shift+Tab switch, Enter attaches, and a typed scope such as @file: still works in every tab.',
  driftNote: 'Mockup only. The app shows one list: project files first, then the kinds.',
  importStatement: '// Not in the app',
  sourcePath: 'packages/ui/src/dev/kit/docs/contextTabsMock.tsx',
  props: [
    {
      name: 'tabs',
      type: 'JSX.Element',
      description: 'The row ComposerTriggerPopover would show above its list.',
    },
  ],
  playground: () => <ContextTabsMock />,
  keywords: ['mention', 'at', 'tabs', 'context', 'mockup', 'composer'],
};
