import type { JSX } from '@solidjs/web';
import { CHAT_PERMISSIONS, type ChatPermission } from '@usagii/shared';
import type { CatalogKey } from '../../../i18n/types';
import {
  AiSecurity,
  SecurityLock,
  SecurityWarning,
  ShieldAlert as ShieldEnergy,
} from '../../../primitives/icon';
import type { ComposerTone, IconPillOption } from './IconPillMenu';

const LOOKS: Readonly<
  Record<
    ChatPermission,
    { readonly icon: (props: { class?: string }) => JSX.Element; readonly tone: ComposerTone }
  >
> = {
  always: { icon: SecurityLock, tone: 'sky' },
  ask: { icon: AiSecurity, tone: 'emerald' },
  risky: { icon: ShieldEnergy, tone: 'amber' },
  full: { icon: SecurityWarning, tone: 'red' },
};

/** The glyph of a permission level; its color comes from the option's tone. */
export function permissionIcon(level: ChatPermission): JSX.Element {
  const Icon = LOOKS[level].icon;
  return <Icon aria-hidden="true" />;
}

/**
 * @primitive permissionOptions & permissionIcon
 * @invariants The one list of permission levels a user picks from, strictest first, with their text, glyph and color.
 *   `read_only` is never offered: that is an agent's setting. Pass saved levels through `chatPermission` first.
 * @consumers `<Composer />`, `<SideChatPane />`, `ProjectPage`, `AgentsPage`
 */
export function permissionOptions(
  t: (key: CatalogKey) => string,
): readonly IconPillOption<ChatPermission>[] {
  return CHAT_PERMISSIONS.map((value) => ({
    value,
    label: t(`chat.composer.permission.${value}`),
    description: t(`chat.composer.permission.${value}Description`),
    tone: LOOKS[value].tone,
    icon: () => permissionIcon(value),
  }));
}
