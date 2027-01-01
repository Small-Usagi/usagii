import type { JSX } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { bindComposerMentionProviders } from '../../../features/composer/bind-mention-providers';
import { ComposerTriggerPopover } from '../../../features/composer/ComposerTriggerPopover';
import {
  applyScopeCandidate,
  createComposerTriggerController,
} from '../../../features/composer/trigger-controller';
import { Input } from '../../../primitives/controls/Input';
import {
  createMentionProviderRegistry,
  type MentionCandidate,
  type MentionProviderRegistry,
} from '../../../registries/mentionRegistry';
import type { DocExample, DocPropRow } from '../types';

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

/** The `@` menu with its tabs, on the real registry, grammar and menu with sample data. */
function ContextTabsDemo(): JSX.Element {
  let anchor: HTMLDivElement | undefined;
  let field: HTMLInputElement | undefined;
  const registry = sampleRegistry();
  const [text, setText] = createSignal('Look at @');
  const [caret, setCaret] = createSignal(text().length);
  const [picked, setPicked] = createSignal('');
  const menu = createComposerTriggerController({
    registry: () => registry,
    text,
    caret,
    contextTabs: true,
    retype: (ref) => type({ ref }),
  });
  function type(candidate: Pick<MentionCandidate, 'ref'>): void {
    const trigger = menu.active();
    if (!trigger) return;
    const next = applyScopeCandidate(text(), trigger, caret(), candidate);
    setText(next.text);
    setCaret(next.caret);
  }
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
        query={menu.active()?.query}
        tab={menu.tab()}
        onTab={menu.setTab}
        onNarrow={menu.narrow}
        onHover={menu.setActiveIndex}
        onPick={pick}
        onClose={() => menu.dismiss()}
      />
    </div>
  );
}

export const contextTabsProp: DocPropRow = {
  name: 'tab / onTab',
  type: 'ContextTab | null / handler',
  description: 'The chosen tab of the @ menu. Left out, the menu has no tabs.',
};

export const contextTabsExamples: readonly DocExample[] = [
  {
    title: 'Tabs of the @ menu',
    description:
      'Tab and Shift+Tab switch and Enter attaches. @file, with or without a colon, lists only files, and so does a click on a heading. Rest on a file to see its whole path.',
    render: () => <ContextTabsDemo />,
  },
];
