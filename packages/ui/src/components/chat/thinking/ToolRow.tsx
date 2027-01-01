import type { JSX } from '@solidjs/web';
import type { ToolOutputRef } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { FileTypeIcon, Globe } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { useChatDetail } from '../chat-detail';
import { CommandPanel } from './CommandPanel';
import { FullOutputBlock } from './FullOutputBlock';
import { type ThinkingStep, visibleThinkingChips } from './thinking-steps';
import { toolRowTitle } from './tool-row-title';
import { WorkKindIcon } from './WorkKindIcon';
import { WorkRowFrame } from './WorkRowFrame';
import { formatWorkTime } from './work-words';

export interface ToolRowActions {
  readonly onOpenFile?: (path: string) => void;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}

/** Whole seconds while a step runs; with a decimal once it is done, or in minutes after the first. */
export function stepTime(
  t: ReturnType<typeof usePrimitiveTranslate>,
  step: ThinkingStep,
  now: number,
): string | undefined {
  if (step.state === 'current') {
    return step.startedAt === undefined ? undefined : formatWorkTime(t, now - step.startedAt);
  }
  if (step.durationMs === undefined) return undefined;
  return step.durationMs < 60_000
    ? `${Math.max(0.1, step.durationMs / 1000).toFixed(1)}s`
    : formatWorkTime(t, step.durationMs);
}
/** What went wrong with a step, for its warning mark. */
export function stepFailure(
  t: ReturnType<typeof usePrimitiveTranslate>,
  step: ThinkingStep,
): string | undefined {
  if (!step.failed) return undefined;
  return step.exitCode
    ? t('chat.work.failedExit', { code: step.exitCode })
    : t('chat.thinking.failed');
}

/** A name that opens its file; plain text when nothing can open it. */
function FileLink(props: {
  readonly path?: string;
  readonly label: string;
  readonly class: string;
  readonly icon: JSX.Element;
  readonly onOpen?: (path: string) => void;
}): JSX.Element {
  const opens = () => Boolean(props.path && props.onOpen);
  const open = (event: Event): void => {
    if (!props.path || !props.onOpen) return;
    event.stopPropagation();
    props.onOpen(props.path);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it takes role="link" and tabindex whenever it opens a file
    <span
      class={opens() ? `${props.class} ura-tool-row-file-link` : props.class}
      role={opens() ? 'link' : undefined}
      tabindex={opens() ? 0 : undefined}
      title={props.path}
      onClick={open}
      onKeyDown={(event) => {
        if (!opens() || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        open(event);
      }}
    >
      {props.icon}
      <span class="truncate">{props.label}</span>
    </span>
  );
}

/** One tool call, or back-to-back reads or searches, in a work group. */
export function ToolRow(
  props: ToolRowActions & { readonly step: ThinkingStep; readonly now: number },
): JSX.Element {
  const t = usePrimitiveTranslate();
  const detail = useChatDetail();
  const [override, setOverride] = createSignal<boolean>();
  const open = () => override() ?? detail().chatDetail === 'verbose';
  const [allChips, setAllChips] = createSignal(false);
  const chips = createMemo(() => visibleThinkingChips(props.step.chips, allChips()));
  const running = () => props.step.state === 'current';
  const isCommand = () => props.step.kind === 'execute';

  const titled = createMemo(() => (props.step.action ? toolRowTitle(props.step, t) : undefined));
  const title = createMemo((): { verb: string; target?: string; filePath?: string } => {
    const named = titled();
    if (named) return { ...named, filePath: named.filePath ?? props.step.filePath };
    const { kind, chips: files, count, text, value, filePath, description } = props.step;
    if (kind === 'other' && /^skill$/i.test(text ?? '')) {
      const verb = t(running() ? 'chat.work.usingSkill' : 'chat.work.usedSkill');
      return { verb, target: description ?? t('chat.work.aSkill') };
    }
    if (kind === 'read') {
      const verb = t(running() ? 'chat.thinking.verbReading' : 'chat.thinking.verbRead');
      const only = count === 1 ? files[0] : undefined;
      if (only?.label) return { verb, target: only.label, filePath: filePath ?? only.detail };
      return {
        verb,
        target: count === undefined ? text : String(count),
      };
    }
    if (kind === 'edit') {
      const verb = t(running() ? 'chat.thinking.verbEditing' : 'chat.thinking.verbEdited');
      return { verb, target: value ?? text, filePath };
    }
    if (kind === 'search') {
      const verb = t(running() ? 'chat.thinking.verbSearching' : 'chat.thinking.verbSearched');
      return { verb, target: files.length === 1 ? files[0]?.label : text };
    }
    const name = text ?? kind;
    // A plain word ("websearch") reads as a sentence; a tool's own id stays as it is.
    return { verb: /^[a-z]+$/.test(name) ? name.charAt(0).toUpperCase() + name.slice(1) : name };
  });
  /** What a command is for, or that it ran when the agent did not say. */
  const commandName = () =>
    props.step.description ?? t(running() ? 'chat.thinking.verbRunning' : 'chat.thinking.verbRan');
  const heading = () => {
    const { verb, target } = title();
    return target ? t('chat.thinking.verbWithTarget', { verb, target }) : verb;
  };
  const showChips = () =>
    chips().chips.length > 0 &&
    !(props.step.kind === 'read' && props.step.count === 1) &&
    !(props.step.kind === 'search' && props.step.chips.length === 1);
  /** Titles that say more than the row does. */
  const moreText = () =>
    (props.step.kind === 'search' || props.step.kind === 'read') &&
    props.step.text !== title().target
      ? props.step.text
      : undefined;
  const hasOutput = () =>
    Boolean(
      props.step.summary ||
        props.step.fullOutput ||
        props.step.outputRef ||
        props.step.outputRefs?.length,
    );
  const expandable = () =>
    hasOutput() || (isCommand() && Boolean(props.step.value)) || showChips() || Boolean(moreText());

  return (
    <WorkRowFrame
      icon={<WorkKindIcon kind={props.step.kind} class="size-4 shrink-0 text-fg-muted" />}
      title={
        <Show
          when={isCommand()}
          fallback={
            <span
              class="ura-tool-row-title ura-shimmer-text"
              title={heading()}
              data-shimmer={running() ? 'true' : undefined}
            >
              <span class="ura-tool-row-verb">{title().verb}</span>
              <Show when={title().target}>
                {(target) => (
                  <FileLink
                    class="ura-tool-row-target"
                    path={title().filePath}
                    label={target()}
                    icon={
                      <Show when={title().filePath}>
                        {(path) => <FileTypeIcon path={path()} />}
                      </Show>
                    }
                    onOpen={props.onOpenFile}
                  />
                )}
              </Show>
            </span>
          }
        >
          <span
            class="ura-tool-row-title-group"
            title={[props.step.description, props.step.value].filter(Boolean).join(' — ')}
          >
            <span
              class="ura-tool-row-desc ura-shimmer-text"
              data-shimmer={running() ? 'true' : undefined}
            >
              {commandName()}
            </span>
            {/* The panel below shows the whole command. */}
            <Show when={!open() && props.step.value}>
              {(command) => <code class="ura-tool-row-cmd-inline font-code">{command()}</code>}
            </Show>
          </span>
        </Show>
      }
      time={stepTime(t, props.step, props.now)}
      running={running()}
      failed={stepFailure(t, props.step)}
      expandable={expandable()}
      open={open()}
      onToggle={() => setOverride(!open())}
    >
      <Show
        when={isCommand()}
        fallback={
          <Show when={props.step.summary}>
            {(output) => <CommandPanel output={output()} failed={props.step.failed} />}
          </Show>
        }
      >
        <CommandPanel
          command={props.step.value}
          output={props.step.summary}
          failed={props.step.failed}
          running={running()}
        />
      </Show>
      <FullOutputBlock step={props.step} onFetchToolOutput={props.onFetchToolOutput} />
      <Show when={moreText()}>{(text) => <div class="ura-thinking-detail">{text()}</div>}</Show>
      <Show when={showChips()}>
        <div class="ura-thinking-chips">
          <For each={chips().chips}>
            {(chip) => (
              <Show
                when={props.step.kind === 'search'}
                fallback={
                  <FileLink
                    class="ura-thinking-chip"
                    path={chip.detail}
                    label={chip.label}
                    icon={<FileTypeIcon path={chip.detail || chip.label} />}
                    onOpen={props.onOpenFile}
                  />
                }
              >
                <span class="ura-thinking-chip" title={chip.detail}>
                  <Globe class="size-3 shrink-0" aria-hidden="true" />
                  <span class="truncate">{chip.label}</span>
                </span>
              </Show>
            )}
          </For>
          <Show when={allChips() || chips().more > 0}>
            <button
              type="button"
              class="ura-thinking-quiet"
              aria-expanded={allChips() ? 'true' : 'false'}
              onClick={() => setAllChips(!allChips())}
            >
              {allChips()
                ? t('chat.thinking.fewer')
                : t('chat.thinking.more', { count: chips().more })}
            </button>
          </Show>
        </div>
      </Show>
    </WorkRowFrame>
  );
}
