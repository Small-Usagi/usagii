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
import { BottomDrawerHost } from '../src/primitives/bottom-drawer/BottomDrawerHost';
import { InlineBlockHost } from '../src/primitives/inline-block/InlineBlockHost';
import { createBottomPaneRegistry } from '../src/registries/bottomPaneRegistry';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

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

describe('InlineShellCard UI', () => {
  test('InlineShellCard renders live streamed output, toggles In next prompt, and escalates to BottomDrawerHost on Open in Terminal', () => {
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

    // 2. Toggling `In next prompt` updates aria-pressed and run state.
    const toggleIncludeBtn = host.querySelector(
      'button[aria-label="Include command output in next prompt"]',
    ) as HTMLButtonElement | null;
    expect(toggleIncludeBtn).not.toBeNull();
    expect(toggleIncludeBtn?.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggleIncludeBtn as HTMLButtonElement);
    expect(run().includeInNextPrompt).toBe(false);
    expect(toggleIncludeBtn?.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(toggleIncludeBtn as HTMLButtonElement);
    expect(run().includeInNextPrompt).toBe(true);
    expect(toggleIncludeBtn?.getAttribute('aria-pressed')).toBe('true');

    // 3. Clicking `Open in Terminal` escalates to BottomDrawerHost at cwd.
    const openTermBtn = host.querySelector(
      'button[aria-label="Open in Terminal"]',
    ) as HTMLButtonElement | null;
    expect(openTermBtn).not.toBeNull();
    fireEvent.click(openTermBtn as HTMLButtonElement);

    expect(escalatedCwds()).toEqual(['/workspace/app']);
    expect(host.querySelector('[data-terminal-pane="true"]')).not.toBeNull();
  });
});
