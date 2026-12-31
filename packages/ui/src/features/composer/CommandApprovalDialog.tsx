import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import type { CommandApproval } from '../../lib/command-runner';
import { Button } from '../../primitives/controls/Button';
import { FileText } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';

/**
 * @feature CommandApprovalDialog
 * @invariants Body of the shell's "Run these commands?" dialog, which owns the title and the backdrop. Shows every
 * command whole, exactly as it will run, numbered in the order they run, and whose file they are from. The focus starts
 * on Cancel, so an Enter still held down runs nothing.
 * @consumers `registerShellModals`, `packages/ui/test/composer-triggers.test.tsx`
 */
export function CommandApprovalDialog(props: {
  readonly asked: Pick<CommandApproval, 'commands' | 'origin' | 'file'> | null;
  readonly onAnswer: (run: boolean) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="flex flex-col gap-3">
      <ol class="ura-cmp-approval-commands" aria-label={t('slash.run.title')}>
        <For each={props.asked?.commands ?? []}>{(command) => <li>{command}</li>}</For>
      </ol>
      <p class="ura-cmp-approval-source">
        <FileText class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
        <span>
          {t(`slash.run.from.${props.asked?.origin ?? 'own'}`)}{' '}
          <code>{props.asked?.file ?? ''}</code>
        </span>
      </p>
      <div class="flex justify-end gap-2 pt-1 pb-1">
        <Button
          variant="secondary"
          ref={(el) => el.setAttribute('data-modal-focus', 'true')}
          onClick={() => props.onAnswer(false)}
        >
          {t('slash.run.cancel')}
        </Button>
        <Button variant="primary" onClick={() => props.onAnswer(true)}>
          {t('slash.run.confirm')}
        </Button>
      </div>
    </div>
  );
}
