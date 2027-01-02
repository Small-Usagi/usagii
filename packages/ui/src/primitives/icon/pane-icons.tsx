/**
 * @primitive icon/pane-icons
 * @invariants
 * - Glyphs for workspace panes and their tabs; same `<Icon />` wrapper and rules as `icons.tsx`.
 * @consumers `PaneTabBar`, `PaneTabMenu`, `ShellTitlebar`, `InspectorTitlebarButton`
 */
import {
  ChatBotIcon,
  ChatIcon,
  ComputerProgramming01Icon,
  CopyXIcon,
  LayoutListIcon,
  LicenseIcon,
  MagicWand01Icon,
  PanelLeftDashedIcon,
  PanelRightCloseIcon,
  PanelRightDashedIcon,
  PieChartIcon,
  ReplayIcon,
  Share05Icon,
  SourceCodeCircleIcon,
  SplitIcon,
  SquareLock01Icon,
} from '@hugeicons/core-free-icons';
import { makeIcon } from './make-icon';

/** What the agent said, and what the person wrote. */
export const ChatBot = makeIcon(ChatBotIcon);
export const ChatRound = makeIcon(ChatIcon);
/** Dev servers. */
export const ComputerProgramming = makeIcon(ComputerProgramming01Icon);
export const CopyX = makeIcon(CopyXIcon);
export const LayoutList = makeIcon(LayoutListIcon);
/** The Session Overview beside the chat. */
export const License = makeIcon(LicenseIcon);
export const MagicWand = makeIcon(MagicWand01Icon);
export const PanelLeftDashed = makeIcon(PanelLeftDashedIcon);
export const PanelRightClose = makeIcon(PanelRightCloseIcon);
export const PanelRightDashed = makeIcon(PanelRightDashedIcon);
/** Context Items. */
export const PieChart = makeIcon(PieChartIcon);
export const Replay = makeIcon(ReplayIcon);
export const Share05 = makeIcon(Share05Icon);
/** A session whose dev server is up. */
export const SourceCodeCircle = makeIcon(SourceCodeCircleIcon);
export const SquareLock = makeIcon(SquareLock01Icon);
export const Split = makeIcon(SplitIcon);
