import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from 'solid-js';
import { CircleCheck } from '../../../primitives/icon';
import { MarkdownStream } from '../../../primitives/markdown';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { useChatDetail } from '../chat-detail';
import { CommandPanel } from './CommandPanel';
import { FullOutputBlock } from './FullOutputBlock';
import { createFollowEnd } from './follow-end';
import { stepFailure, stepTime, ToolRow, type ToolRowActions } from './ToolRow';
import type { WorkRow } from './turn-blocks';
import { WorkKindIcon } from './WorkKindIcon';
import { WorkRowFrame } from './WorkRowFrame';
import { countedSteps, formatWorkTime } from './work-words';

const ROW_ICON = 'size-4 shrink-0 text-fg-muted';
/** Rows built in the open click. The rest follow on later frames, so a long block does not freeze. */
const OPEN_BATCH = 32;
type RowOf<Kind extends WorkRow['kind']> = Extract<WorkRow, { kind: Kind }>;

/** The start of a thought on one line, without its markdown. */
const plainPreview = (text: string): string =>
  text
    .slice(0, 400)
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/[`*#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

function ThoughtRow(props: { readonly row: RowOf<'thought'>; readonly now: number }): JSX.Element {
  const t = usePrimitiveTranslate();
  const detail = useChatDetail();
  const [override, setOverride] = createSignal<boolean>();
  const live = createMemo(() => props.row.live);
  const open = () =>
    override() ??
    (detail().chatDetail === 'verbose' || (detail().chatDetail === 'normal' && live()));
  // Thinking that is not saved yet has no time of its own.
  const seenAt = Date.now();
  const time = () => {
    const from = props.row.startedAt ?? (live() ? seenAt : undefined);
    const until = live() ? props.now : props.row.endedAt;
    if (from === undefined || until === undefined) return undefined;
    return live() || until - from >= 1000 ? formatWorkTime(t, until - from) : undefined;
  };
  const follow = createFollowEnd(live);
  return (
    <WorkRowFrame
      icon={<WorkKindIcon kind="thought" class={ROW_ICON} />}
      title={
        <span
          class="ura-tool-row-title ura-shimmer-text"
          data-shimmer={live() ? 'true' : undefined}
        >
          <span class="ura-tool-row-verb">
            {t(live() ? 'chat.thinking.live' : 'chat.thinking.done')}
          </span>
          <Show when={!open()}>
            <span class="ura-tool-row-target ura-work-preview">{plainPreview(props.row.text)}</span>
          </Show>
        </span>
      }
      time={time()}
      running={live()}
      expandable
      open={open()}
      onToggle={() => setOverride(!open())}
    >
      <div class="ura-work-thought smart-scroll" ref={follow.box}>
        <div ref={follow.content}>
          <MarkdownStream
            content={props.row.text}
            isStreaming={live()}
            class="ura-chat-markdown ura-work-thought-text"
          />
        </div>
      </div>
    </WorkRowFrame>
  );
}

function SubagentRow(
  props: ToolRowActions & { readonly row: RowOf<'subagent'>; readonly now: number },
): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const step = () => props.row.step;
  const running = createMemo(() => step().state === 'current');
  const follow = createFollowEnd(running);
  return (
    <WorkRowFrame
      icon={<WorkKindIcon kind="subagent" class={ROW_ICON} />}
      title={
        <span
          class="ura-tool-row-title ura-shimmer-text"
          title={step().description}
          data-shimmer={running() ? 'true' : undefined}
        >
          <span class="ura-tool-row-verb">{t('chat.work.subagent')}</span>
          <Show when={step().description}>
            {(task) => <span class="ura-tool-row-target">{task()}</span>}
          </Show>
          <Show when={props.row.rows.length > 0}>
            <span class="ura-tool-dur-label">{countedSteps(t, props.row.rows.length)}</span>
          </Show>
        </span>
      }
      time={stepTime(t, step(), props.now)}
      running={running()}
      failed={stepFailure(t, step())}
      expandable={
        props.row.rows.length > 0 ||
        Boolean(
          step().summary || step().fullOutput || step().outputRef || step().outputRefs?.length,
        )
      }
      open={open()}
      onToggle={() => setOpen(!open())}
    >
      <div class="ura-work-subagent smart-scroll" ref={follow.box}>
        <div ref={follow.content}>
          <Show when={props.row.rows.length > 0}>
            <WorkRows
              rows={props.row.rows}
              now={props.now}
              onOpenFile={props.onOpenFile}
              onFetchToolOutput={props.onFetchToolOutput}
            />
          </Show>
          <Show when={step().summary}>
            {(output) => <CommandPanel output={output()} failed={step().failed} />}
          </Show>
          <FullOutputBlock step={step()} onFetchToolOutput={props.onFetchToolOutput} />
        </div>
      </div>
    </WorkRowFrame>
  );
}

function PlanRow(props: { readonly row: RowOf<'plan'> }): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const done = () => props.row.entries.filter((entry) => entry.status === 'completed').length;
  const complete = () => props.row.entries.length > 0 && done() === props.row.entries.length;
  const status = (value: string): string =>
    t(
      value === 'completed'
        ? 'chat.thinking.planCompleted'
        : value === 'in_progress'
          ? 'chat.thinking.planInProgress'
          : 'chat.thinking.planPending',
    );
  return (
    <WorkRowFrame
      icon={<WorkKindIcon kind="plan" class={ROW_ICON} />}
      title={
        <span class="ura-tool-row-title">
          <span class="ura-tool-row-verb">{t('chat.plan.dock.title')}</span>
          <span class="ura-tool-row-target">{`${done()}/${props.row.entries.length}`}</span>
        </span>
      }
      running={false}
      complete={complete()}
      expandable
      open={open()}
      onToggle={() => setOpen(!open())}
    >
      <ul class="ura-work-plan">
        <For each={props.row.entries}>
          {(entry) => (
            <li data-status={entry.status} title={status(entry.status)}>
              <Show
                when={entry.status === 'completed'}
                fallback={<span class="ura-work-plan-dot" aria-hidden="true" />}
              >
                <CircleCheck class="size-3 shrink-0" aria-hidden="true" />
              </Show>
              <span>{entry.content}</span>
              <span class="sr-only">{status(entry.status)}</span>
            </li>
          )}
        </For>
      </ul>
    </WorkRowFrame>
  );
}

/** The rows of a work group, or of a subagent inside one. */
export function WorkRows(
  props: ToolRowActions & { readonly rows: readonly WorkRow[]; readonly now: number },
): JSX.Element {
  const as = <Kind extends WorkRow['kind']>(row: WorkRow, kind: Kind): RowOf<Kind> | undefined =>
    row.kind === kind ? (row as RowOf<Kind>) : undefined;
  const nonPlanRows = createMemo(() => props.rows.filter((row) => row.kind !== 'plan'));
  const [shown, setShown] = createSignal(OPEN_BATCH);
  createEffect(
    () => nonPlanRows().length,
    (count) => {
      let frame = 0;
      const pump = (): void => {
        const next = Math.min(count, untrack(shown) + OPEN_BATCH);
        if (next > untrack(shown)) setShown(next);
        if (next < count) frame = requestAnimationFrame(pump);
      };
      if (untrack(shown) > count) setShown(count);
      else if (untrack(shown) < count) frame = requestAnimationFrame(pump);
      return () => cancelAnimationFrame(frame);
    },
  );
  const visibleRows = createMemo(() => nonPlanRows().slice(0, shown()));
  const planRow = createMemo(() =>
    props.rows.find((row): row is RowOf<'plan'> => row.kind === 'plan'),
  );
  return (
    <ol class="ura-tool-group-list">
      {/* By position: non-plan rows are only added at the end, so each keeps its open state while its content changes. */}
      <For keyed={false} each={visibleRows()}>
        {(row) => (
          <Switch>
            <Match when={as(row(), 'thought')}>
              {(thought) => <ThoughtRow row={thought()} now={props.now} />}
            </Match>
            <Match when={as(row(), 'step')}>
              {(tool) => (
                <ToolRow
                  step={tool().step}
                  now={props.now}
                  onOpenFile={props.onOpenFile}
                  onFetchToolOutput={props.onFetchToolOutput}
                />
              )}
            </Match>
            <Match when={as(row(), 'subagent')}>
              {(agent) => (
                <SubagentRow
                  row={agent()}
                  now={props.now}
                  onOpenFile={props.onOpenFile}
                  onFetchToolOutput={props.onFetchToolOutput}
                />
              )}
            </Match>
          </Switch>
        )}
      </For>
      {/* Keep PlanRow in its own stable slot so appended activity never unmounts or resets its open state. */}
      <Show when={planRow()}>{(plan) => <PlanRow row={plan()} />}</Show>
    </ol>
  );
}
