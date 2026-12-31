import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import { Button } from '../../primitives/controls/Button';
import { usePrimitiveTranslate } from '../../primitives/shared';

/**
 * @feature CommandApprovalDialog
 * @invariants Body of the shell's "Run these commands?" dialog, which owns the title and the backdrop. Shows every
 * command whole, exactly as it will run.
 * @consumers `registerShellModals`, `packages/ui/test/composer-triggers.test.tsx`
 */
export function CommandApprovalDialog(props: {
  readonly commands: readonly string[];
  readonly onAnswer: (run: boolean) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="flex flex-col gap-3">
      <ul class="flex flex-col gap-2" aria-label={t('slash.run.title')}>
        <For each={props.commands}>
          {(command) => (
            <li class="font-code text-caption text-fg-primary whitespace-pre-wrap break-words">
              {command}
            </li>
          )}
        </For>
      </ul>
      <div class="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => props.onAnswer(false)}>
          {t('slash.run.cancel')}
        </Button>
        <Button variant="primary" onClick={() => props.onAnswer(true)}>
          {t('slash.run.confirm')}
        </Button>
      </div>
    </div>
  );
}
