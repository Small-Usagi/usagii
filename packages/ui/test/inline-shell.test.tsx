import { afterEach, describe, expect, test } from 'bun:test';
import { fireEvent } from '@solidjs/testing-library';
import { render } from '@solidjs/web';
import type { InlineShellRun } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import {
  ensureInlineShellBlock,
  INLINE_SHELL_BLOCK_KIND,
  type InlineShellCardPayload,
} from '../src/features/chat/blocks/InlineShellCard';
import { ComposerBar, detectInlineShellPrefix } from '../src/features/composer/ComposerBar';
import { BottomDrawerHost } from '../src/primitives/bottom-drawer/BottomDrawerHost';
import type { ComposerEditorHandle } from '../src/primitives/editor';
import { InlineBlockHost } from '../src/primitives/inline-block/InlineBlockHost';
import { createBottomPaneRegistry } from '../src/registries/bottomPaneRegistry';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';
import { createMentionProviderRegistry } from '../src/registries/mentionRegistry';

const disposers: Array<() => void> = [];

function mount(factory: () => unknown): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const dispose = render(factory as () => never, host);
  disposers.push(() => {
    dispose();
    host.remove();
  });
  return host;
}

afterEach(() => {
  while (disposers.length > 0) {
    disposers.pop()?.();
  }
});

function makeRun(overrides: Partial<InlineShellRun> = {}): InlineShellRun {
  return {
    runId: 'sh_run_1',
    threadId: 'thread_1',
    command: 'bun test',
    cwd: '/workspace/app',
    shellTarget: 'bash',
    status: 'completed',
    exitCode: 0,
    output: '42 pass\n0 fail',
    outputTruncated: false,
    spilledArtifactId: null,
    tokenCount: 420,
    maskedSecretCount: 0,
    includeInNextPrompt: true,
    attachedToTurnId: null,
    durationMs: 120,
    startedAt: 1000,
    completedAt: 1120,
    ...overrides,
  };
}

describe('Inline Terminal-to-Prompt UI', () => {
  test('>_ toggle, /sh , and !! activate Inline Shell Mode while !file and !diff still trigger local context mentions with zero collision', async () => {
    const mentionRegistry = createMentionProviderRegistry();
    mentionRegistry.register({
      prefix: '!',
      kind: 'context',
      mode: 'named',
      label: 'Local Context',
      search: (query: string) => {
        const rows = [
          {
            id: 'ctx-file',
            prefix: '!' as const,
            ref: '!file:',
            label: 'Files',
            kind: 'file',
            scope: true,
          },
          {
            id: 'ctx-diff',
            prefix: '!' as const,
            ref: '!diff',
            label: 'Working tree diff',
            kind: 'diff',
          },
        ];
        return rows.filter((r) => r.ref.slice(1).startsWith(query));
      },
    });

    const ranCommands: Array<{ command: string; cwd: string }> = [];
    const editorRef: { current: ComposerEditorHandle | null } = { current: null };

    const host = mount(() => (
      <ComposerBar
        id="test-composer"
        registry={mentionRegistry}
        shellCwd="/workspace/usagii"
        shellTarget="wsl2"
        onSubmitTurn={() => {}}
        onRunInlineShell={(command, cwd) => {
          ranCommands.push({ command, cwd });
        }}
        onReady={(h) => {
          editorRef.current = h;
        }}
      />
    ));

    // 1. Pure prefix detection never collides with `!file` or `!diff`.
    expect(detectInlineShellPrefix('!file')).toBeNull();
    expect(detectInlineShellPrefix('!diff')).toBeNull();
    expect(detectInlineShellPrefix('!errors')).toBeNull();
    expect(detectInlineShellPrefix('/sh git status')).toEqual({ initialCommand: 'git status' });
    expect(detectInlineShellPrefix('!!ls -la')).toEqual({ initialCommand: 'ls -la' });

    // 2. Typing `!file` / `!diff` in ComposerEditor stays in chat mode and triggers `!` popover.
    expect(editorRef.current).not.toBeNull();
    editorRef.current?.setText('!diff');
    await new Promise((r) => setTimeout(r, 20));
    flush();

    expect(host.querySelector('[data-composer-shell-mode="false"]')).not.toBeNull();
    expect(host.querySelector('[data-inline-shell-bar="true"]')).toBeNull();

    // 3. Typing `/sh ` at column 0 switches into Inline Shell Mode.
    editorRef.current?.setText('/sh echo hi');
    await new Promise((r) => setTimeout(r, 20));
    flush();

    expect(host.querySelector('[data-composer-shell-mode="true"]')).not.toBeNull();
    expect(host.querySelector('[data-inline-shell-bar="true"]')).not.toBeNull();
    expect(host.textContent).toContain('WSL2');
    expect(host.textContent).toContain('/workspace/usagii');

    // Run the command with Enter (0 LLM tokens).
    const shellInput = host.querySelector('#test-composer-shell') as HTMLInputElement | null;
    expect(shellInput).not.toBeNull();
    expect(shellInput?.value).toBe('echo hi');
    fireEvent.keyDown(shellInput as HTMLInputElement, { key: 'Enter' });
    expect(ranCommands).toEqual([{ command: 'echo hi', cwd: '/workspace/usagii' }]);

    // ArrowUp recalls command history for this workspace.
    fireEvent.keyDown(shellInput as HTMLInputElement, { key: 'ArrowUp' });
    expect((host.querySelector('#test-composer-shell') as HTMLInputElement).value).toBe('echo hi');

    // Esc exits back to chat mode.
    fireEvent.keyDown(shellInput as HTMLInputElement, { key: 'Escape' });
    expect(host.querySelector('[data-composer-shell-mode="false"]')).not.toBeNull();

    // 4. Typing `!!` at column 0 also activates Inline Shell Mode.
    editorRef.current?.setText('!!');
    await new Promise((r) => setTimeout(r, 20));
    flush();
    expect(host.querySelector('[data-composer-shell-mode="true"]')).not.toBeNull();

    // Exit via the active `>_` pill button, then re-enter via the `>_` toggle button.
    const exitBtn = host.querySelector(
      'button[aria-label="Exit Inline Shell Mode"]',
    ) as HTMLButtonElement | null;
    expect(exitBtn).not.toBeNull();
    fireEvent.click(exitBtn as HTMLButtonElement);
    expect(host.querySelector('[data-composer-shell-mode="false"]')).not.toBeNull();

    const toggleBtn = host.querySelector(
      'button[aria-label="Toggle Inline Shell Mode (Mod+Shift+B)"]',
    ) as HTMLButtonElement | null;
    expect(toggleBtn).not.toBeNull();
    fireEvent.click(toggleBtn as HTMLButtonElement);
    expect(host.querySelector('[data-composer-shell-mode="true"]')).not.toBeNull();
  });

  test('keeps the chat draft across a shell-mode round trip and ignores Enter during IME composition', async () => {
    const ranCommands: string[] = [];
    const editorRef: { current: ComposerEditorHandle | null } = { current: null };
    const host = mount(() => (
      <ComposerBar
        id="draft-composer"
        registry={createMentionProviderRegistry()}
        shellCwd="/workspace/usagii"
        onSubmitTurn={() => {}}
        onRunInlineShell={(command) => {
          ranCommands.push(command);
        }}
        onReady={(h) => {
          editorRef.current = h;
        }}
      />
    ));

    editorRef.current?.setText('half-written question');
    await new Promise((r) => setTimeout(r, 20));
    flush();
    const editorBefore = editorRef.current;

    const toggleBtn = host.querySelector(
      'button[aria-label="Toggle Inline Shell Mode (Mod+Shift+B)"]',
    ) as HTMLButtonElement;
    fireEvent.click(toggleBtn);
    expect(host.querySelector('[data-composer-shell-mode="true"]')).not.toBeNull();

    const shellInput = host.querySelector('#draft-composer-shell') as HTMLInputElement;
    fireEvent.input(shellInput, { target: { value: 'git stat' } });
    // Enter that confirms an IME composition must not run the half-typed command.
    fireEvent.keyDown(shellInput, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(shellInput, { key: 'Enter', keyCode: 229 });
    expect(ranCommands).toEqual([]);

    fireEvent.keyDown(shellInput, { key: 'Escape' });
    expect(host.querySelector('[data-composer-shell-mode="false"]')).not.toBeNull();
    // Same editor instance, draft intact.
    expect(editorRef.current).toBe(editorBefore);
    expect(editorRef.current?.getText()).toBe('half-written question');
  });

  test('InlineShellCard renders live streamed output, toggles In next prompt, updates composer pending chip, and escalates to BottomDrawerHost on Open in Terminal', () => {
    const inlineRegistry = createInlineBlockRegistry();
    ensureInlineShellBlock(inlineRegistry);

    const bottomRegistry = createBottomPaneRegistry();
    bottomRegistry.register({
      kind: 'terminal',
      label: 'Terminal',
      allowMultiple: true,
      component: () => <div data-terminal-pane="true">Interactive PTY</div>,
    });

    const [run, setRun] = createSignal<InlineShellRun>(
      makeRun({ status: 'running', exitCode: null, output: '', tokenCount: 420 }),
    );
    const [liveOutput, setLiveOutput] = createSignal('streaming line 1\n');
    const [drawerOpen, setDrawerOpen] = createSignal(false);
    const [escalatedCwds, setEscalatedCwds] = createSignal<string[]>([]);

    const host = mount(() => (
      <div>
        <InlineBlockHost<InlineShellCardPayload>
          id="block-shell-1"
          registry={inlineRegistry}
          kind={INLINE_SHELL_BLOCK_KIND}
          payload={{
            run: run(),
            liveOutput: liveOutput(),
            onToggleIncludeInPrompt: (_id, include) => {
              setRun((prev) => ({ ...prev, includeInNextPrompt: include }));
            },
            onOpenInTerminal: (cwd) => {
              setEscalatedCwds((prev) => [...prev, cwd]);
              setDrawerOpen(true);
            },
          }}
        />

        <ComposerBar
          pendingShellRuns={[run()]}
          onSubmitTurn={() => {}}
          onDismissPendingShellRuns={() => {
            setRun((prev) => ({ ...prev, includeInNextPrompt: false }));
          }}
        />

        <BottomDrawerHost
          open={drawerOpen()}
          registry={bottomRegistry}
          tabs={[{ id: 'term-1', kind: 'terminal', title: 'Terminal' }]}
          activeTabId="term-1"
          onSelectTab={() => {}}
          onCloseTab={() => setDrawerOpen(false)}
          onSpawnTab={() => {}}
        />
      </div>
    ));

    // 1. Live streamed output renders inside InlineBlockHost.
    expect(host.querySelector('[data-inline-shell-output="sh_run_1"]')?.textContent).toContain(
      'streaming line 1',
    );

    // Append another 60Hz streamed chunk and finish run.
    setLiveOutput('streaming line 1\nstreaming line 2\n');
    setRun((prev) => ({
      ...prev,
      status: 'completed',
      exitCode: 0,
      output: 'streaming line 1\nstreaming line 2\n',
    }));
    flush();

    expect(host.querySelector('[data-inline-shell-output="sh_run_1"]')?.textContent).toContain(
      'streaming line 2',
    );

    // 2. Composer pending context chip reflects 1 included command + token count.
    const chip = host.querySelector('[data-inline-shell-pending-chip="true"]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain('1 command in next prompt · 420 tok');

    // 3. Toggling `In next prompt` off removes the pending chip from ComposerBar.
    const toggleIncludeBtn = host.querySelector(
      'button[aria-label="Include command output in next prompt"]',
    ) as HTMLButtonElement | null;
    expect(toggleIncludeBtn).not.toBeNull();
    expect(toggleIncludeBtn?.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggleIncludeBtn as HTMLButtonElement);
    expect(host.querySelector('[data-inline-shell-pending-chip="true"]')).toBeNull();
    expect(toggleIncludeBtn?.getAttribute('aria-pressed')).toBe('false');

    // Toggling back on restores the pending chip.
    fireEvent.click(toggleIncludeBtn as HTMLButtonElement);
    expect(host.querySelector('[data-inline-shell-pending-chip="true"]')).not.toBeNull();

    // 4. Clicking `Open in Terminal` escalates to BottomDrawerHost at cwd.
    const openTermBtn = host.querySelector(
      'button[aria-label="Open in Terminal"]',
    ) as HTMLButtonElement | null;
    expect(openTermBtn).not.toBeNull();
    fireEvent.click(openTermBtn as HTMLButtonElement);

    expect(escalatedCwds()).toEqual(['/workspace/app']);
    expect(host.querySelector('[data-terminal-pane="true"]')).not.toBeNull();
  });
});
