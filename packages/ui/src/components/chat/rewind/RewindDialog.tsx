import type { JSX } from '@solidjs/web';
import { parseUserTurnEnvelope, type RewindScope } from '@usagii/shared';
import { createSignal, Show, untrack } from 'solid-js';
import { Button, Checkbox, RadioRowList } from '../../../primitives';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { type RewindChoice, type RewindQuestion, rewindCount } from './rewind-actions';

const PROMPT_CHARS = 140;

/** The message a rewind goes back to, on one line, for the dialog's description. */
export function rewindPromptLine(sent: string): string {
  const line = parseUserTurnEnvelope(sent).prompt.replace(/\s+/g, ' ').trim();
  return line.length > PROMPT_CHARS ? `${line.slice(0, PROMPT_CHARS).trimEnd()}…` : line;
}

/**
 * @feature RewindDialog
 * @invariants Body of the shell's rewind dialog, which owns the title and the backdrop. Files Only
 * is preselected. With Files + Conversation the message goes back into the composer by default, but
 * a draft is only replaced when the box is ticked. The choice goes out once, through `onAnswer`.
 * @consumers `registerShellModals`, the component kit
 */
export function RewindDialog(props: {
  readonly question: RewindQuestion;
  readonly onAnswer: (choice: RewindChoice | null) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [scope, setScope] = createSignal<RewindScope>('code');
  const [restore, setRestore] = createSignal(untrack(() => !props.question.hasDraft));
  return (
    <div class="flex flex-col gap-3">
      <RadioRowList
        label={t('chat.rewind.what')}
        value={scope()}
        onChange={(id) => setScope(id === 'both' ? 'both' : 'code')}
        options={[
          {
            id: 'code',
            label: t('chat.rewind.filesOnly'),
            description: t('chat.rewind.filesOnlyHint'),
          },
          {
            id: 'both',
            label: t('chat.rewind.filesAndChat'),
            description: t('chat.rewind.filesAndChatHint', {
              messages: rewindCount(t, 'messages', props.question.messages),
            }),
          },
        ]}
      />
      <Show when={scope() === 'both'}>
        <Checkbox
          label={t(props.question.hasDraft ? 'chat.rewind.replaceDraft' : 'chat.rewind.restore')}
          checked={restore()}
          onChange={setRestore}
        />
      </Show>
      <div class="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => props.onAnswer(null)}>
          {t('chat.rewind.cancel')}
        </Button>
        <Button
          variant="destructive"
          onClick={() =>
            props.onAnswer({
              scope: scope(),
              restorePrompt: scope() === 'both' && restore(),
              messages: props.question.messages,
            })
          }
        >
          {t('chat.rewind.confirmAction')}
        </Button>
      </div>
    </div>
  );
}
