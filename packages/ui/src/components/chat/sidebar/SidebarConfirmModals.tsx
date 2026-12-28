import type { JSX } from '@solidjs/web';
import { Button } from '../../../primitives/controls/Button';
import { ModalShell } from '../../../primitives/modal';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface SidebarConfirmModalsProps {
  readonly shareOpen: boolean;
  readonly shareTitle: string;
  readonly onCloseShare: () => void;
  readonly onConfirmShare: () => void;
  readonly removalLabel: string | null;
  readonly removalShared: boolean;
  readonly onCloseRemoval: () => void;
  readonly onConfirmRemoval: () => void;
}

/** Project sharing and project removal confirmation modals owned by `ThreadSidebar`. */
export function SidebarConfirmModals(props: SidebarConfirmModalsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <>
      <ModalShell
        open={props.shareOpen}
        size="sm"
        closeLabel={t('primitive.close')}
        title={props.shareTitle}
        onClose={props.onCloseShare}
        footer={
          <>
            <Button size="xs" variant="secondary" onClick={props.onCloseShare}>
              {t('chat.threads.removalCancel')}
            </Button>
            <Button size="xs" variant="primary" onClick={props.onConfirmShare}>
              {t('chat.threads.shareSessionsConfirm')}
            </Button>
          </>
        }
      >
        <ul class="m-0 flex list-disc flex-col gap-2 pl-4 text-caption text-fg-secondary">
          <li>{t('chat.threads.shareSessionsPoint.all')}</li>
          <li>{t('chat.threads.shareSessionsPoint.secrets')}</li>
          <li>{t('chat.threads.shareSessionsPoint.signIns')}</li>
        </ul>
      </ModalShell>
      <ModalShell
        open={props.removalLabel !== null}
        size="sm"
        closeLabel={t('primitive.close')}
        title={t('chat.threads.removeProjectConfirmTitle', { name: props.removalLabel ?? '' })}
        description={t(
          props.removalShared
            ? 'chat.threads.removeSharedProjectConfirmBody'
            : 'chat.threads.removeProjectConfirmBody',
        )}
        onClose={props.onCloseRemoval}
        footer={
          <>
            <Button size="xs" variant="secondary" onClick={props.onCloseRemoval}>
              {t('chat.threads.removalCancel')}
            </Button>
            <Button size="xs" variant="destructive" onClick={props.onConfirmRemoval}>
              {t('chat.threads.removeProject')}
            </Button>
          </>
        }
      />
    </>
  );
}
