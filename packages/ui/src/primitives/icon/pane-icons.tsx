/**
 * @primitive icon/pane-icons
 * @invariants
 * - Glyphs for workspace panes and their tabs; same `<Icon />` wrapper and rules as `icons.tsx`.
 * @consumers `PaneTabBar`, `PaneTabMenu`, `ShellTitlebar`, `InspectorTitlebarButton`
 */
import {
  ChatBotIcon,
  ChatIcon,
  CopyXIcon,
  LayoutListIcon,
  LicenseIcon,
  PanelLeftDashedIcon,
  PanelRightCloseIcon,
  PanelRightDashedIcon,
  Share05Icon,
} from '@hugeicons/core-free-icons';
import { makeIcon } from './make-icon';

/** What the agent said, and what the person wrote. */
export const ChatBot = makeIcon(ChatBotIcon);
export const ChatRound = makeIcon(ChatIcon);
export const CopyX = makeIcon(CopyXIcon);
export const LayoutList = makeIcon(LayoutListIcon);
/** The Session Overview beside the chat. */
export const License = makeIcon(LicenseIcon);
export const PanelLeftDashed = makeIcon(PanelLeftDashedIcon);
export const PanelRightClose = makeIcon(PanelRightCloseIcon);
export const PanelRightDashed = makeIcon(PanelRightDashedIcon);
export const Share05 = makeIcon(Share05Icon);
