import type { JSX } from '@solidjs/web';
import {
  envelopeSlotForPrefix,
  type InlineShellRun,
  type InlineShellTarget,
  type SendQueueMode,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import { Badge, Input } from '../../components/primitives';
import { cn } from '../../lib/cn';
import { PillButton } from '../../primitives/controls/PillButton';
import {
  type AttachedChip,
  ComposerEditor,
  type ComposerEditorHandle,
  type EditorTriggerMatch,
  type InsertChipInput,
  type SerializedComposerTurn,
} from '../../primitives/editor';
import {
  createFormatForDisplay,
  createHotkey,
  useOptionalAppHotkeys,
} from '../../primitives/hotkeys';
import { CornerDownLeft, SquareTerminal, X } from '../../primitives/icon';
import { appHotkeys } from '../../registries/appHotkeys';
import type { MentionCandidate, MentionProviderRegistry } from '../../registries/mentionRegistry';
import { ComposerTriggerPopover } from './ComposerTriggerPopover';

export interface ComposerTurnEnvelopes {
  readonly text: string;
  readonly chips: readonly AttachedChip[];
  readonly attachedContext: readonly AttachedChip[];
  readonly activeSkills: readonly AttachedChip[];
  readonly delegationTargets: readonly AttachedChip[];
  readonly queueMode?: SendQueueMode;
}

export interface ComposerBarProps {
  readonly id?: string;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly queueMode?: SendQueueMode;
  readonly initialText?: string;
  readonly registry?: MentionProviderRegistry;
  readonly class?: string;
  readonly onDraftChange?: (turn: SerializedComposerTurn) => void;
  readonly onSubmitTurn: (envelopes: ComposerTurnEnvelopes) => void;
  readonly onReady?: (handle: ComposerEditorHandle) => void;
  /** Active working directory for Inline Shell Mode (defaults to workspace root). */
  readonly shellCwd?: string;
  /** Shell target badge displayed in Inline Shell Mode (`WSL2` / `PowerShell` / `Bash`). */
  readonly shellTarget?: InlineShellTarget;
  /** Runs currently marked `includeInNextPrompt === true` and not yet consumed by a turn. */
  readonly pendingShellRuns?: readonly InlineShellRun[];
  /** Invoked when the user submits a command in Inline Shell Mode (0 LLM tokens). */
  readonly onRunInlineShell?: (command: string, cwd: string) => void | Promise<void>;
  /** Invoked when the user dismisses the pending inline shell context chip above ComposerBar. */
  readonly onDismissPendingShellRuns?: () => void;
  /** Controlled or initial Inline Shell Mode state. */
  readonly inlineShellMode?: boolean;
  readonly onInlineShellModeChange?: (active: boolean) => void;
}

/** Cross-platform `Mod` modifier check (`Cmd` on macOS, `Ctrl` on Windows/Linux). */
export function isModKey(event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>): boolean {
  return event.metaKey || event.ctrlKey;
}

/**
 * Pure helper detecting the two column-0 Inline Shell Mode entry prefixes (`/sh ` and `!!`)
 * while strictly leaving single `!` (`!file`, `!diff`, `!errors`, `!terminal`) untouched.
 */
export function detectInlineShellPrefix(text: string): { readonly initialCommand: string } | null {
  if (text.startsWith('/sh ')) {
    return { initialCommand: text.slice(4) };
  }
  if (text.startsWith('!!')) {
    return { initialCommand: text.slice(2).replace(/^\s+/, '') };
  }
  return null;
}

function formatShellTargetLabel(target: InlineShellTarget | undefined): string {
  switch (target) {
    case 'wsl2':
      return 'WSL2';
    case 'powershell':
      return 'PowerShell';
    case 'cmd':
      return 'CMD';
    case 'sh':
      return 'sh';
    default:
      return 'Bash';
  }
}

/**
 * Splits a serialized `{ text, chips }` turn into structured `<attached_context>`,
 * `<active_skill>`, and `<delegation_target>` envelopes for engine submission.
 */
export function buildComposerTurnEnvelopes(
  turn: SerializedComposerTurn,
  queueMode?: SendQueueMode,
): ComposerTurnEnvelopes {
  const attachedContext: AttachedChip[] = [];
  const activeSkills: AttachedChip[] = [];
  const delegationTargets: AttachedChip[] = [];

  for (const chip of turn.chips) {
    const slot = envelopeSlotForPrefix(chip.prefix);
    if (slot === 'attached_context') {
      attachedContext.push(chip);
    } else if (slot === 'active_skill') {
      activeSkills.push(chip);
    } else if (slot === 'delegation_target') {
      delegationTargets.push(chip);
    }
  }

  return {
    text: turn.text,
    chips: turn.chips,
    attachedContext,
    activeSkills,
    delegationTargets,
    ...(queueMode !== undefined ? { queueMode } : {}),
  };
}

/**
 * @feature ComposerBar
 * @invariants
 * - Composes the vanilla Lexical `<ComposerEditor />` primitive with `<ComposerTriggerPopover />`
 *   (`@`, `/`, `$`, `#`, `!` 5-trigger grammar) and collision-free **Inline Shell Mode** (`>_`
 *   `<PillButton />`, `Mod+Shift+B`, `/sh ` at col 0, or `!!` at col 0 — never hijacking single `!`).
 * - Renders a compact dismissible pending context chip above the bar whenever 1+ inline shell runs
 *   have `includeInNextPrompt === true` and `attachedToTurnId === null`.
 * - Zero raw `<button>`/`<input>` elements, zero `classList`, zero hardcoded hex/px literals.
 * @consumers `<Composer />`, `ChatWorkspace`, `packages/ui/test/composer-triggers.test.tsx`,
 *   `packages/ui/test/inline-shell.test.tsx`
 */
export function ComposerBar(props: ComposerBarProps): JSX.Element {
  const [anchorEl, setAnchorEl] = createSignal<HTMLElement | null>(null);
  const [activeTrigger, setActiveTrigger] = createSignal<EditorTriggerMatch | null>(null);
  const [candidates, setCandidates] = createSignal<readonly MentionCandidate[]>([]);
  const [activeIndex, setActiveIndex] = createSignal(0);
  const [dismissedKey, setDismissedKey] = createSignal<string | null>(null);

  // Inline Shell Mode state
  const [localShellMode, setLocalShellMode] = createSignal(false);
  const [shellCommand, setShellCommand] = createSignal('');
  const [historyByCwd, setHistoryByCwd] = createSignal<Record<string, readonly string[]>>({});
  const [historyCursor, setHistoryCursor] = createSignal(-1);
  const [shellInputEl, setShellInputEl] = createSignal<HTMLInputElement | null>(null);

  let editorHandle: ComposerEditorHandle | null = null;
  let searchSeq = 0;

  const isShellMode = createMemo(() =>
    props.inlineShellMode !== undefined ? props.inlineShellMode : localShellMode(),
  );

  const activeCwd = createMemo(() => props.shellCwd ?? '.');

  const activePendingShellRuns = createMemo(() =>
    (props.pendingShellRuns ?? []).filter(
      (run) => run.includeInNextPrompt && run.attachedToTurnId === null,
    ),
  );

  const pendingShellTokenTotal = createMemo(() =>
    activePendingShellRuns().reduce((sum, run) => sum + run.tokenCount, 0),
  );

  const setShellMode = (next: boolean, initialCmd?: string): void => {
    if (props.inlineShellMode === undefined) {
      setLocalShellMode(next);
    }
    props.onInlineShellModeChange?.(next);
    if (next) {
      setActiveTrigger(null);
      setCandidates([]);
      setHistoryCursor(-1);
      if (initialCmd !== undefined) {
        setShellCommand(initialCmd);
      }
      queueMicrotask(() => {
        shellInputEl()?.focus();
      });
    } else {
      setHistoryCursor(-1);
      queueMicrotask(() => {
        editorHandle?.focus();
      });
    }
  };

  const effectiveHotkeys = useOptionalAppHotkeys();
  const formatForDisplay = createFormatForDisplay();
  const inlineShellShortcut = (): string | undefined => {
    const entry =
      effectiveHotkeys()?.['composer.inlineShell'] ?? appHotkeys['composer.inlineShell'];
    return entry && entry.hotkey !== null ? formatForDisplay(entry.hotkey) : undefined;
  };
  const inlineShellAriaLabel = (): string => {
    const sc = inlineShellShortcut();
    return sc ? `Toggle Inline Shell Mode (${sc})` : 'Toggle Inline Shell Mode';
  };
  const inlineShellTitle = (): string => {
    const sc = inlineShellShortcut();
    return sc
      ? `Run shell command inline (${sc}, /sh , or !!)`
      : 'Run shell command inline (/sh , or !!)';
  };

  // Mod+Shift+B shortcut while mounted inside ComposerBar via canonical appHotkeys manifest.
  createHotkey(
    appHotkeys['composer.inlineShell'],
    () => {
      setShellMode(!isShellMode());
    },
    () => ({ target: anchorEl() ?? null, enabled: !props.disabled }),
  );

  const triggerKey = createMemo(() => {
    const t = activeTrigger();
    return t ? `${t.prefix}:${t.start}:${t.query}` : null;
  });

  const popoverOpen = createMemo(() => {
    if (isShellMode()) return false;
    const key = triggerKey();
    return key !== null && key !== dismissedKey() && candidates().length > 0;
  });

  createEffect(
    () => [activeTrigger(), props.registry, isShellMode()] as const,
    ([trigger, registry, shellActive]) => {
      const seq = ++searchSeq;
      setActiveIndex(0);
      if (!trigger || !registry || shellActive) {
        setCandidates([]);
        return;
      }
      void registry
        .search(trigger.prefix, trigger.query, 20)
        .then((rows) => {
          if (seq !== searchSeq) return;
          setCandidates(rows);
        })
        .catch(() => {
          if (seq !== searchSeq) return;
          setCandidates([]);
        });
    },
  );

  const pickCandidate = (candidate: MentionCandidate): void => {
    const trigger = activeTrigger();
    if (!editorHandle || !trigger || candidate.disabled) return;
    if (candidate.scope) {
      // Scope rows (`!file:`) drill in: keep the token editable so the scoped search continues.
      editorHandle.replaceTriggerText(candidate.ref, trigger);
      return;
    }
    const chipInput: InsertChipInput = {
      prefix: trigger.prefix,
      // `ref` already carries its trigger prefix (e.g. `!diff`).
      rawText: candidate.ref,
      label: candidate.label,
      kind: candidate.kind,
      ...(candidate.estimatedTokens !== undefined ? { tokenCount: candidate.estimatedTokens } : {}),
    };
    editorHandle.insertChip(chipInput, trigger);
    setActiveTrigger(null);
    setCandidates([]);
  };

  const handlePopoverKeyDown = (event: KeyboardEvent): boolean => {
    const list = candidates();
    if (event.key === 'Escape') {
      setDismissedKey(triggerKey());
      return true;
    }
    if (list.length === 0) return false;
    if (event.key === 'ArrowDown') {
      setActiveIndex((i) => (i + 1) % list.length);
      return true;
    }
    if (event.key === 'ArrowUp') {
      setActiveIndex((i) => (i - 1 + list.length) % list.length);
      return true;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      const picked = list[activeIndex()];
      if (picked) {
        pickCandidate(picked);
        return true;
      }
    }
    return false;
  };

  const handleSubmit = (turn: SerializedComposerTurn): void => {
    if (turn.text.trim().length === 0 && turn.chips.length === 0) return;
    const mode = props.busy ? (props.queueMode ?? 'steer') : undefined;
    props.onSubmitTurn(buildComposerTurnEnvelopes(turn, mode));
    editorHandle?.clear();
  };

  const submitInlineShellCommand = (): void => {
    const cmd = shellCommand().trim();
    if (!cmd || props.disabled) return;
    const cwd = activeCwd();
    setHistoryByCwd((prev) => {
      const existing = prev[cwd] ?? [];
      const next = existing[existing.length - 1] === cmd ? existing : [...existing, cmd];
      return { ...prev, [cwd]: next };
    });
    setHistoryCursor(-1);
    setShellCommand('');
    void props.onRunInlineShell?.(cmd, cwd);
  };

  const handleShellInputKeyDown = (event: KeyboardEvent): void => {
    // Keys that confirm or cancel an IME composition belong to the IME, not the shell input.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setShellMode(false);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitInlineShellCommand();
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const hist = historyByCwd()[activeCwd()] ?? [];
      if (hist.length === 0) return;
      event.preventDefault();
      const cur = historyCursor();
      if (event.key === 'ArrowUp') {
        const nextIdx = cur === -1 ? hist.length - 1 : Math.max(0, cur - 1);
        setHistoryCursor(nextIdx);
        setShellCommand(hist[nextIdx] ?? '');
      } else {
        if (cur === -1) return;
        const nextIdx = cur + 1;
        if (nextIdx >= hist.length) {
          setHistoryCursor(-1);
          setShellCommand('');
        } else {
          setHistoryCursor(nextIdx);
          setShellCommand(hist[nextIdx] ?? '');
        }
      }
    }
  };

  return (
    <div
      ref={setAnchorEl}
      data-composer-shell-mode={isShellMode() ? 'true' : 'false'}
      class={cn('flex flex-col gap-2', props.class)}
    >
      <Show when={activePendingShellRuns().length > 0}>
        <div data-inline-shell-pending-chip="true" class="flex items-center gap-2">
          <span class="ura-inline-shell-chip">
            <SquareTerminal class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>
              {activePendingShellRuns().length}{' '}
              {activePendingShellRuns().length === 1 ? 'command' : 'commands'} in next prompt ·{' '}
              {pendingShellTokenTotal()} tok
            </span>
            <Show when={props.onDismissPendingShellRuns}>
              <PillButton
                variant="ghost"
                size="xs"
                iconOnly
                ariaLabel="Remove inline shell commands from next prompt"
                onClick={() => props.onDismissPendingShellRuns?.()}
              >
                <X class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              </PillButton>
            </Show>
          </span>
        </div>
      </Show>

      {/* The editor stays mounted (hidden) in shell mode so its draft text and chips survive. */}
      <div
        hidden={isShellMode()}
        data-composer-editor-row="true"
        class={isShellMode() ? 'hidden' : 'flex items-start gap-2'}
      >
        <div class="flex-1 min-w-0">
          <ComposerTriggerPopover
            open={popoverOpen()}
            prefix={activeTrigger()?.prefix ?? null}
            candidates={candidates()}
            activeIndex={activeIndex()}
            anchorEl={() => anchorEl() ?? undefined}
            onHover={setActiveIndex}
            onPick={pickCandidate}
            onClose={() => setDismissedKey(triggerKey())}
          />

          <ComposerEditor
            id={props.id}
            placeholder={props.placeholder}
            ariaLabel={props.ariaLabel}
            disabled={props.disabled}
            initialText={props.initialText}
            popoverOpen={popoverOpen()}
            onTriggerChange={setActiveTrigger}
            onTextChange={(text) => {
              const detected = detectInlineShellPrefix(text);
              if (detected) {
                editorHandle?.clear();
                setShellMode(true, detected.initialCommand);
                return;
              }
              if (editorHandle) {
                props.onDraftChange?.(editorHandle.getSerializedTurn());
              }
            }}
            onChipsChange={() => {
              if (editorHandle) {
                props.onDraftChange?.(editorHandle.getSerializedTurn());
              }
            }}
            onPopoverKeyDown={handlePopoverKeyDown}
            onSubmit={handleSubmit}
            onReady={(h) => {
              editorHandle = h;
              props.onReady?.(h);
            }}
          />
        </div>

        <PillButton
          variant="secondary"
          size="sm"
          disabled={props.disabled}
          ariaLabel={inlineShellAriaLabel()}
          ariaPressed={false}
          title={inlineShellTitle()}
          onClick={() => setShellMode(true)}
        >
          <SquareTerminal class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span class="font-code">&gt;_</span>
        </PillButton>
      </div>

      <Show when={isShellMode()}>
        <div data-inline-shell-bar="true" class="ura-inline-shell-bar">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 min-w-0">
              <Badge tone="accent">
                <SquareTerminal class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                <span>{formatShellTargetLabel(props.shellTarget)}</span>
              </Badge>
              <span
                data-inline-shell-cwd="true"
                class="text-caption font-code text-fg-muted truncate"
                title={activeCwd()}
              >
                {activeCwd()}
              </span>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <span class="text-caption text-fg-muted">0 LLM tokens · Esc to exit</span>
              <PillButton
                variant="primary"
                size="xs"
                ariaLabel="Exit Inline Shell Mode"
                ariaPressed={true}
                onClick={() => setShellMode(false)}
              >
                <span class="font-code">&gt;_</span>
              </PillButton>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <div class="flex-1 min-w-0">
              <Input
                id={props.id ? `${props.id}-shell` : 'inline-shell-input'}
                label="Inline shell command"
                hideLabel
                monospace
                spellcheck={false}
                autocomplete="off"
                disabled={props.disabled}
                value={shellCommand()}
                placeholder="Run command (e.g. git status, bun test)…"
                onInput={(value) => {
                  setHistoryCursor(-1);
                  setShellCommand(value);
                }}
                onKeyDown={handleShellInputKeyDown}
                inputRef={setShellInputEl}
              />
            </div>

            <PillButton
              variant="primary"
              size="sm"
              disabled={props.disabled || shellCommand().trim().length === 0}
              ariaLabel="Run inline shell command"
              onClick={submitInlineShellCommand}
            >
              <CornerDownLeft class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Run</span>
            </PillButton>
          </div>
        </div>
      </Show>
    </div>
  );
}
