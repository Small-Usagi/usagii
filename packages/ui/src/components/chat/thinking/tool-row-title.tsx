import type { JSX } from '@solidjs/web';
import { Match, Switch } from 'solid-js';
import { File, Pencil, SearchList, Terminal, Wrench } from '../../../primitives/icon';
import type { usePrimitiveTranslate } from '../../../primitives/shared';
import type { ThinkingStep } from './thinking-steps';
import { readableToolName, type ToolAction } from './tool-action';

type Translate = ReturnType<typeof usePrimitiveTranslate>;
type MessageKey = Parameters<Translate>[0];

interface ToolRowTitle {
  readonly verb: string;
  readonly target?: string;
  readonly filePath?: string;
}

/** Words for one action: with a target while it runs and after, then the same without one. */
const WORDS: Readonly<
  Record<Exclude<ToolAction, 'other'>, readonly [MessageKey, MessageKey, MessageKey, MessageKey]>
> = {
  read: [
    'chat.thinking.verbReading',
    'chat.thinking.verbRead',
    'chat.thinking.preparingRead',
    'chat.thinking.readAFile',
  ],
  edit: [
    'chat.thinking.verbEditing',
    'chat.thinking.verbEdited',
    'chat.thinking.preparingEdit',
    'chat.thinking.editedAFile',
  ],
  write: [
    'chat.thinking.verbWriting',
    'chat.thinking.verbWrote',
    'chat.thinking.preparingWrite',
    'chat.thinking.wroteAFile',
  ],
  execute: [
    'chat.thinking.verbRunning',
    'chat.thinking.verbRan',
    'chat.thinking.preparingCommand',
    'chat.thinking.ranACommand',
  ],
  searchText: [
    'chat.thinking.verbSearching',
    'chat.thinking.verbSearched',
    'chat.thinking.preparingSearch',
    'chat.thinking.searchedFiles',
  ],
  findFiles: [
    'chat.thinking.verbFinding',
    'chat.thinking.verbFound',
    'chat.thinking.preparingSearch',
    'chat.thinking.searchedFiles',
  ],
  webSearch: [
    'chat.thinking.verbSearchingWeb',
    'chat.thinking.verbSearchedWeb',
    'chat.thinking.preparingWebSearch',
    'chat.thinking.searchedWeb',
  ],
  webPage: [
    'chat.thinking.verbOpening',
    'chat.thinking.verbOpened',
    'chat.thinking.preparingPage',
    'chat.thinking.openedPage',
  ],
};

/** The words of a tool row: what it does, and to which file, pattern, page or command. */
export function toolRowTitle(step: ThinkingStep, t: Translate): ToolRowTitle {
  const running = step.state === 'current';
  const action = step.action ?? 'other';
  if (action === 'other') {
    const name = readableToolName(step.text ?? '');
    if (!name.isName) return { verb: name.text || step.kind };
    return {
      verb: t(running ? 'chat.thinking.verbUsing' : 'chat.thinking.verbUsed'),
      target: name.text,
    };
  }
  const [runningVerb, doneVerb, preparing, done] = WORDS[action];
  // A row of reads groups them, so the words name every file rather than falling back to a count.
  if (step.kind === 'read' && step.chips.length > 1) {
    const labels = step.chips.map((chip) => chip.label);
    const shown = labels.slice(0, 2);
    const rest = labels.length - shown.length;
    return {
      verb: t(running ? runningVerb : doneVerb),
      target: shown.join(', ') + (rest > 0 ? ` +${rest}` : ''),
    };
  }
  if (!step.target) return { verb: t(running ? preparing : done) };
  const quoted = action === 'searchText' || action === 'webSearch';
  const target = quoted ? t('chat.thinking.quoted', { text: step.target }) : step.target;
  return {
    verb: t(running ? runningVerb : doneVerb),
    target: step.place
      ? `${target} ${t('chat.thinking.inFolder', { folder: step.place })}`
      : target,
    ...(step.filePath ? { filePath: step.filePath } : {}),
  };
}

export function ToolKindIcon(props: { kind: ThinkingStep['kind']; class?: string }): JSX.Element {
  const cls = () => props.class ?? 'size-3 shrink-0';
  return (
    <Switch fallback={<Wrench class={cls()} aria-hidden="true" />}>
      <Match when={props.kind === 'search'}>
        <SearchList class={cls()} aria-hidden="true" />
      </Match>

      <Match when={props.kind === 'read'}>
        <File class={cls()} aria-hidden="true" />
      </Match>
      <Match when={props.kind === 'edit'}>
        <Pencil class={cls()} aria-hidden="true" />
      </Match>
      <Match when={props.kind === 'execute'}>
        <Terminal class={cls()} aria-hidden="true" />
      </Match>
    </Switch>
  );
}
