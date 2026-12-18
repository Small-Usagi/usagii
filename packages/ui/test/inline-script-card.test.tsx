import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { InlineScriptRun, MacroDescriptor } from '@usagii/shared';
import { createRoot, createSignal, flush } from 'solid-js';
import {
  INLINE_SCRIPT_BLOCK_KIND,
  type InlineScriptCardPayload,
  registerInlineScriptBlock,
} from '../src/features/chat/blocks/InlineScriptCard';
import { bindMacroSlashCommands } from '../src/lib/macro-slash-commands';
import { InlineBlockHost } from '../src/primitives/inline-block/InlineBlockHost';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

describe('/macro: autocomplete & <InlineScriptCard />', () => {
  test('1. /macro: autocomplete lists discovered macros with descriptions and triggers script:runMacro', () => {
    const registry = createSlashCommandRegistry();
    const invoked: Array<{ name: string; args: string }> = [];

    const macros: MacroDescriptor[] = [
      {
        name: 'check-types',
        description: 'Run tsc and summarize errors',
        source: 'repo',
        filePath: '/repo/.uraura/macros/check-types.js',
      },
      {
        name: 'git-brief',
        description: 'Show compact git status & diff stat',
        source: 'global',
        filePath: '/home/.uraura/macros/git-brief.js',
      },
    ];

    const dispose = createRoot((d) => {
      const [macroList] = createSignal<readonly MacroDescriptor[]>(macros);
      bindMacroSlashCommands({
        registry,
        macros: macroList,
        runMacro: (name, args) => {
          invoked.push({ name, args });
        },
      });
      return d;
    });
    flush();

    const matches = registry.match('/macro:');
    expect(matches).not.toBeNull();
    expect(matches?.map((m) => m.entry.command)).toEqual(['macro:check-types', 'macro:git-brief']);
    expect(matches?.[0]?.entry.description?.()).toBe('Run tsc and summarize errors');

    const resolved = registry.resolve('/macro:check-types --strict');
    expect(resolved).not.toBeNull();
    expect(resolved?.entry.command).toBe('macro:check-types');
    expect(resolved?.args).toBe('--strict');
    void resolved?.entry.run?.({ args: resolved.args, text: '/macro:check-types --strict' });
    expect(invoked).toEqual([{ name: 'check-types', args: '--strict' }]);

    dispose();
  });

  test('2. <InlineScriptCard /> renders output, vm/io telemetry badge, host call count, and toggles In next prompt', () => {
    const blockRegistry = createInlineBlockRegistry();
    registerInlineScriptBlock(blockRegistry);

    const toggled: Array<{ runId: string; include: boolean }> = [];
    const [include, setInclude] = createSignal(true);

    const buildRun = (): InlineScriptRun => ({
      runId: 'macro-1',
      threadId: 'thread-1',
      kind: 'macro',
      name: 'check-types',
      description: 'Run tsc and summarize errors',
      args: '--noEmit',
      status: 'completed',
      output: '{\n  "errors": 0\n}',
      outputTruncated: false,
      tokenCount: 12,
      maskedSecretCount: 0,
      includeInNextPrompt: include(),
      attachedToTurnId: null,
      telemetry: {
        vmDurationMs: 4,
        hostIoDurationMs: 38,
        hostCallCount: 3,
        spilledArtifactId: null,
      },
      startedAt: 1000,
      completedAt: 1042,
    });

    const { container, unmount } = render(() => (
      <InlineBlockHost
        registry={blockRegistry}
        id="block-script-1"
        kind={INLINE_SCRIPT_BLOCK_KIND}
        payload={
          {
            run: buildRun(),
            onToggleIncludeInPrompt: (runId, next) => {
              toggled.push({ runId, include: next });
              setInclude(next);
            },
          } satisfies InlineScriptCardPayload
        }
      />
    ));

    expect(container.textContent).toContain('/macro:check-types --noEmit');
    expect(container.textContent).toContain('vm 4ms · io 38ms');
    expect(container.textContent).toContain('3 host calls');
    expect(container.textContent).toContain('"errors": 0');

    const toggleBtn = container.querySelector(
      'button[aria-label="Include script output in next prompt"]',
    ) as HTMLButtonElement | null;
    expect(toggleBtn).not.toBeNull();
    if (!toggleBtn) throw new Error('expected toggle button');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggleBtn);
    expect(toggled).toEqual([{ runId: 'macro-1', include: false }]);
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

    unmount();
  });
});
