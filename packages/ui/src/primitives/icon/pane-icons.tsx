/**
 * @primitive icon/pane-icons
 * @invariants
 * - Glyphs for workspace panes and their tabs; same `<Icon />` wrapper and rules as `icons.tsx`.
 * @consumers `PaneTabBar`, `PaneTabMenu`, `ShellTitlebar`, `InspectorTitlebarButton`
 */
import {
  CopyXIcon,
  LayoutListIcon,
  PanelLeftDashedIcon,
  PanelRightCloseIcon,
  PanelRightDashedIcon,
  Share05Icon,
} from '@hugeicons/core-free-icons';
import { makeIcon } from './make-icon';

export const CopyX = makeIcon(CopyXIcon);
export const LayoutList = makeIcon(LayoutListIcon);
export const PanelLeftDashed = makeIcon(PanelLeftDashedIcon);
export const PanelRightClose = makeIcon(PanelRightCloseIcon);
export const PanelRightDashed = makeIcon(PanelRightDashedIcon);
export const Share05 = makeIcon(Share05Icon);
