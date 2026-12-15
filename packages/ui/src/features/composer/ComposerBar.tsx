import type { JSX } from '@solidjs/web';
import { envelopeSlotForPrefix, type SendQueueMode } from '@usagii/shared';
import { createEffect, createMemo, createSignal } from 'solid-js';
import {
  type AttachedChip,
  ComposerEditor,
  type ComposerEditorHandle,
  type EditorTriggerMatch,
  type InsertChipInput,
  type SerializedComposerTurn,
} from '../../primitives/editor';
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
 * Feature composer bar composing the vanilla Lexical `<ComposerEditor />` primitive with
 * `<ComposerTriggerPopover />` (`<GlassPopover />` + `<CommandList />`), `MentionProviderRegistry`,
 * external `⊕` chip insertion, Steer/Queue mode forwarding, and dual `{ text, chips }` envelopes.
 */
export function ComposerBar(props: ComposerBarProps): JSX.Element {
  const [anchorEl, setAnchorEl] = createSignal<HTMLElement | null>(null);
  const [activeTrigger, setActiveTrigger] = createSignal<EditorTriggerMatch | null>(null);
  const [candidates, setCandidates] = createSignal<readonly MentionCandidate[]>([]);
  const [activeIndex, setActiveIndex] = createSignal(0);
  const [dismissedKey, setDismissedKey] = createSignal<string | null>(null);

  let editorHandle: ComposerEditorHandle | null = null;
  let searchSeq = 0;

  const triggerKey = createMemo(() => {
    const t = activeTrigger();
    return t ? `${t.prefix}:${t.start}:${t.query}` : null;
  });

  const popoverOpen = createMemo(() => {
    const key = triggerKey();
    return key !== null && key !== dismissedKey() && candidates().length > 0;
  });

  createEffect(
    () => [activeTrigger(), props.registry] as const,
    ([trigger, registry]) => {
      const seq = ++searchSeq;
      setActiveIndex(0);
      if (!trigger || !registry) {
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

  return (
    <div ref={setAnchorEl} class={props.class}>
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
        onTextChange={() => {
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
  );
}
