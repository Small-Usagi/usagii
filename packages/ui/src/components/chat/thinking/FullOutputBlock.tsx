import type { JSX } from '@solidjs/web';
import type { ToolOutputRef } from '@usagii/shared';
import { createEffect, createSignal, createUniqueId, For, Show } from 'solid-js';
import { Button } from '../../../primitives/controls/Button';
import { ShimmerText } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import type { ThinkingStep } from './thinking-steps';

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const trimDecimal = (value: number): string => String(Number.parseFloat(value.toFixed(1)));
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${trimDecimal(bytes / 1024)} KB`;
  return `${trimDecimal(bytes / (1024 * 1024))} MB`;
}

function utf8ByteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

interface RefFullOutputState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly fetched?: string;
  readonly failed: boolean;
  readonly errorMessage?: string;
}

const DEFAULT_REF_STATE: RefFullOutputState = { open: false, loading: false, failed: false };

/**
 * Quiet ghost toggles under a tool row's output that lazily reveal
 * full outputs in second `<pre>`s (variant A). An inline `fullOutput` that
 * differs from `summary` renders immediately; each entry of `outputRefs`
 * (falling back to the singular `outputRef`) gets its own toggle, fetched via
 * `onFetchToolOutput` only on click, cached per digest, and toggled
 * independently. Blocks stack in ref order after the summary `<pre>`.
 */
export function FullOutputBlock(props: {
  readonly step: ThinkingStep;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const preId = createUniqueId();
  const [inlineOpen, setInlineOpen] = createSignal(false);
  const [refStates, setRefStates] = createSignal<Readonly<Record<string, RefFullOutputState>>>({});

  const refs = (): readonly ToolOutputRef[] => {
    const step = props.step;
    const list = step.outputRefs?.length ? step.outputRefs : step.outputRef ? [step.outputRef] : [];
    const seen = new Set<string>();
    const deduped: ToolOutputRef[] = [];
    for (const ref of list) {
      if (seen.has(ref.digest)) continue;
      seen.add(ref.digest);
      deduped.push(ref);
    }
    return deduped;
  };

  const hasInlineFullOutput = (): boolean => {
    const step = props.step;
    return Boolean(step.fullOutput) && step.fullOutput !== step.summary;
  };
  const hasFullOutput = (): boolean => hasInlineFullOutput() || refs().length > 0;

  // Reset the revealed/cache state whenever the step identity or blob refs
  // change (a new inline output supersedes the previous refs and vice versa).
  let lastResetKey: string | undefined;
  createEffect(
    () => JSON.stringify([props.step.id, refs().map((ref) => ref.digest)]),
    (key) => {
      if (lastResetKey === key) return;
      lastResetKey = key;
      setInlineOpen(false);
      setRefStates({});
    },
  );

  const refState = (ref: ToolOutputRef): RefFullOutputState =>
    refStates()[ref.digest] ?? DEFAULT_REF_STATE;
  const patchRefState = (digest: string, patch: Partial<RefFullOutputState>): void => {
    setRefStates((prev) => ({
      ...prev,
      [digest]: { ...(prev[digest] ?? DEFAULT_REF_STATE), ...patch },
    }));
  };
  const isCurrentRef = (stepId: string, digest: string): boolean =>
    props.step.id === stepId && refs().some((ref) => ref.digest === digest);

  const handleRefToggle = async (ref: ToolOutputRef): Promise<void> => {
    const state = refState(ref);
    if (state.loading) return;
    if (state.open) {
      patchRefState(ref.digest, { open: false });
      return;
    }
    if (state.fetched !== undefined) {
      patchRefState(ref.digest, { open: true });
      return;
    }
    const stepId = props.step.id;
    const digest = ref.digest;
    // A retry click clears the previous failure before fetching again.
    patchRefState(digest, { failed: false, errorMessage: undefined });
    const fetcher = props.onFetchToolOutput;
    if (!fetcher) {
      console.error(`Failed to load full tool output for digest ${digest}: no fetcher available`);
      if (isCurrentRef(stepId, digest)) patchRefState(digest, { failed: true });
      return;
    }
    patchRefState(digest, { loading: true });
    try {
      const text = await fetcher(ref);
      // The ref changed (or row was reset) while fetching: drop the stale result.
      if (!isCurrentRef(stepId, digest)) return;
      if (text === undefined) {
        console.error(`Failed to load full tool output for digest ${digest}`);
        patchRefState(digest, { failed: true, errorMessage: undefined });
        return;
      }
      patchRefState(digest, {
        fetched: text,
        open: true,
        failed: false,
        errorMessage: undefined,
      });
    } catch (error) {
      console.error('Failed to load full tool output', error);
      if (isCurrentRef(stepId, digest)) {
        patchRefState(digest, {
          failed: true,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      if (isCurrentRef(stepId, digest)) patchRefState(digest, { loading: false });
    }
  };

  const inlineLabel = (): string => {
    const base = t(inlineOpen() ? 'chat.thinking.hideFullOutput' : 'chat.thinking.showFullOutput');
    const size = props.step.fullOutput ? formatByteSize(utf8ByteLength(props.step.fullOutput)) : '';
    return size ? `${base} · ${size}` : base;
  };

  return (
    <Show when={hasFullOutput()}>
      <Show when={hasInlineFullOutput()}>
        <Button
          variant="ghost"
          size="xs"
          ariaExpanded={inlineOpen()}
          ariaControls={preId}
          onClick={() => {
            setInlineOpen((prev) => !prev);
          }}
        >
          <span>{inlineLabel()}</span>
        </Button>
        <Show when={inlineOpen() && props.step.fullOutput !== undefined}>
          <pre
            id={preId}
            class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary"
          >
            {props.step.fullOutput}
          </pre>
        </Show>
      </Show>
      <For each={refs()}>
        {(ref) => {
          const state = () => refState(ref);
          const refPreId = `${preId}-${ref.digest.replace(/[^A-Za-z0-9_-]/g, '-')}`;
          const label = (): string => {
            const current = state();
            if (current.loading) return t('chat.thinking.loadingFullOutput');
            if (current.failed) return t('chat.thinking.fullOutputFailed');
            const base = t(
              current.open ? 'chat.thinking.hideFullOutput' : 'chat.thinking.showFullOutput',
            );
            const size = formatByteSize(ref.byteLength);
            return size ? `${base} · ${size}` : base;
          };
          return (
            <>
              <Button
                variant="ghost"
                size="xs"
                ariaExpanded={state().open}
                ariaControls={refPreId}
                disabled={state().loading}
                title={state().failed && state().errorMessage ? state().errorMessage : undefined}
                onClick={() => {
                  void handleRefToggle(ref);
                }}
              >
                <ShimmerText active={state().loading}>{label()}</ShimmerText>
              </Button>
              <Show when={state().open && state().fetched !== undefined}>
                <pre
                  id={refPreId}
                  class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary"
                >
                  {state().fetched}
                </pre>
              </Show>
            </>
          );
        }}
      </For>
    </Show>
  );
}
