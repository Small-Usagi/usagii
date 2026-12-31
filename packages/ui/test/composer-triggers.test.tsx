import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import {
  parseUserTurnEnvelope,
  type QueuedFollowUpItem,
  type ThreadListItem,
  USER_TURN_PROMPT_MAX_BYTES,
} from '@usagii/shared';
import { createRoot, createSignal } from 'solid-js';
import { ComposerAttachMenu } from '../src/components/chat/composer/ComposerAttachMenu';
import { bindComposerMentionProviders } from '../src/features/composer/bind-mention-providers';
import { CommandApprovalDialog } from '../src/features/composer/CommandApprovalDialog';
import {
  applyArgumentDefaults,
  ComposerArgumentsBar,
  initialArgumentValues,
  missingArgumentNames,
} from '../src/features/composer/ComposerArgumentsBar';
import { ComposerTriggerPopover } from '../src/features/composer/ComposerTriggerPopover';
import { customCommandRegistration } from '../src/features/composer/custom-commands';
import {
  QueuedFollowUpStrip,
  queuedPromptDisplay,
} from '../src/features/composer/QueuedFollowUpStrip';
import {
  applyScopeCandidate,
  createComposerTriggerController,
  formatTokenBadge,
  nextTabStop,
} from '../src/features/composer/trigger-controller';
import { createI18n } from '../src/i18n/catalog';
import {
  createOrderedDraft,
  draftMentions,
  insertMentionAt,
  insertTextAt,
  midStreamDraftIdentity,
  redo,
  replaceDraftText,
  setMentionResolution,
  toPlainPrompt,
  undo,
  unwrapMentionPart,
} from '../src/lib/ordered-draft';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { createMentionProviderRegistry } from '../src/registries/mentionRegistry';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

afterEach(cleanup);

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function makeRegistry(options: { hasGitRepo?: boolean } = {}) {
  const registry = createMentionProviderRegistry();
  const dispose = bindComposerMentionProviders(registry, {
    agents: () => [
      { id: 'explore', name: 'Explorer' },
      { id: 'review', name: 'Reviewer' },
    ],
    threads: () => [{ threadId: 't-1', title: 'Auth Refactor Plan' }],
    searchProject: async (kind) => (kind === 'file' ? ['src/auth.ts'] : ['src']),
    hasGitRepo: () => options.hasGitRepo ?? true,
    terminalOutput: () => 'npm ERR! token=sk-abc',
  });
  return { registry, dispose };
}

describe('MentionProviderRegistry trigger providers', () => {
  test('@ starts with project files, then every kind of context; `!` lists nothing', async () => {
    const { registry } = makeRegistry();
    const rows = await registry.search('@', '');
    expect(rows[0]?.ref).toBe('@file:src/auth.ts');
    const kinds = rows.slice(1);
    expect(kinds.map((row) => row.ref)).toEqual([
      '@file:',
      '@folder:',
      '@symbol:',
      '@diff',
      '@staged',
      '@branch:',
      '@terminal',
      '@agent:',
      '@thread:',
      '@errors',
      '@runtime',
      '@browser',
      '@project:',
      '@docs:',
      '@mcp:',
    ]);
    // Kinds nothing provides yet are hints that can't be picked.
    expect(kinds.filter((row) => row.disabled).map((row) => row.ref)).toEqual([
      '@errors',
      '@runtime',
      '@browser',
      '@project:',
      '@docs:',
      '@mcp:',
    ]);
    expect(await registry.search('!', '')).toEqual([]);
  });

  test('a typed kind comes before files, and its scope lists its own items', async () => {
    const { registry } = makeRegistry();
    expect((await registry.search('@', 'diff'))[0]?.ref).toBe('@diff');
    expect((await registry.search('@', 'fi'))[0]).toMatchObject({ ref: '@file:', scope: true });
    expect((await registry.search('@', 'file:auth')).map((r) => r.ref)).toEqual([
      '@file:src/auth.ts',
    ]);
    expect((await registry.search('@', 'auth'))[0]?.ref).toBe('@file:src/auth.ts');
    expect(await registry.search('@', 'docs:react')).toEqual([]);
  });

  test('`@agent:` holds subagents and execution targets, also found without the scope', async () => {
    const { registry } = makeRegistry();
    const rows = await registry.search('@', 'agent:');
    expect(rows.map((r) => [r.kind, r.ref])).toEqual([
      ['agent', '@agent:explore'],
      ['agent', '@agent:review'],
      ['harness', '@agent:codex'],
      ['harness', '@agent:claude'],
      ['harness', '@agent:gemini'],
    ]);
    expect((await registry.search('@', 'expl')).map((r) => r.ref)).toContain('@agent:explore');
  });

  test('@thread: lists sessions by title, finds them by typed words, and references the picked one by id', async () => {
    const { registry } = makeRegistry();
    for (const typed of ['auth', 'auth-refactor', 'refactor']) {
      const rows = await registry.search('@', `thread:${typed}`);
      expect(rows[0]?.label).toBe('Auth Refactor Plan');
      expect(rows[0]?.ref).toBe('@thread:t-1');
    }
  });

  test('a custom subagent and a commit show their names and are found by name or id', async () => {
    const registry = createMentionProviderRegistry();
    bindComposerMentionProviders(registry, {
      agents: () => [{ id: 'custom-3', name: 'Release checker' }],
      commits: () => [{ oid: 'a1b2c3d4e5f6a7b8', subject: 'Fix the login' }],
    });
    for (const typed of ['release', 'agent:custom-3']) {
      const [agent] = await registry.search('@', typed);
      expect(agent).toMatchObject({ label: 'Release checker', ref: '@agent:custom-3' });
    }
    for (const typed of ['commit:login', 'commit:a1b2']) {
      const [commit] = await registry.search('@', typed);
      expect(commit).toMatchObject({
        label: 'Fix the login',
        detail: 'a1b2c3d4e5f6',
        ref: '@commit:a1b2c3d4e5f6',
      });
    }
  });

  test('the menu shows names, and what to type only for a kind of context', () => {
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ComposerTriggerPopover
          open
          prefix="@"
          candidates={[
            { id: 'a', prefix: '@', kind: 'thread', ref: '@thread:01JABC', label: 'Fix the login' },
            {
              id: 'b',
              prefix: '@',
              kind: 'file',
              ref: '@file:',
              label: 'file',
              detail: 'Files',
              scope: true,
            },
          ]}
          activeIndex={0}
          anchorEl={() => undefined}
          onHover={() => undefined}
          onPick={() => undefined}
          onClose={() => undefined}
        />
      </PrimitiveI18nProvider>
    ));
    const rows = [...view.baseElement.querySelectorAll('[role="option"]')].map(
      (row) => row.textContent,
    );
    expect(rows).toEqual(['Fix the login', 'Files@file']);
  });

  test('`$` lists skills only, `#` snippets only, and a snippet resolves to its text', async () => {
    const registry = createMentionProviderRegistry();
    bindComposerMentionProviders(registry, {
      skills: async () => [{ name: 'release-notes', description: 'Writes them' }],
      snippets: async () => [
        { name: 'pr-review', description: 'Review', body: 'Review {{file}} for {{risk}}' },
      ],
      searchProject: async () => ['docs/Release Notes.md'],
      threads: () => [{ threadId: 't-1', title: 'Pr plan' }],
      hasGitRepo: () => true,
    });
    expect((await registry.search('$', '')).map((r) => r.ref)).toEqual(['$release-notes']);
    expect(await registry.search('$', 'pr-review')).toEqual([]);
    expect((await registry.search('#', 'pr')).map((r) => r.ref)).toEqual(['#pr-review']);
    // Colors and other words that match no snippet leave the menu closed.
    for (const typed of ['faf8c5', 'e8ad1b']) expect(await registry.search('#', typed)).toEqual([]);
    expect((await registry.resolve('#pr-review'))?.content).toBe('Review {{file}} for {{risk}}');
    expect((await registry.search('@', 'branch:feature/a')).map((r) => r.ref)).toEqual([
      '@branch:feature/a',
    ]);
    const [file] = await registry.search('@', 'file:Release');
    expect(file?.ref).toBe('@file:docs/Release%20Notes.md');
  });

  test('@diff is disabled outside a git repo; disposer unregisters everything', async () => {
    const { registry, dispose } = makeRegistry({ hasGitRepo: false });
    const diff = (await registry.search('@', 'diff')).find((r) => r.ref === '@diff');
    expect(diff?.disabled).toBe(true);
    dispose();
    expect(registry.list()).toHaveLength(0);
  });

  test('a picked reference gets its size and hidden secrets, and still sends only the reference', async () => {
    const registry = createMentionProviderRegistry();
    const asked: unknown[] = [];
    let offline = false;
    bindComposerMentionProviders(registry, {
      threads: () => [{ threadId: 't-1', title: 'Plan' }],
      terminalOutput: () => 'token=sk-abc',
      readContext: async (ref, kind, content) => {
        asked.push([ref, kind, content]);
        if (offline) throw new Error('offline');
        return { tokens: 12, secrets: 1, text: 'token={{API_KEY_0a1b2c3d}}', truncated: true };
      },
    });
    const file = await registry.resolve('@file:.env');
    expect(file).toMatchObject({
      tokenCount: 12,
      secretWarnings: 1,
      preview: { text: 'token={{API_KEY_0a1b2c3d}}', truncated: true },
    });
    expect(file?.content).toBeUndefined();
    await registry.resolve('@thread:t-1');
    await registry.resolve('@agent:explore');
    expect(asked).toEqual([
      ['@file:.env', 'file', undefined],
      ['@thread:t-1', 'thread', undefined],
    ]);
    // Terminal text is held here unmasked: it is sent on, but never shown that way.
    expect((await registry.resolve('@terminal'))?.preview?.text).not.toContain('sk-abc');
    offline = true;
    expect(await registry.resolve('@terminal')).toMatchObject({
      content: 'token=sk-abc',
      preview: { text: '' },
    });
  });

  test('@terminal resolves the raw tail (masked by the engine on send)', async () => {
    const { registry } = makeRegistry();
    const resolved = await registry.resolve('@terminal');
    expect(resolved?.content).toContain('npm ERR!');
  });
});

describe('createComposerTriggerController', () => {
  function withController(initial: string) {
    const { registry } = makeRegistry();
    const [text, setText] = createSignal(initial);
    const [caret, setCaret] = createSignal(initial.length);
    let dispose!: () => void;
    const controller = createRoot((d) => {
      dispose = d;
      return createComposerTriggerController({
        registry: () => registry,
        text,
        caret,
        excludePrefixes: ['/'],
      });
    });
    return {
      controller,
      setText: (v: string) => {
        setText(v);
        setCaret(v.length);
      },
      dispose,
    };
  }

  test('stale candidates from the previous query are never picked', async () => {
    const registry = createMentionProviderRegistry();
    let release!: () => void;
    registry.register({
      prefix: '@',
      kind: 'file',
      mode: 'scoped',
      label: 'Files',
      search: (q) =>
        q === 'src'
          ? [{ id: 'f', prefix: '@', kind: 'file', ref: '@file:src/a.ts', label: 'src/a.ts' }]
          : [],
    });
    registry.register({
      prefix: '@',
      kind: 'diff',
      mode: 'single',
      label: 'Diff',
      search: () =>
        new Promise((r) => {
          release = () => r([{ id: 'd', prefix: '@', kind: 'diff', ref: '@diff', label: 'diff' }]);
        }),
    });
    const [text, setText] = createSignal('@file:src');
    let dispose!: () => void;
    const controller = createRoot((d) => {
      dispose = d;
      return createComposerTriggerController({
        registry: () => registry,
        text,
        caret: () => text().length,
      });
    });
    await tick();
    expect(controller.candidates()[0]?.ref).toBe('@file:src/a.ts');
    setText('@diff');
    await tick();
    expect(controller.stale()).toBe(true);
    const result = controller.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(result.type).not.toBe('pick');
    release();
    await tick();
    expect(controller.stale()).toBe(false);
    dispose();
  });

  test('opens on a word-boundary trigger and picks with Enter', async () => {
    const h = withController('ask @agent:exp');
    await tick();
    expect(h.controller.open()).toBe(true);
    expect(h.controller.active()?.prefix).toBe('@');
    const result = h.controller.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(result.type).toBe('pick');
    if (result.type === 'pick') expect(result.candidate.ref).toBe('@agent:explore');
    h.dispose();
  });

  test('suppresses triggers inside words, emails and code fences', async () => {
    const h = withController('mail me@exp');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.setText('see `@file');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.setText('```\n#thread');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.dispose();
  });

  test('Esc dismisses without deleting text; typing reopens', async () => {
    const h = withController('@fi');
    await tick();
    expect(h.controller.open()).toBe(true);
    const result = h.controller.handleKey(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(result.type).toBe('handled');
    expect(h.controller.open()).toBe(false);
    h.setText('@fil');
    await tick();
    expect(h.controller.open()).toBe(true);
    h.dispose();
  });

  test('a dismissed trigger reopens once it is left and typed again (same text, same place)', async () => {
    const h = withController('@');
    await tick();
    expect(h.controller.open()).toBe(true);
    // Esc and an outside click dismiss through here (a window blur no longer does).
    h.controller.dismiss();
    expect(h.controller.open()).toBe(false);
    // Deleting the `@` (or sending the draft) leaves the trigger...
    h.setText('');
    await tick();
    expect(h.controller.active()).toBeNull();
    // ...so the next `@` at offset 0 (the same `@0:` key) opens again.
    h.setText('@');
    await tick();
    expect(h.controller.open()).toBe(true);
    // Narrowing past a dismissal and backing out also re-arms it.
    h.controller.dismiss();
    h.setText('@d');
    await tick();
    expect(h.controller.open()).toBe(true);
    h.setText('@');
    await tick();
    expect(h.controller.open()).toBe(true);
    h.dispose();
  });

  test('caret reports that leave the trigger unchanged keep the rows and the highlighted row', async () => {
    const { registry } = makeRegistry();
    let searches = 0;
    const counted = {
      ...registry,
      search: (...args: Parameters<typeof registry.search>) => {
        searches += 1;
        return registry.search(...args);
      },
    } as typeof registry;
    // The composer re-reads its caret on every keyup and focus: same text, same offset.
    const [reports, report] = createSignal(0);
    let dispose!: () => void;
    const controller = createRoot((d) => {
      dispose = d;
      return createComposerTriggerController({
        registry: () => counted,
        text: () => {
          reports();
          return '@';
        },
        caret: () => {
          reports();
          return 1;
        },
      });
    });
    await tick();
    expect(controller.open()).toBe(true);
    expect(controller.candidates().length).toBeGreaterThan(1);
    const rows = controller.candidates();
    const searchesBefore = searches;
    controller.handleKey(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(controller.activeIndex()).toBe(1);
    // ArrowDown's keyup reports the caret again.
    report((n) => n + 1);
    await tick();
    expect(controller.activeIndex()).toBe(1);
    expect(controller.candidates()).toBe(rows);
    expect(searches).toBe(searchesBefore);
    dispose();
  });

  describe('tabs of the @ menu', () => {
    function withTabs(initial: string) {
      const registry = createMentionProviderRegistry();
      bindComposerMentionProviders(registry, {
        agents: () => [{ id: 'explore', name: 'Explorer' }],
        threads: () => [{ threadId: 't-1', title: 'Auth plan' }],
        searchProject: async (kind, query) =>
          (kind === 'file' ? ['src/auth.ts', 'src/main.ts'] : ['src']).filter((p) =>
            p.includes(query),
          ),
        hasGitRepo: () => true,
        skills: async () => [{ name: 'tdd' }],
      });
      const [text, setText] = createSignal(initial);
      let dispose!: () => void;
      const menu = createRoot((d) => {
        dispose = d;
        return createComposerTriggerController({
          registry: () => registry,
          text,
          caret: () => text().length,
          contextTabs: true,
        });
      });
      const press = async (key: string, init: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init });
        const result = menu.handleKey(event);
        await tick();
        return { result, event };
      };
      const type = async (next: string) => {
        setText(next);
        await tick();
      };
      const refs = () => menu.candidates().map((row) => row.ref);
      return { menu, press, type, refs, dispose };
    }

    test('Tab and Shift+Tab go round the tabs, and Enter attaches from the open one', async () => {
      const h = withTabs('see @');
      await tick();
      expect(h.menu.tab()).toBe('all');
      const { event } = await h.press('Tab');
      expect(event.defaultPrevented).toBe(true);
      expect(h.menu.tab()).toBe('files');
      expect(h.refs()).toEqual(['@file:src/auth.ts', '@file:src/main.ts', '@folder:src']);
      await h.press('Tab');
      expect(h.refs()).toEqual(['@diff', '@staged']);
      await h.press('Tab', { shiftKey: true });
      await h.press('Tab', { shiftKey: true });
      expect(h.menu.tab()).toBe('all');
      await h.press('Tab', { shiftKey: true });
      expect(h.menu.tab()).toBe('sessions');
      expect((await h.press('Enter')).result).toMatchObject({
        type: 'pick',
        candidate: { ref: '@thread:t-1' },
      });
      h.dispose();
    });

    test('a chosen tab filters what is typed and stays open when it has nothing', async () => {
      const h = withTabs('@');
      await tick();
      h.menu.setTab('agents');
      await h.type('@expl');
      expect(h.refs()).toEqual(['@agent:explore']);
      await h.type('@explx');
      expect(h.menu.open()).toBe(true);
      expect(h.refs()).toEqual([]);
      // Nothing to pick, so Enter is left to the message, and the arrows to the caret.
      expect((await h.press('Enter')).result.type).toBe('none');
      expect((await h.press('ArrowDown')).result.type).toBe('none');
      await h.press('Escape');
      expect(h.menu.open()).toBe(false);
      h.dispose();
    });

    test('a typed scope opens its tab, also over an earlier choice', async () => {
      const h = withTabs('@file:au');
      await tick();
      expect(h.menu.tab()).toBe('files');
      expect(h.refs()).toEqual(['@file:src/auth.ts']);
      // Another tab searches for the words after the scope.
      h.menu.setTab('sessions');
      await tick();
      expect(h.refs()).toEqual(['@thread:t-1']);
      await h.type('@');
      expect(h.menu.tab()).toBe('sessions');
      await h.type('@file:');
      expect(h.menu.tab()).toBe('files');
      expect(h.refs()).toEqual(['@file:src/auth.ts', '@file:src/main.ts']);
      h.dispose();
    });

    test('a new @ starts at All, and other menus have no tabs', async () => {
      const h = withTabs('@');
      await tick();
      h.menu.setTab('changes');
      await h.type('@ and @');
      expect(h.menu.tab()).toBe('all');
      h.menu.setTab('changes');
      await h.type('');
      await h.type('@');
      expect(h.menu.tab()).toBe('all');
      await h.type('$td');
      expect(h.menu.tab()).toBeNull();
      expect((await h.press('Tab')).result.type).toBe('pick');
      // Another sign in the same place forgets the tab, and closes when it finds nothing.
      await h.type('@td');
      h.menu.setTab('agents');
      await h.type('$expl');
      expect(h.menu.open()).toBe(false);
      await h.type('@expl');
      expect(h.menu.tab()).toBe('all');
      h.dispose();
    });

    test('Enter waits while the next tab is still loading', async () => {
      const h = withTabs('@');
      await tick();
      h.menu.setTab('files');
      const enter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true });
      expect(h.menu.handleKey(enter).type).toBe('handled');
      expect(enter.defaultPrevented).toBe(true);
      h.dispose();
    });
  });

  test('excluded prefixes never open', async () => {
    const h = withController('/rew');
    await tick();
    expect(h.controller.active()).toBeNull();
    // The full-width IME slash is the same excluded prefix.
    h.setText('／rew');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.dispose();
  });

  test('a full-width IME prefix opens like its ASCII prefix and a pick replaces it', async () => {
    const h = withController('ask ＠agent:exp');
    await tick();
    expect(h.controller.active()).toEqual({ prefix: '@', start: 4, query: 'agent:exp' });
    expect(h.controller.open()).toBe(true);
    const result = h.controller.handleKey(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(result.type).toBe('pick');
    if (result.type !== 'pick') throw new Error('expected a pick');
    expect(result.candidate.ref).toBe('@agent:explore');
    // The composer inserts the pill over `[start, caret)`, the full-width `＠` included.
    const withPill = insertMentionAt(
      createOrderedDraft('ask ＠agent:exp'),
      { partIndex: 0, start: 4, end: 14 },
      { prefix: '@', mentionKind: 'agent', ref: result.candidate.ref, label: 'Explorer' },
    );
    const texts = withPill.parts.map((p) => (p.kind === 'text' ? p.text : p.kind));
    expect(texts.join('|')).not.toContain('＠');
    expect(withPill.parts.some((p) => p.kind === 'mention' && p.ref === '@agent:explore')).toBe(
      true,
    );
    // A CJK separator is a word boundary; an ideograph is not.
    h.setText('看一下、＠fi');
    await tick();
    expect(h.controller.active()).toEqual({ prefix: '@', start: 4, query: 'fi' });
    h.setText('用＠exp');
    await tick();
    expect(h.controller.active()).toBeNull();
    h.dispose();
  });

  test('a full-width scope row rewrite drops the full-width prefix', () => {
    const trigger = { prefix: '@' as const, start: 4, query: 'fi' };
    const next = applyScopeCandidate('see ＠fi now', trigger, 7, { ref: '@file:' });
    expect(next).toEqual({ text: 'see @file: now', caret: 10 });
  });

  test('the / command registry matches and resolves the full-width IME slash', () => {
    const registry = createSlashCommandRegistry([
      {
        id: 'rewind',
        command: 'rewind',
        group: { id: 'commands', label: () => 'Commands' },
        run: () => undefined,
      },
    ]);
    expect(registry.match('／rew')?.map((m) => m.entry.id)).toEqual(['rewind']);
    // Only at column 0.
    expect(registry.match('\u3000／')).toBeNull();
    expect(registry.match(' /rew')).toBeNull();
    expect(registry.resolve(' /rewind')).toBeNull();
    expect(registry.resolve('／rewind')?.entry.id).toBe('rewind');
    expect(registry.match('x ／rew')).toBeNull();
  });

  test('scope rows rewrite the trigger to the second step', () => {
    const trigger = { prefix: '@' as const, start: 4, query: 'fi' };
    const next = applyScopeCandidate('see @fi now', trigger, 7, { ref: '@file:' });
    expect(next).toEqual({ text: 'see @file: now', caret: 10 });
  });

  test('tab-stops and token badges', () => {
    expect(nextTabStop('Review {{file}} for {{risk}}', 0)).toEqual([7, 15]);
    expect(nextTabStop('Review {{file}} for {{risk}}', 16)).toEqual([20, 28]);
    expect(formatTokenBadge(950)).toBe('950');
    expect(formatTokenBadge(1234)).toBe('1.2k');
    expect(formatTokenBadge(12_345)).toBe('12k');
  });
});

describe('atomic mention pills in the ordered draft', () => {
  const mention = {
    prefix: '@' as const,
    mentionKind: 'file' as const,
    ref: '@file:src/auth.ts',
    label: 'src/auth.ts',
  };

  test('insertMentionAt splits text around the pill; unwrap restores raw text', () => {
    const draft = createOrderedDraft('check @fi please');
    const withPill = insertMentionAt(draft, { partIndex: 0, start: 6, end: 9 }, mention);
    expect(withPill.parts.map((p) => p.kind)).toEqual(['text', 'mention', 'text']);
    expect(draftMentions(withPill)).toHaveLength(1);

    const pillId = withPill.parts[1]?.id ?? '';
    const { state, caret } = unwrapMentionPart(withPill, pillId);
    expect(state.parts).toHaveLength(1);
    const only = state.parts[0];
    expect(only?.kind === 'text' ? only.text : '').toBe('check @file:src/auth.ts please');
    expect(caret).toEqual({ partIndex: 0, offset: 'check @file:src/auth.ts'.length });
  });

  test('toPlainPrompt serializes pills into the user-turn envelope', () => {
    const draft = insertMentionAt(
      insertMentionAt(
        createOrderedDraft('@ex fix @fi'),
        { partIndex: 0, start: 0, end: 3 },
        {
          prefix: '@',
          mentionKind: 'agent',
          ref: '@agent:explore',
          label: 'explore',
        },
      ),
      { partIndex: 1, start: 5, end: 8 },
      mention,
    );
    const prompt = toPlainPrompt(draft);
    expect(prompt).toContain('<delegation_target');
    expect(prompt).toContain('<attached_context');
    const parsed = parseUserTurnEnvelope(prompt);
    expect(parsed.prompt).toBe('@agent:explore fix @file:src/auth.ts');
  });

  test('a draft without pills stays a plain prompt', () => {
    expect(toPlainPrompt(createOrderedDraft('  hello  '))).toBe('hello');
  });

  test('a late resolution for a sent pill never lands on the next pill', () => {
    // First pill, resolution still pending; the send clears the draft (nextSeq restarts).
    const first = insertMentionAt(
      createOrderedDraft('@fi'),
      { partIndex: 0, start: 0, end: 3 },
      mention,
    );
    const firstId = draftMentions(first)[0]?.id ?? '';
    const second = insertMentionAt(
      createOrderedDraft('@fi'),
      { partIndex: 0, start: 0, end: 3 },
      { ...mention, ref: '@file:src/other.ts', label: 'src/other.ts' },
    );
    expect(draftMentions(second)[0]?.id).not.toBe(firstId);
    const released = setMentionResolution(second, firstId, {
      tokenCount: 9,
      secretWarnings: 0,
      content: 'first file body',
    });
    expect(released).toBe(second);
    expect(draftMentions(released)[0]?.content).toBeUndefined();
  });

  test('mid-stream draft identity ignores resolution metadata but not edits', () => {
    const draft = insertMentionAt(
      createOrderedDraft('see @fi'),
      { partIndex: 0, start: 4, end: 7 },
      mention,
    );
    const id = draftMentions(draft)[0]?.id ?? '';
    const sent = midStreamDraftIdentity(draft);
    const resolved = setMentionResolution(draft, id, {
      tokenCount: 3,
      secretWarnings: 0,
      content: 'x',
    });
    expect(toPlainPrompt(resolved)).not.toBe(toPlainPrompt(draft));
    expect(midStreamDraftIdentity(resolved)).toBe(sent);
    const edited = {
      ...resolved,
      parts: resolved.parts.map((p) =>
        p.kind === 'text' && p.text.startsWith(' ') ? { ...p, text: `${p.text} more` } : p,
      ),
    };
    expect(midStreamDraftIdentity(edited)).not.toBe(sent);
  });

  test('replaceDraftText keeps attachments while swapping the text', () => {
    const draft = insertMentionAt(
      createOrderedDraft('x @fi'),
      { partIndex: 0, start: 2, end: 5 },
      mention,
    );
    const next = replaceDraftText(draft, '/review ');
    expect(next.parts.map((p) => p.kind)).toEqual(['text', 'mention']);
    expect(next.parts[0]?.kind === 'text' ? next.parts[0].text : '').toBe('/review ');
  });
});

describe('custom /commands and the arguments bar', () => {
  const specs = [
    { name: 'target', required: true },
    { name: 'depth', default: 'shallow' },
  ];

  test('argument helpers fill defaults and report missing required fields', () => {
    const values = initialArgumentValues(specs);
    expect(values).toEqual({ target: '', depth: 'shallow' });
    expect(missingArgumentNames(specs, values)).toEqual(['target']);
    expect(missingArgumentNames(specs, { ...values, target: 'src' })).toEqual([]);
  });

  test('a custom command hands its call to the runner', () => {
    const calls: unknown[] = [];
    const reg = customCommandRegistration(
      {
        name: 'review:pr',
        source: 'custom',
        template: 'Review {{arguments}} carefully',
      },
      {
        run: (def, call) => calls.push([def.name, call]),
        groups: {
          custom: { id: 'custom', label: () => 'Custom' },
          workflow: { id: 'workflow', label: () => 'Workflows' },
        },
      },
    );
    const registry = createSlashCommandRegistry([reg]);
    expect(registry.match('/review')?.[0]?.entry.command).toBe('review:pr');
    expect(reg.acceptsArgs).toBe(true);
    void reg.run?.({ args: 'src/auth.ts', text: '/review:pr src/auth.ts' });
    expect(calls).toEqual([['review:pr', { args: 'src/auth.ts', text: '/review:pr src/auth.ts' }]]);
  });

  test('ComposerArgumentsBar runs on Enter only when required fields are filled; Esc cancels', () => {
    const submitted: number[] = [];
    const cancelled: number[] = [];
    const [values, setValues] = createSignal<Record<string, string>>(initialArgumentValues(specs));
    const i18n = createI18n('en');
    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ComposerArgumentsBar
          command="review:pr"
          specs={specs}
          values={values()}
          onChange={(name, value) => setValues((v) => ({ ...v, [name]: value }))}
          onSubmit={() => submitted.push(1)}
          onCancel={() => cancelled.push(1)}
        />
      </PrimitiveI18nProvider>
    ));
    const bar = container.querySelector('[data-arguments-bar="review:pr"]') as HTMLElement;
    expect(bar).toBeTruthy();
    const input = bar.querySelector('input') as HTMLInputElement;
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(submitted).toHaveLength(0);
    setValues((v) => ({ ...v, target: 'src' }));
    // IME confirmation Enter never submits.
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(submitted).toHaveLength(0);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(submitted).toHaveLength(1);
    // Enter on a button keeps the button's own action (Cancel must not submit).
    const cancel = [...bar.querySelectorAll('button')].find((b) =>
      /cancel/i.test(b.textContent ?? ''),
    );
    if (cancel) fireEvent.keyDown(cancel, { key: 'Enter' });
    expect(submitted).toHaveLength(1);
    fireEvent.keyDown(bar, { key: 'Escape' });
    expect(cancelled).toHaveLength(1);
  });

  test('a cleared required field with a default runs with the default', () => {
    const withDefault = [{ name: 'dir', required: true, default: 'src' }];
    expect(missingArgumentNames(withDefault, { dir: '' })).toEqual([]);
    expect(applyArgumentDefaults(withDefault, { dir: '' })).toEqual({ dir: 'src' });
    expect(applyArgumentDefaults(withDefault, { dir: 'lib' })).toEqual({ dir: 'lib' });
  });
});

test('the tabs of the @ menu switch on a click without taking the focus, and an empty tab says so', async () => {
  const chosen: string[] = [];
  const i18n = createI18n('en');
  render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <ComposerTriggerPopover
        open
        prefix="@"
        candidates={[]}
        activeIndex={0}
        tab="sessions"
        onTab={(tab) => chosen.push(tab)}
        anchorEl={() => document.body}
        onHover={() => undefined}
        onPick={() => undefined}
        onClose={() => undefined}
      />
    </PrimitiveI18nProvider>
  ));
  const tabs = within(await screen.findByRole('group', { name: 'Kind of context' }));
  expect(tabs.getAllByRole('button').map((tab) => tab.textContent)).toEqual([
    'All',
    'Files',
    'Changes',
    'Running',
    'Agents',
    'Sessions',
  ]);
  expect(tabs.getByRole('button', { name: 'Sessions' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('Nothing here')).toBeTruthy();
  const changes = tabs.getByRole('button', { name: 'Changes' });
  // A canceled mousedown leaves the focus where it was.
  expect(fireEvent.mouseDown(changes)).toBe(false);
  fireEvent.click(changes);
  expect(chosen).toEqual(['changes']);
});

test('the question before a command runs shows each shell command whole and answers yes or no', () => {
  const answers: boolean[] = [];
  const commands = ['git log -5 --oneline', 'bun test\n./packages/shared'];
  const i18n = createI18n('en');
  render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <CommandApprovalDialog
        asked={{ commands, origin: 'project', file: '.usagii/commands/build.md' }}
        onAnswer={(run) => answers.push(run)}
      />
    </PrimitiveI18nProvider>
  ));
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(commands);
  expect(screen.getByText('.usagii/commands/build.md').parentElement?.textContent).toBe(
    'From this project: .usagii/commands/build.md',
  );
  const cancel = screen.getByRole('button', { name: i18n.t('slash.run.cancel') });
  expect(cancel.hasAttribute('data-modal-focus')).toBe(true);
  fireEvent.click(cancel);
  fireEvent.click(screen.getByRole('button', { name: i18n.t('slash.run.confirm') }));
  expect(answers).toEqual([false, true]);
});

describe('QueuedFollowUpStrip', () => {
  const items: QueuedFollowUpItem[] = [
    {
      id: 'q-1',
      threadId: 't-1',
      prompt:
        '<attached_context>\n<context ref="@diff" kind="diff" />\n</attached_context>\n\nship it',
      mode: 'queue',
      status: 'queued',
      createdAt: 1,
    },
    {
      id: 'q-2',
      threadId: 't-1',
      prompt: 'then update docs',
      mode: 'queue',
      status: 'queued',
      createdAt: 2,
    },
  ];

  test('strips envelopes for display and lists every queued prompt with no fold', () => {
    expect(queuedPromptDisplay(items[0]?.prompt ?? '')).toBe('ship it');
    const i18n = createI18n('en');
    const promoted: string[] = [];
    const { container } = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <QueuedFollowUpStrip
          items={items}
          running
          onPromoteToSteer={(id) => {
            promoted.push(id);
          }}
          onCancel={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    expect(container.querySelectorAll('[data-queue-item-id]')).toHaveLength(2);
    expect(container.textContent).toContain('ship it');
    expect(container.textContent).not.toContain('attached_context');
    expect(container.querySelector('[aria-expanded]')).toBeNull();
    const rows = container.querySelectorAll('.ura-cmp-queue-row');
    expect(rows[0]?.querySelector('.ura-cmp-queue-glyph')).not.toBeNull();
    const steer = screen.getAllByRole('button', { name: i18n.t('chat.queue.promoteToSteer') });
    expect(steer).toHaveLength(2);
    fireEvent.click(steer[1] as HTMLElement);
    expect(promoted).toEqual(['q-2']);
  });
});

describe('ComposerAttachMenu', () => {
  const thread = (threadId: string, title: string): ThreadListItem => ({
    threadId,
    title,
    archived: false,
    pinned: false,
    updatedAt: 1,
    activeTurnId: null,
  });

  test('+ attaches a file, references another session from the sub-list, and opens GitHub for either kind', async () => {
    const calls: string[] = [];
    const i18n = createI18n('en');
    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ComposerAttachMenu
          otherSessions={[thread('t-2', 'Auth Refactor Plan')]}
          hasGitRepo
          activeRepoBranch="feat/x"
          onAttachFileClick={() => {
            calls.push('file');
          }}
          onAttachSession={(item) => calls.push(`session:${item.threadId}`)}
          onAttachGithub={(first) => calls.push(first)}
        />
      </PrimitiveI18nProvider>
    ));
    const trigger = screen.getByRole('button', { name: i18n.t('chat.composer.attachMenu') });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Attach file/ }));
    expect(calls).toEqual(['file']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Session/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Auth Refactor Plan' }));
    expect(calls).toEqual(['file', 'session:t-2']);

    fireEvent.click(trigger);
    const pr = await screen.findByRole('menuitem', { name: /Pull Request/ });
    expect(pr.textContent).toContain('feat/x');
    fireEvent.click(pr);
    expect(calls).toEqual(['file', 'session:t-2', 'pr']);

    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: /Git Issue/ }));
    expect(calls).toEqual(['file', 'session:t-2', 'pr', 'issue']);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  test('+ has a row each for context and agents, skills and snippets, which types their sign', async () => {
    const calls: string[] = [];
    const i18n = createI18n('en');
    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ComposerAttachMenu
          otherSessions={[]}
          hasGitRepo
          activeRepoBranch="feat/x"
          onAttachFileClick={() => undefined}
          onAttachSession={() => undefined}
          onAttachGithub={() => undefined}
          onInsertTrigger={(prefix) => calls.push(prefix)}
        />
      </PrimitiveI18nProvider>
    ));
    const trigger = screen.getByRole('button', { name: i18n.t('chat.composer.attachMenu') });
    for (const group of ['context', 'skills', 'snippets'] as const) {
      fireEvent.click(trigger);
      const name = i18n.t(`composer.trigger.group.${group}`);
      fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(name) }));
    }
    expect(calls).toEqual(['@', '$', '#']);
  });

  test('without other sessions or a repo those rows are disabled with a hint and do nothing', async () => {
    const calls: string[] = [];
    const i18n = createI18n('en');
    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ComposerAttachMenu
          otherSessions={[]}
          hasGitRepo={false}
          activeRepoBranch="HEAD"
          onAttachFileClick={() => {
            calls.push('file');
          }}
          onAttachSession={() => calls.push('session')}
          onAttachGithub={(first) => calls.push(first)}
        />
      </PrimitiveI18nProvider>
    ));
    fireEvent.click(screen.getByRole('button', { name: i18n.t('chat.composer.attachMenu') }));
    const session = await screen.findByRole('menuitem', { name: /^Session/ });
    expect(session.getAttribute('aria-disabled')).toBe('true');
    expect(session.textContent).toContain(i18n.t('chat.composer.noOtherSessions'));
    fireEvent.click(session);
    // No sub-list opens: the only menu items are the four top-level rows.
    expect(screen.getAllByRole('menuitem')).toHaveLength(4);

    const pr = screen.getByRole('menuitem', { name: /Pull Request/ });
    expect(pr.getAttribute('aria-disabled')).toBe('true');
    expect(pr.textContent).toContain(i18n.t('chat.composer.noRepo'));
    fireEvent.click(pr);

    const issue = screen.getByRole('menuitem', { name: /Git Issue/ });
    expect(issue.getAttribute('aria-disabled')).toBe('true');
    expect(issue.textContent).toContain(i18n.t('chat.composer.noRepo'));
    fireEvent.click(issue);
    expect(calls).toEqual([]);
  });

  test('opening focuses the first enabled row; arrows wrap, Home/End jump, Escape returns to +', async () => {
    const i18n = createI18n('en');
    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ComposerAttachMenu
          otherSessions={[thread('t-2', 'Auth Refactor Plan')]}
          hasGitRepo
          activeRepoBranch="feat/x"
          onAttachFileClick={() => {}}
          onAttachSession={() => {}}
          onAttachGithub={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    const trigger = screen.getByRole('button', { name: i18n.t('chat.composer.attachMenu') });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const file = await screen.findByRole('menuitem', { name: /Attach file/ });
    const session = screen.getByRole('menuitem', { name: /^Session/ });
    const pr = screen.getByRole('menuitem', { name: /Pull Request/ });
    const issue = screen.getByRole('menuitem', { name: /Git Issue/ });
    await waitFor(() => expect(document.activeElement).toBe(file));
    for (const row of [file, session, pr, issue]) expect(row.getAttribute('tabindex')).toBe('-1');

    // Attach file -> Session -> Pull Request -> Git Issue, wrapping.
    fireEvent.keyDown(file, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(session);
    fireEvent.keyDown(session, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(pr);
    fireEvent.keyDown(pr, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(issue);
    fireEvent.keyDown(issue, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(file);
    fireEvent.keyDown(file, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(issue);
    fireEvent.keyDown(issue, { key: 'Home' });
    expect(document.activeElement).toBe(file);
    fireEvent.keyDown(file, { key: 'End' });
    expect(document.activeElement).toBe(issue);

    fireEvent.keyDown(issue, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);

    // ArrowUp on the trigger opens on the last enabled row; a click open focuses the first.
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /Git Issue/ })),
    );
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /Attach file/ })),
    );
  });
});

describe('review regressions (PR 9, round 3)', () => {
  test('terminal tails start on a whole line; a newline-free tail is omitted', async () => {
    const { terminalTail } = await import('../src/features/composer/bind-mention-providers');
    expect(terminalTail('short\nout')).toBe('short\nout');
    const long = `token=${'v'.repeat(30)}\n${'x'.repeat(7_990)}`;
    expect(terminalTail(long)).toBe('x'.repeat(7_990));
    expect(terminalTail('y'.repeat(9_000))).toBe('');
  });

  test('a file search that fails leaves the other rows of the menu', async () => {
    const registry = createMentionProviderRegistry();
    bindComposerMentionProviders(registry, {
      agents: () => [{ id: 'explore', name: 'Explorer' }],
      searchProject: async () => {
        throw new Error('rg is missing');
      },
    });
    const rows = await registry.search('@', 'expl');
    expect(rows.map((row) => row.ref)).toContain('@agent:explore');
  });

  test('an agent whose name was typed comes before a long list of files', async () => {
    const registry = createMentionProviderRegistry();
    bindComposerMentionProviders(registry, {
      agents: () => [
        { id: 'explore', name: 'Explorer' },
        { id: 'custom-3', name: 'Release checker' },
      ],
      searchProject: async (kind, query) =>
        kind === 'file' ? Array.from({ length: 60 }, (_, i) => `src/${query}-${i}.ts`) : [],
    });
    const rows = await registry.search('@', 'explore');
    expect(rows[0]?.ref).toBe('@agent:explore');
    expect((await registry.search('@', 'checker'))[0]?.ref).toBe('@agent:custom-3');
    expect(rows).toHaveLength(50);
  });

  test('branches are not offered outside a git repo', async () => {
    const registry = createMentionProviderRegistry();
    let inRepo = false;
    bindComposerMentionProviders(registry, { hasGitRepo: () => inRepo });
    expect(await registry.search('@', 'branch:main')).toEqual([]);
    expect((await registry.search('@', 'bra'))[0]).toMatchObject({
      ref: '@branch:',
      disabled: true,
    });
    inRepo = true;
    const inside = await registry.search('@', 'branch:main');
    expect(inside.map((r) => [r.ref, r.disabled])).toEqual([['@branch:main', undefined]]);
  });

  test('mid-stream identity ignores a text split caused by an image insert', () => {
    const base = createOrderedDraft('hello world');
    const split = {
      ...base,
      parts: [
        { id: 'a', kind: 'text' as const, text: 'hello' },
        {
          id: 'img',
          kind: 'image' as const,
          label: 'x.png',
          status: 'pending' as const,
        } as never,
        { id: 'b', kind: 'text' as const, text: ' world' },
      ],
    };
    expect(midStreamDraftIdentity(split)).toBe(midStreamDraftIdentity(base));
  });

  test('a fence opened in an earlier segment suppresses triggers in the active one', async () => {
    const { registry } = makeRegistry();
    const [preceding, setPreceding] = createSignal('```\ncode ');
    let dispose!: () => void;
    const controller = createRoot((d) => {
      dispose = d;
      return createComposerTriggerController({
        registry: () => registry,
        text: () => ' @exp',
        caret: () => 5,
        precedingText: preceding,
      });
    });
    await tick();
    expect(controller.active()).toBeNull();
    setPreceding('plain text ');
    await tick();
    expect(controller.active()?.prefix).toBe('@');
    dispose();
  });
});

describe('review regressions (PR 9, round 4)', () => {
  const terminal = {
    prefix: '@' as const,
    mentionKind: 'terminal' as const,
    ref: '@terminal',
    label: 'Terminal',
  };
  const resolution = { tokenCount: 4, secretWarnings: 0, content: 'captured output' };

  test('a pill resolved after a text edit keeps its content when the edit is undone', () => {
    const pill = insertMentionAt(
      createOrderedDraft('@te'),
      { partIndex: 0, start: 0, end: 3 },
      terminal,
    );
    const id = draftMentions(pill)[0]?.id ?? '';
    const edited = insertTextAt(pill, 'more');
    const resolved = setMentionResolution(edited, id, resolution);
    expect(draftMentions(undo(resolved))[0]?.content).toBe('captured output');
  });

  test('a pill undone before it resolved comes back with its content on redo', () => {
    const pill = insertMentionAt(
      createOrderedDraft('@te'),
      { partIndex: 0, start: 0, end: 3 },
      terminal,
    );
    const id = draftMentions(pill)[0]?.id ?? '';
    const undone = undo(pill);
    expect(draftMentions(undone)).toEqual([]);
    const resolved = setMentionResolution(undone, id, resolution);
    expect(draftMentions(redo(resolved))[0]?.content).toBe('captured output');
  });

  test('a text-only draft that starts with an envelope example is shown as typed', () => {
    const example =
      '<attached_context>\n<context ref="@file:a.ts" kind="file"/>\n</attached_context>\n\nsee';
    const sent = toPlainPrompt(createOrderedDraft(example));
    const parsed = parseUserTurnEnvelope(sent);
    expect(parsed.refs).toEqual([]);
    expect(parsed.prompt).toBe(example);
    expect(toPlainPrompt(createOrderedDraft('hello'))).toBe('hello');
  });

  test('attachment content is trimmed so the turn fits the send limit; the text is kept', () => {
    const pill = insertMentionAt(
      createOrderedDraft('@te look'),
      { partIndex: 0, start: 0, end: 3 },
      terminal,
    );
    const id = draftMentions(pill)[0]?.id ?? '';
    const big = setMentionResolution(pill, id, {
      tokenCount: 6000,
      secretWarnings: 0,
      content: 'あ'.repeat(60_000),
    });
    const wire = toPlainPrompt(big);
    expect(new TextEncoder().encode(wire).length).toBeLessThanOrEqual(USER_TURN_PROMPT_MAX_BYTES);
    const parsed = parseUserTurnEnvelope(wire);
    expect(parsed.prompt).toBe('@terminal look');
    expect(parsed.refs.map((r) => r.ref)).toEqual(['@terminal']);
    expect(parsed.refs[0]?.content?.length ?? 0).toBeGreaterThan(1000);
  });
});
