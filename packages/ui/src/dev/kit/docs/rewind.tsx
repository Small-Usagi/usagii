import { createSignal, Show } from 'solid-js';
import { RewindDialog, rewindPromptLine } from '../../../components/chat/rewind/RewindDialog';
import { RewindUndoBanner } from '../../../components/chat/rewind/RewindUndoBanner';
import { Button, ModalShell } from '../../../primitives';
import type { ComponentDocEntry } from '../types';

const PROMPT = 'Now rename session.ts to auth-session.ts everywhere';

function RewindDemo() {
  const [asking, setAsking] = createSignal<{ readonly hasDraft: boolean } | null>(null);
  const [done, setDone] = createSignal<string | null>(null);
  return (
    <div class="flex w-full max-w-xl flex-col gap-3">
      <div class="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => setAsking({ hasDraft: false })}>
          Rewind
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setAsking({ hasDraft: true })}>
          Rewind With a Draft
        </Button>
      </div>
      <Show when={done()}>
        {(text) => (
          <RewindUndoBanner
            text={text()}
            note="1 file was left as it is."
            onUndo={() => setDone(null)}
          />
        )}
      </Show>
      <ModalShell
        open={asking() !== null}
        size="sm"
        title="Rewind to before this message?"
        description={`“${rewindPromptLine(PROMPT)}”`}
        onClose={() => setAsking(null)}
      >
        <Show when={asking()}>
          {(open) => (
            <RewindDialog
              question={{
                turnId: 'demo',
                prompt: PROMPT,
                messages: 2,
                hasDraft: open().hasDraft,
              }}
              onAnswer={(choice) => {
                setAsking(null);
                if (!choice) return;
                setDone(
                  choice.scope === 'both' ? 'Rewound 7 files and 2 messages.' : 'Rewound 7 files.',
                );
              }}
            />
          )}
        </Show>
      </ModalShell>
    </div>
  );
}

/** Kit page for the rewind dialog and the banner that takes a rewind back. */
export const rewindDocs: readonly ComponentDocEntry[] = [
  {
    id: 'rewind',
    name: 'RewindDialog',
    section: 'chat',
    status: 'canonical',
    summary:
      'Asked before every rewind: only the files, or the files and the conversation, and whether the message goes back into the composer. RewindUndoBanner then sits above the composer until the next turn starts in that folder.',
    guidelines: {
      doUse: [
        'Preselect Files Only, the choice that loses least.',
        'With a draft open, offer to replace it and leave the box unticked.',
        'Name what was rewound and what was left alone in the banner.',
      ],
      avoid: ['Rewinding without asking.', 'Replacing a draft nobody agreed to lose.'],
    },
    importStatement: "import { RewindDialog } from '@/components/chat/rewind/RewindDialog';",
    sourcePath: 'packages/ui/src/components/chat/rewind/RewindDialog.tsx',
    props: [
      {
        name: 'question',
        type: 'RewindQuestion',
        description: 'The message, how many messages would go, and whether a draft is open.',
      },
      {
        name: 'onAnswer',
        type: '(choice: RewindChoice | null) => void',
        description: 'The choice, or null when the person cancels.',
      },
      {
        name: 'RewindUndoBanner text / note / undoing / onUndo',
        type: 'string / string / boolean / () => void',
        description: 'What was rewound, what was left alone, and the way back.',
      },
    ],
    playground: () => <RewindDemo />,
    keywords: ['rewind', 'undo', 'checkpoint', 'restore', 'files', 'conversation'],
  },
];
