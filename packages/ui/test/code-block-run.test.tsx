import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { INLINE_SHELL_MAX_UI_OUTPUT_BYTES, type InlineShellRun } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import {
  commandFromFence,
  createCodeBlockRunAddon,
} from '../src/features/chat/blocks/CodeBlockRun';
import { translate } from '../src/i18n/catalog';
import type { PayloadOf } from '../src/lib/engine-ipc';
import { createInlineShellSession } from '../src/lib/inline-shell-session';
import { MarkdownStream } from '../src/primitives/markdown';

type ShellEvent = PayloadOf<'shell:event'>['event'];

function fakeIpc() {
  let push: ((event: ShellEvent) => void) | undefined;
  const runs: Array<PayloadOf<'shell:runInline'>> = [];
  const includes: Array<PayloadOf<'shell:setIncludeInPrompt'>> = [];
  let finish: ((run: InlineShellRun) => void) | undefined;
  return {
    runs,
    includes,
    emit: (event: ShellEvent) => push?.(event),
    finish: (run: InlineShellRun) => finish?.(run),
    ipc: {
      subscribeInlineShell: (listener: (event: ShellEvent) => void) => {
        push = listener;
        return () => {
          push = undefined;
        };
      },
      runInlineShell: (input: PayloadOf<'shell:runInline'>) => {
        runs.push(input);
        return new Promise<PayloadOf<'shell:runInline.result'>>((resolve) => {
          finish = (run) => resolve({ run });
        });
      },
      abortInlineShell: async (input: PayloadOf<'shell:abortInline'>) => ({
        ...input,
        aborted: true,
      }),
      setInlineShellInclude: async (input: PayloadOf<'shell:setIncludeInPrompt'>) => {
        includes.push(input);
        return input;
      },
    },
  };
}

const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate('en', key, params);

describe('Run on shell code fences', () => {
  test('commandFromFence strips a transcript prompt only when every line has one', () => {
    expect(commandFromFence('$ git status\n$ ls\n')).toBe('git status\nls');
    expect(commandFromFence('git status\n$ ls')).toBe('git status\n$ ls');
  });

  test('only shell fences get Run; a run streams output, finishes, and toggles In next prompt', async () => {
    const fake = fakeIpc();
    const shell = createInlineShellSession(fake.ipc);
    const addon = createCodeBlockRunAddon({
      shell,
      turnId: 'turn-1',
      t,
      threadId: () => 'thread-1',
    });
    const view = render(() => (
      <MarkdownStream
        content={'```ts\nconst a = 1;\n```\n\n```bash\ngit status --short\n```'}
        codeBlockAddon={addon}
      />
    ));

    const blocks = view.container.querySelectorAll('.ura-code-block');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.querySelector('[data-code-action="run"]')).toBeNull();
    const runBtn = blocks[1]?.querySelector<HTMLButtonElement>('[data-code-action="run"]');
    expect(runBtn).not.toBeNull();

    fireEvent.click(runBtn as HTMLButtonElement);
    flush();
    expect(fake.runs).toHaveLength(1);
    const runId = fake.runs[0]?.runId ?? '';
    expect(runId).toMatch(/^cb:turn-1:\d+:[a-z0-9]+$/);
    expect(fake.runs[0]?.command).toBe('git status --short');
    expect(blocks[1]?.querySelector('[data-code-action="stop"]')).not.toBeNull();

    fake.emit({
      v: 1,
      kind: 'inline_shell_chunk',
      threadId: 'thread-1',
      runId,
      seq: 0,
      stream: 'stdout',
      chunk: ' M src/index.ts',
    });
    flush();
    expect(blocks[1]?.querySelector('[data-code-run-output]')?.textContent).toBe(' M src/index.ts');

    fake.finish({
      runId,
      threadId: 'thread-1',
      command: 'git status --short',
      cwd: '/workspace/app',
      shellTarget: 'bash',
      status: 'completed',
      exitCode: 0,
      output: ' M src/index.ts',
      outputTruncated: false,
      spilledArtifactId: null,
      tokenCount: 4,
      maskedSecretCount: 0,
      includeInNextPrompt: true,
      attachedToTurnId: null,
      durationMs: 1200,
      startedAt: Date.now() - 1200,
      completedAt: Date.now(),
    } as InlineShellRun);
    await Promise.resolve();
    await Promise.resolve();
    flush();

    const status = blocks[1]?.querySelector('.ura-code-run-status');
    expect(status?.getAttribute('data-tone')).toBe('done');
    expect(status?.textContent).toContain('Finished');
    expect(status?.textContent).toContain('1.2s');

    const include = blocks[1]?.querySelector<HTMLButtonElement>('[data-code-action="include"]');
    expect(include?.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(include as HTMLButtonElement);
    await Promise.resolve();
    flush();
    expect(fake.includes).toEqual([{ threadId: 'thread-1', runId, includeInNextPrompt: false }]);
    expect(include?.getAttribute('aria-pressed')).toBe('false');
    view.unmount();
    shell.dispose();
  });

  test('historical non-terminal runs hydrate as terminal failures', () => {
    const fake = fakeIpc();
    const shell = createInlineShellSession(fake.ipc);
    const base = {
      threadId: 'thread-1',
      command: 'sleep 1',
      cwd: '/workspace/app',
      shellTarget: 'bash',
      exitCode: null,
      output: '',
      outputTruncated: false,
      spilledArtifactId: null,
      tokenCount: 0,
      maskedSecretCount: 0,
      includeInNextPrompt: true,
      attachedToTurnId: null,
      durationMs: 0,
      startedAt: 1,
      completedAt: null,
    } as const;
    shell.hydrate([
      { ...base, runId: 'cb:t:0:a', status: 'running' },
      { ...base, runId: 'cb:t:1:a', status: 'pending_approval' },
    ] as unknown as InlineShellRun[]);
    flush();
    const running = shell.latest('cb:t:0:');
    expect(running?.status).toBe('failed');
    expect(running?.live).toBe(false);
    expect(running?.errorMessage).toBeTruthy();
    expect(shell.latest('cb:t:1:')?.status).toBe('failed');
    shell.dispose();
  });

  test('live output is capped at the UI output budget and later chunks are ignored', async () => {
    const fake = fakeIpc();
    const shell = createInlineShellSession(fake.ipc);
    const pending = shell.run({ threadId: 'thread-1', command: 'cat huge', runId: 'cb:t:2:a' });
    const chunk = 'x'.repeat(200_000);
    fake.emit({
      v: 1,
      kind: 'inline_shell_chunk',
      threadId: 'thread-1',
      runId: 'cb:t:2:a',
      seq: 0,
      stream: 'stdout',
      chunk,
    });
    fake.emit({
      v: 1,
      kind: 'inline_shell_chunk',
      threadId: 'thread-1',
      runId: 'cb:t:2:a',
      seq: 1,
      stream: 'stdout',
      chunk,
    });
    fake.emit({
      v: 1,
      kind: 'inline_shell_chunk',
      threadId: 'thread-1',
      runId: 'cb:t:2:a',
      seq: 2,
      stream: 'stdout',
      chunk: 'tail',
    });
    flush();
    expect(shell.latest('cb:t:2:')?.output.length).toBe(INLINE_SHELL_MAX_UI_OUTPUT_BYTES);
    fake.finish({
      runId: 'cb:t:2:a',
      threadId: 'thread-1',
      command: 'cat huge',
      cwd: '/workspace/app',
      shellTarget: 'bash',
      status: 'completed',
      exitCode: 0,
      output: 'final',
      outputTruncated: true,
      spilledArtifactId: null,
      tokenCount: 1,
      maskedSecretCount: 0,
      includeInNextPrompt: true,
      attachedToTurnId: null,
      durationMs: 10,
      startedAt: 1,
      completedAt: 11,
    } as InlineShellRun);
    await pending;
    flush();
    expect(shell.latest('cb:t:2:')?.output).toBe('final');
    shell.dispose();
  });

  test('a link without runInlineShell reports unavailable and records a failed row', async () => {
    const shell = createInlineShellSession({
      subscribeInlineShell: () => () => {},
    } as unknown as Parameters<typeof createInlineShellSession>[0]);
    expect(shell.available()).toBe(false);
    await shell.run({ threadId: 'thread-1', command: 'echo hi', runId: 'cb:t:3:a' });
    flush();
    const view = shell.latest('cb:t:3:');
    expect(view?.status).toBe('failed');
    expect(view?.live).toBe(false);
    expect(view?.errorMessage).toBeTruthy();
    shell.dispose();
  });

  test('renders Run button when a streaming fence gains its bash language tag after mount', () => {
    const fake = fakeIpc();
    const shell = createInlineShellSession(fake.ipc);
    const [content, setContent] = createSignal('```\necho streamed\n');
    const [streaming, setStreaming] = createSignal(true);

    const { container } = render(() => (
      <MarkdownStream
        content={content()}
        isStreaming={streaming()}
        codeBlockAddon={createCodeBlockRunAddon({
          turnId: 'turn-stream',
          threadId: () => 'thread-1',
          shell,
          t: (key) => key,
        })}
      />
    ));
    flush();

    expect(container.querySelector('[data-code-action="run"]')).toBeNull();

    setContent('```bash\necho streamed\n```');
    setStreaming(false);
    flush();

    const runBtn = container.querySelector<HTMLButtonElement>('[data-code-action="run"]');
    expect(runBtn).not.toBeNull();
    expect(runBtn?.disabled).toBe(false);
    shell.dispose();
  });

  test('renders Allow & Run on pending_approval and re-submits the same runId with approved: true', async () => {
    const fake = fakeIpc();
    const shell = createInlineShellSession(fake.ipc);
    const { container } = render(() => (
      <MarkdownStream
        content={'```bash\nrm -rf ./tmp-demo\n```'}
        isStreaming={false}
        codeBlockAddon={createCodeBlockRunAddon({
          turnId: 'turn-approve',
          threadId: () => 'thread-1',
          shell,
          t,
        })}
      />
    ));
    flush();

    const runBtn = container.querySelector<HTMLButtonElement>('[data-code-action="run"]');
    expect(runBtn).not.toBeNull();
    fireEvent.click(runBtn as HTMLButtonElement);
    await Promise.resolve();

    const firstCall = fake.runs[0];
    expect(firstCall).toBeDefined();
    expect(firstCall?.approved).toBeUndefined();

    fake.finish({
      runId: firstCall?.runId ?? '',
      threadId: 'thread-1',
      command: 'rm -rf ./tmp-demo',
      cwd: '/workspace/app',
      shellTarget: 'bash',
      status: 'pending_approval',
      exitCode: null,
      output: '',
      outputTruncated: false,
      spilledArtifactId: null,
      tokenCount: 0,
      maskedSecretCount: 0,
      includeInNextPrompt: true,
      attachedToTurnId: null,
      durationMs: 0,
      startedAt: 100,
      completedAt: null,
    });
    await Promise.resolve();
    await Promise.resolve();
    flush();

    const approveBtn = container.querySelector<HTMLButtonElement>('[data-code-action="approve"]');
    expect(approveBtn).not.toBeNull();
    expect(approveBtn?.textContent).toContain('Allow & Run');

    fireEvent.click(approveBtn as HTMLButtonElement);
    await Promise.resolve();
    flush();

    expect(fake.runs).toHaveLength(2);
    expect(fake.runs[1]).toEqual({
      threadId: 'thread-1',
      command: 'rm -rf ./tmp-demo',
      runId: firstCall?.runId ?? '',
      approved: true,
    });

    shell.dispose();
  });
});
