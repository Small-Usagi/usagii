import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { Button, usePrimitiveTranslate } from '../../components/primitives';
import type { CatalogKey } from '../../i18n/types';
import type { BusySwitch, ProfileSession } from '../../lib/profile-session';
import { ChromeIconButton } from '../../primitives/controls';
import { Plus, Settings } from '../../primitives/icon';
import { ContextMenu, ContextMenuItem } from '../../primitives/overlay/ContextMenu';
import { ProfileTile } from './ProfileTile';

const SWITCH_ERRORS: Readonly<Record<string, CatalogKey>> = {
  already_switching: 'profiles.error.already_switching',
};
export const switchErrorKey = (code: string): CatalogKey =>
  SWITCH_ERRORS[code] ?? 'profiles.error.switch';

/**
 * @primitive ProfileSwitcher
 * @invariants
 * - The open profile's tile in the rail; its `<ContextMenu />` switches, adds a profile or opens Settings > Profiles.
 * - The profiles scroll; "New profile" and "Manage profiles" stay in view under them.
 * - A dot on the tile means a switch is waiting for running chats.
 * @consumers `AppShell` (`<ActivityRail bottomSlot />`), `packages/ui/test/profiles.test.tsx`
 */
export function ProfileSwitcher(props: {
  readonly session: ProfileSession;
  readonly onNew: () => void;
  readonly onManage: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const menuId = createUniqueId();
  let anchor: HTMLButtonElement | undefined;

  const close = (): void => {
    if (document.getElementById(menuId)?.contains(document.activeElement)) anchor?.focus();
    setOpen(false);
  };
  const choose = (act: () => void): void => {
    close();
    act();
  };
  const noteOf = (id: string): string | undefined => {
    if (props.session.open()?.id === id) return t('profiles.openNow');
    if (props.session.waitingFor()?.id === id) return t('profiles.waiting');
    return undefined;
  };

  return (
    <Show when={props.session.open()}>
      {(current) => (
        <>
          <ChromeIconButton
            ref={(el) => {
              anchor = el;
            }}
            variant="nav"
            ariaLabel={t('profiles.current', { name: current().name })}
            ariaHasPopup="menu"
            ariaExpanded={open()}
            ariaControls={open() ? menuId : undefined}
            onClick={() => setOpen(!open())}
            icon={() => (
              <>
                <ProfileTile icon={current().icon} color={current().color} />
                <Show when={props.session.waitingFor()}>
                  <span class="ura-profile-dot" />
                </Show>
              </>
            )}
          />
          <ContextMenu
            id={menuId}
            open={open()}
            onClose={close}
            anchorEl={() => anchor}
            placement="right"
            ariaLabel={t('profiles.title')}
            footer={
              <>
                <ContextMenuItem
                  icon={<Plus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => choose(() => props.onNew())}
                >
                  {t('profiles.new')}
                </ContextMenuItem>
                <ContextMenuItem
                  icon={<Settings class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => choose(() => props.onManage())}
                >
                  {t('profiles.manage')}
                </ContextMenuItem>
              </>
            }
          >
            <For each={props.session.list()} keyed={(profile) => profile.id}>
              {(profile) => (
                <ContextMenuItem
                  icon={<ProfileTile icon={profile().icon} color={profile().color} />}
                  checked={profile().id === current().id}
                  description={noteOf(profile().id)}
                  onSelect={() =>
                    choose(() => {
                      if (profile().id !== current().id) void props.session.switchTo(profile().id);
                    })
                  }
                >
                  {profile().name}
                </ContextMenuItem>
              )}
            </For>
          </ContextMenu>
        </>
      )}
    </Show>
  );
}
/**
 * @primitive ProfileNotes
 * @invariants One quiet line above the chat while a switch waits, or after a profile that could not open or a switch
 * that failed. Each stays until the user answers it.
 * @consumers `AppShell` main column
 */
export function ProfileNotes(props: { readonly session: ProfileSession }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <>
      <Show when={props.session.waitingFor()}>
        {(target) => (
          <div class="ura-profile-note" role="status">
            <span>{t('profiles.waitingNote', { name: target().name })}</span>
            <Button variant="ghost" onClick={() => props.session.cancelWaiting()}>
              {t('profiles.cancel')}
            </Button>
          </div>
        )}
      </Show>
      <Show when={props.session.failed()}>
        {(failed) => (
          <div class="ura-profile-note" data-tone="warning" role="alert">
            <span>
              {t('profiles.failedNote', {
                name: failed().name,
                open: props.session.open()?.name ?? '',
              })}
            </span>
            <Button variant="ghost" onClick={() => props.session.dismissFailed()}>
              {t('profiles.gotIt')}
            </Button>
          </div>
        )}
      </Show>
    </>
  );
}

/** What the dialog says: which work is running, and what happens to it. */
export function busySwitchText(
  t: ReturnType<typeof usePrimitiveTranslate>,
  busy: BusySwitch,
  from: string,
  titleOf: (threadId: string) => string | undefined,
): { readonly title: string; readonly body: string } {
  const { chats, terminals } = busy.work;
  const count = chats.length;
  const name = count === 1 ? titleOf(chats[0] as string) : undefined;
  const title =
    count > 1
      ? t('profiles.busy.titleChats', { count })
      : count === 1
        ? t('profiles.busy.titleChat')
        : t(terminals === 1 ? 'profiles.busy.titleTerminal' : 'profiles.busy.titleTerminals');
  const body = [
    ...(name ? [t('profiles.busy.chatName', { name, from })] : []),
    ...(terminals > 0
      ? [t(terminals === 1 ? 'profiles.busy.closesTerminal' : 'profiles.busy.closesTerminals')]
      : []),
    t('profiles.busy.one', { from, to: busy.target.name }),
  ].join(' ');
  return { title, body };
}

/** The choices while work is running. An open terminal never finishes by itself, so waiting is offered for chats only. */
export function BusySwitchActions(props: { readonly session: ProfileSession }): JSX.Element {
  const t = usePrimitiveTranslate();
  const go = (when: 'finished' | 'now'): void => {
    const target = props.session.busy()?.target.id;
    if (target) void props.session.switchTo(target, when);
  };
  const chats = (): boolean => (props.session.busy()?.work.chats.length ?? 0) > 0;
  return (
    <div class="flex flex-wrap justify-end gap-2 pt-2">
      <Button variant="ghost" onClick={() => props.session.closeBusy()}>
        {t('profiles.cancel')}
      </Button>
      <Button variant={chats() ? 'secondary' : 'primary'} onClick={() => go('now')}>
        {t(chats() ? 'profiles.busy.stop' : 'profiles.busy.close')}
      </Button>
      <Show when={chats()}>
        <Button variant="primary" onClick={() => go('finished')}>
          {t('profiles.busy.wait')}
        </Button>
      </Show>
    </div>
  );
}
