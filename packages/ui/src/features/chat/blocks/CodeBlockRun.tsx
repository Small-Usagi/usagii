import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import type { CatalogKey, CatalogParams } from '../../../i18n/types';
import {
  type CodeRunView,
  codeBlockRunPrefix,
  type InlineShellSession,
  newCodeBlockRunId,
} from '../../../lib/inline-shell-session';
import { UnstyledButton } from '../../../primitives/controls/UnstyledButton';
import type {
  MarkdownCodeBlockAddon,
  MarkdownCodeBlockContext,
} from '../../../primitives/markdown/MarkdownStream';

/** Fence languages whose code blocks get Run and Open in Terminal. */
export const RUNNABLE_CODE_LANGS: ReadonlySet<string> = new Set([
  'bash',
  'sh',
  'shell',
  'zsh',
  'console',
  'powershell',
  'pwsh',
  'ps1',
  'cmd',
  'bat',
]);

/**
 * The command a fence runs: its text, with a leading `$ ` / `> ` prompt stripped when every
 * non-empty line carries one (a pasted transcript).
 */
export function commandFromFence(code: string): string {
  const lines = code.replace(/\s+$/, '').split('\n');
  const nonEmpty = lines.filter((line) => line.trim().length > 0);
  for (const prompt of ['$ ', '> ', 'PS> ']) {
    if (nonEmpty.length > 0 && nonEmpty.every((line) => line.trimStart().startsWith(prompt))) {
      return lines
        .map((line) => {
          const at = line.indexOf(prompt);
          return at >= 0 ? line.slice(at + prompt.length) : line;
        })
        .join('\n');
    }
  }
  return lines.join('\n');
}

type Translate = (key: CatalogKey, params?: CatalogParams) => string;

export interface CodeBlockRunOptions {
  readonly shell: InlineShellSession;
  readonly threadId: () => string | null;
  readonly turnId: string;
  readonly t: Translate;
  /** Opens (or focuses) a terminal; `cwd` is the run's directory when one is known. */
  readonly onOpenTerminal?: (cwd?: string) => void;
}

/** 13px stroke glyph matching the code block's Wrap / Copy glyphs; decorative (the button is labelled). */
function Glyph(props: { readonly children: JSX.Element }): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  );
}

function PlayGlyph(): JSX.Element {
  return (
    <Glyph>
      <path d="M7 5.5v13l11-6.5L7 5.5Z" />
    </Glyph>
  );
}

function StopGlyph(): JSX.Element {
  return (
    <Glyph>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
    </Glyph>
  );
}

function PromptGlyph(): JSX.Element {
  return (
    <Glyph>
      <path d="m4 7 5 5-5 5" />
      <path d="M12 18h8" />
    </Glyph>
  );
}

function CheckGlyph(): JSX.Element {
  return (
    <Glyph>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Glyph>
  );
}

function CrossGlyph(): JSX.Element {
  return (
    <Glyph>
      <path d="M6 6l12 12M18 6 6 18" />
    </Glyph>
  );
}

function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

interface CodeRunActionsProps {
  readonly view: () => CodeRunView | undefined;
  readonly canRun: () => boolean;
  readonly onRun: () => void;
  readonly onStop: () => void;
  readonly onOpenTerminal?: () => void;
  readonly t: Translate;
}

function CodeRunActions(props: CodeRunActionsProps): JSX.Element {
  const running = createMemo(() => props.view()?.status === 'running');
  return (
    <>
      <Show
        when={running()}
        fallback={
          <UnstyledButton
            variant="code-block-action"
            data-code-action="run"
            disabled={!props.canRun()}
            aria-label={props.t('chat.codeRun.run')}
            data-tooltip={props.t('chat.codeRun.run')}
            onClick={() => props.onRun()}
          >
            <PlayGlyph />
          </UnstyledButton>
        }
      >
        <UnstyledButton
          variant="code-block-action"
          data-code-action="stop"
          aria-label={props.t('chat.codeRun.stop')}
          data-tooltip={props.t('chat.codeRun.stop')}
          onClick={() => props.onStop()}
        >
          <StopGlyph />
        </UnstyledButton>
      </Show>
      <Show when={props.onOpenTerminal}>
        {(open) => (
          <UnstyledButton
            variant="code-block-action"
            data-code-action="terminal"
            aria-label={props.t('chat.codeRun.openTerminal')}
            data-tooltip={props.t('chat.codeRun.openTerminal')}
            onClick={() => open()()}
          >
            <PromptGlyph />
          </UnstyledButton>
        )}
      </Show>
    </>
  );
}

interface CodeRunFooterProps {
  readonly view: () => CodeRunView | undefined;
  readonly onApprove: () => void;
  readonly onToggleInclude: (include: boolean) => void;
  readonly t: Translate;
}

function CodeRunFooter(props: CodeRunFooterProps): JSX.Element {
  const [now, setNow] = createSignal(Date.now());
  const running = createMemo(() => props.view()?.status === 'running');

  createEffect(
    () => running(),
    (isRunning) => {
      if (!isRunning) return;
      const timer = globalThis.setInterval(() => setNow(Date.now()), 100);
      return () => globalThis.clearInterval(timer);
    },
  );

  const tone = createMemo((): 'running' | 'done' | 'failed' => {
    const view = props.view();
    if (!view || view.status === 'running') return 'running';
    return view.status === 'completed' && (view.exitCode ?? 0) === 0 ? 'done' : 'failed';
  });

  const label = createMemo(() => {
    const view = props.view();
    if (!view) return '';
    switch (view.status) {
      case 'running':
        return props.t('chat.codeRun.running');
      case 'completed':
        return view.exitCode && view.exitCode !== 0
          ? props.t('chat.codeRun.exit', { code: view.exitCode })
          : props.t('chat.codeRun.finished');
      case 'aborted':
        return props.t('chat.codeRun.stopped');
      case 'denied':
        return props.t('chat.codeRun.denied');
      case 'pending_approval':
        return props.t('chat.codeRun.needsApproval');
      default:
        return view.exitCode !== null
          ? props.t('chat.codeRun.exit', { code: view.exitCode })
          : props.t('chat.codeRun.failed');
    }
  });

  const elapsed = createMemo(() => {
    const view = props.view();
    if (!view) return '';
    if (view.durationMs !== null && view.status !== 'running')
      return formatSeconds(view.durationMs);
    return formatSeconds(now() - view.startedAt);
  });

  const canApprove = createMemo(() => {
    const view = props.view();
    return Boolean(view?.live && view.status === 'pending_approval');
  });

  const canToggle = createMemo(() => {
    const view = props.view();
    return Boolean(
      view?.live &&
        view.status !== 'running' &&
        view.status !== 'pending_approval' &&
        view.status !== 'denied' &&
        view.attachedToTurnId === null,
    );
  });

  const caption = createMemo(() => {
    const view = props.view();
    if (!view) return '';
    const parts: string[] = [];
    if (view.maskedSecretCount > 0) {
      parts.push(props.t('chat.codeRun.masked', { count: view.maskedSecretCount }));
    }
    if (view.spilledArtifactId) parts.push(props.t('chat.codeRun.spilled'));
    if (view.attachedToTurnId !== null) parts.push(props.t('chat.codeRun.sent'));
    return parts.join(' · ');
  });

  const output = createMemo(() => {
    const view = props.view();
    if (!view) return '';
    return view.output.length > 0 ? view.output : (view.errorMessage ?? '');
  });

  return (
    <div class="ura-code-run" data-open={props.view() ? 'true' : 'false'}>
      <div class="ura-code-run-inner">
        <Show when={props.view()}>
          <div class="ura-code-run-status" data-tone={tone()} role="status" aria-live="polite">
            <Show
              when={tone() === 'running'}
              fallback={tone() === 'done' ? <CheckGlyph /> : <CrossGlyph />}
            >
              <span class="ura-code-run-spinner" aria-hidden="true" />
            </Show>
            <span>{label()}</span>
            <span class="ura-code-run-time">{elapsed()}</span>
            <Show when={caption()}>
              <span class="ura-code-run-caption">{caption()}</span>
            </Show>
            <span class="ura-code-run-spacer" />
            <Show when={canApprove()}>
              <UnstyledButton
                variant="code-block-toggle"
                data-code-action="approve"
                onClick={() => props.onApprove()}
              >
                <PlayGlyph />
                {props.t('chat.codeRun.allowAndRun')}
              </UnstyledButton>
            </Show>
            <Show when={canToggle()}>
              <UnstyledButton
                variant="code-block-toggle"
                data-code-action="include"
                aria-pressed={props.view()?.includeInNextPrompt ? 'true' : 'false'}
                onClick={() => props.onToggleInclude(!props.view()?.includeInNextPrompt)}
              >
                <Show when={props.view()?.includeInNextPrompt}>
                  <CheckGlyph />
                </Show>
                {props.t('chat.codeRun.includeNext')}
              </UnstyledButton>
            </Show>
          </div>
          <Show when={output()}>
            <pre class="ura-code-run-output smart-scroll" data-code-run-output="true">
              {output()}
            </pre>
          </Show>
        </Show>
      </div>
    </div>
  );
}

/**
 * Builds the `codeBlockAddon` for one assistant message: shell fences get Run / Stop and Open in
 * Terminal in the header and, once run, a status row and the terminal output under the code.
 * Runs go through the engine's inline shell runner with a `cb:<turnId>:<index>:<nonce>` id, so a
 * block finds its latest run again after reload.
 */
export function createCodeBlockRunAddon(
  options: CodeBlockRunOptions,
): (ctx: MarkdownCodeBlockContext) => MarkdownCodeBlockAddon | null {
  return (ctx) => {
    const runnable = () => RUNNABLE_CODE_LANGS.has(ctx.lang().toLowerCase());
    const prefix = codeBlockRunPrefix(options.turnId, ctx.index);
    const view = () => options.shell.latest(prefix);
    const canRun = () =>
      ctx.settled() &&
      options.shell.available() &&
      options.threadId() !== null &&
      commandFromFence(ctx.code()).trim().length > 0;
    /** One click starts one run; a second click before the row redraws joins it, not another. */
    let starting = false;
    const run = () => {
      const threadId = options.threadId();
      const current = view();
      if (!threadId || !canRun() || starting) return;
      if (current && (current.status === 'running' || current.status === 'pending_approval'))
        return;
      starting = true;
      void options.shell
        .run({
          threadId,
          command: commandFromFence(ctx.code()),
          runId: newCodeBlockRunId(options.turnId, ctx.index),
        })
        .finally(() => {
          starting = false;
        });
    };
    const stop = () => {
      const current = view();
      if (current) void options.shell.stop(current.threadId, current.runId);
    };
    const approve = () => {
      const current = view();
      if (!current?.live || current.status !== 'pending_approval' || starting) return;
      starting = true;
      void options.shell
        .run({
          threadId: current.threadId,
          command: current.command,
          runId: current.runId,
          approved: true,
        })
        .finally(() => {
          starting = false;
        });
    };
    const openTerminal = options.onOpenTerminal;
    return {
      actions: (
        <Show when={runnable()}>
          <CodeRunActions
            view={view}
            canRun={canRun}
            onRun={run}
            onStop={stop}
            {...(openTerminal ? { onOpenTerminal: () => openTerminal() } : {})}
            t={options.t}
          />
        </Show>
      ),
      footer: (
        <Show when={runnable()}>
          <CodeRunFooter
            view={view}
            t={options.t}
            onApprove={approve}
            onToggleInclude={(include) => {
              const current = view();
              if (current) void options.shell.setInclude(current.threadId, current.runId, include);
            }}
          />
        </Show>
      ),
    };
  };
}
