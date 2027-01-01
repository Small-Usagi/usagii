import type { JSX } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';
import { createCopyFeedback } from '../../../lib/copy-feedback';
import { Check, Copy } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { commandParts } from './command-parts';
import { createFollowEnd } from './follow-end';

/**
 * @feature CommandPanel
 * @invariants
 * - What a command did, as one terminal panel: the command on top, its output under a thin line. No exit code: the row
 *   around it says that the command failed, and the output gets a red edge.
 * - Long output scrolls inside, and stays at its end while the command runs unless the reader scrolled up.
 * @consumers `ToolRow`, `AutoVerifyReceiptBlock`
 */
export function CommandPanel(props: {
  readonly command?: string;
  readonly output?: string;
  readonly failed?: boolean;
  readonly running?: boolean;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const feedback = createCopyFeedback();
  const parts = createMemo(() => commandParts(props.command ?? ''));
  const follow = createFollowEnd(() => props.running === true);
  return (
    <div class="ura-cmd-panel font-code" data-failed={props.failed ? 'true' : 'false'}>
      <Show when={props.command}>
        {(command) => (
          <div class="ura-cmd-panel-cmd">
            <span class="ura-cmd-panel-prompt" aria-hidden="true">
              $
            </span>
            <code class="font-code">
              <For each={parts()}>{(part) => <span data-part={part.kind}>{part.text}</span>}</For>
            </code>
            <button
              type="button"
              class="ura-cmd-panel-copy"
              aria-label={t('chat.work.copyCommand')}
              data-tooltip={t('chat.work.copyCommand')}
              onClick={() => feedback.copy('command', command())}
            >
              <Show
                when={feedback.copiedKey() === 'command'}
                fallback={<Copy class="size-3" aria-hidden="true" />}
              >
                <Check class="size-3 text-status-success-fg" aria-hidden="true" />
              </Show>
            </button>
          </div>
        )}
      </Show>
      <Show when={props.output || props.running}>
        <div class="ura-cmd-panel-out smart-scroll" ref={follow.box}>
          <pre class="font-code" ref={follow.content}>
            {props.output}
            <Show when={props.running}>
              <span class="ura-cmd-panel-caret" aria-hidden="true" />
            </Show>
          </pre>
        </div>
      </Show>
    </div>
  );
}
