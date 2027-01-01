/**
 * @primitive icon/icons
 * @invariants
 * - Exports semantic named icon components that wrap Hugeicons glyphs via the shared `<Icon />` primitive.
 * - Zero imports from `features/*` or `adapters/*`; icon names and glyph choices stay domain-agnostic.
 * @consumers Features and components across `packages/ui`, plus `packages/ui/test/icon-primitive.test.tsx`
 */
import {
  Activity01Icon,
  Add01Icon,
  AddCircleIcon,
  AiBrain03Icon,
  AiChat02Icon,
  AiContentGenerator01Icon,
  AiProgrammingIcon,
  AiSchedulingIcon,
  AiSecurity01Icon,
  ALargeSmallIcon,
  Alert02Icon,
  AlertCircleIcon,
  Archive02Icon,
  ArchiveArrowUpIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowDataTransferVerticalIcon,
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowLeft01Icon,
  ArrowLeft02Icon,
  ArrowMoveDownLeftIcon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  ArrowUp02Icon,
  ArrowUpDownIcon,
  ArrowUpRight01Icon,
  Attachment01Icon,
  Bookmark01Icon,
  BookmarkAdd01Icon,
  BookOpen01Icon,
  Brain01Icon,
  Briefcase01Icon,
  BubbleChatIcon,
  Bug01Icon,
  Building03Icon,
  Camera01Icon,
  Cancel01Icon,
  CancelCircleIcon,
  Chat01Icon,
  ChatDownload01Icon,
  ChatQuestion01Icon,
  CheckListIcon,
  CheckmarkCircle02Icon,
  CheckUnread01Icon,
  CircleDotIcon,
  Clock01Icon,
  ClockFadingIcon,
  CloudServerIcon,
  CodeIcon,
  Coffee01Icon,
  CollapseIcon,
  CommandLineIcon,
  Comment02Icon,
  CompassIcon,
  ComputerIcon,
  ComputerTerminal01Icon,
  Configuration01Icon,
  Copy01Icon,
  CpuIcon,
  CursorPointer01Icon,
  DashboardSpeed01Icon,
  DashboardSquare01Icon,
  Delete02Icon,
  Download01Icon,
  Download02Icon,
  DragDropVerticalIcon,
  Edit02Icon,
  Eraser01Icon,
  ExpandIcon,
  ExpandParagraphIcon,
  FavouriteIcon,
  File01Icon,
  File02Icon,
  FilterIcon,
  FitToScreenIcon,
  FlashIcon,
  Folder01Icon,
  FolderAddIcon,
  FolderOpenIcon,
  FolderRemoveIcon,
  FoldersIcon,
  FolderTreeIcon,
  GameController03Icon,
  GitBranchIcon,
  GitCommitIcon,
  GitCompareIcon,
  GitForkIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  Globe02Icon,
  HandIcon,
  HeadingIcon,
  HistoryIcon,
  Home09Icon,
  QuoteIcon as HugeQuoteIcon,
  IdeaIcon,
  Image01Icon,
  ImageAdd02Icon,
  InformationCircleIcon,
  InstallingUpdates02Icon,
  KeyboardIcon,
  LanguagesIcon,
  LaptopIcon,
  LaptopProgrammingIcon,
  Layers01Icon,
  LayoutTwoColumnIcon,
  Leaf01Icon,
  LeftToRightListBulletIcon,
  LeftToRightListNumberIcon,
  LeftToRightListTriangleIcon,
  Link01Icon,
  LinkSquare01Icon,
  ListCollapseIcon,
  ListSettingIcon,
  LockIcon,
  Maximize01Icon,
  Maximize02Icon,
  McpServerIcon,
  Menu01Icon,
  MessageAdd01Icon,
  Mic01Icon,
  Minimize01Icon,
  MinusSignIcon,
  Moon02Icon,
  MoreHorizontalCircle02Icon,
  MoreHorizontalIcon,
  Mortarboard01Icon,
  MusicNote01Icon,
  Notification03Icon,
  PackageIcon,
  PaintBoardIcon,
  PanelLeftIcon,
  PanelLeftOpenIcon,
  PanelRightIcon,
  PauseIcon,
  PencilEdit01Icon,
  PencilEdit02Icon,
  PencilLineIcon,
  PenTool01Icon,
  PinIcon,
  PlayIcon,
  Plug01Icon,
  PowerIcon,
  Pulse01Icon,
  PuzzleIcon,
  Queue01Icon,
  Queue02Icon,
  RefreshCwIcon,
  RefreshIcon,
  Robot01Icon,
  RoboticIcon,
  Rocket01Icon,
  RotateClockwiseIcon,
  Search01Icon,
  SearchList02Icon,
  SecurityLockIcon,
  SecurityWarningIcon,
  Settings01Icon,
  Settings05Icon,
  Shield01Icon,
  ShieldEnergyIcon,
  ShoppingBag01Icon,
  SlidersHorizontalIcon,
  SmartPhone01Icon,
  SparklesIcon,
  SquareIcon,
  SquareUnlock01Icon,
  StarIcon,
  Sun01Icon,
  Tablet01Icon,
  Target01Icon,
  TestTube01Icon,
  TextBoldIcon,
  TextFontIcon,
  TextItalicIcon,
  TextSmallcapsIcon,
  TextWrapIcon,
  ThumbsUpIcon,
  Tick01Icon,
  Tick02Icon,
  TransparencyIcon,
  Undo02Icon,
  UnfoldMoreIcon,
  UserGroupIcon,
  UserIcon,
  Video01Icon,
  ViewIcon,
  ViewOffSlashIcon,
  VolumeHighIcon,
  WindowsNewIcon,
  WorkflowSquare01Icon,
  Wrench01Icon,
  ZoomInAreaIcon,
  ZoomOutAreaIcon,
  ZshIcon,
} from '@hugeicons/core-free-icons';
import { makeIcon } from './make-icon';

export type { SemanticIconProps } from './make-icon';

export const Activity = makeIcon(Activity01Icon);
/** @primitive Archive @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ThreadRow` (Archive), `SidebarFooter` and the archive drawer (archived sessions). */
export const Archive = makeIcon(ArchiveIcon);
/** @primitive AiChat @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `WorkspaceSection`, `SessionHoverCard`, `SidebarFooter` and `DraftTargetBar` (General: sessions with no project). */
export const AiChat = makeIcon(AiChat02Icon);
/** @primitive Archive2 @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `InspectorContent` (the project card). */
export const Archive2 = makeIcon(Archive02Icon);
/** @primitive ArchiveRestore @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ThreadRow` (restore an archived session). */
export const ArchiveRestore = makeIcon(ArchiveRestoreIcon);
/** @primitive ArchiveArrowUp @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `GitWorkspace` (pop stash). */
export const ArchiveArrowUp = makeIcon(ArchiveArrowUpIcon);
/** @primitive ArrowDataTransferVertical @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `GitWorkspace` (sync menu). */
export const ArrowDataTransferVertical = makeIcon(ArrowDataTransferVerticalIcon);
export const ArrowDown = makeIcon(ArrowDown02Icon);
export const ArrowLeft = makeIcon(ArrowLeft02Icon);
export const ArrowRight = makeIcon(ArrowRight02Icon);
export const ArrowUpRight = makeIcon(ArrowUpRight01Icon);
export const Bug = makeIcon(Bug01Icon);
export const WindowsLogo = makeIcon(WindowsNewIcon);
export const ArrowUp = makeIcon(ArrowUp02Icon);
export const ArrowUpDown = makeIcon(ArrowUpDownIcon);
/** @primitive Bookmark @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `Timeline` (turn footer checkpoint marker). */
export const Bookmark = makeIcon(Bookmark01Icon);
export const BookmarkPlus = makeIcon(BookmarkAdd01Icon);
export const Bot = makeIcon(RoboticIcon);
export const Brain = makeIcon(Brain01Icon);
/** The thinking (reasoning) icon. */
export const BrainIcon = makeIcon(AiBrain03Icon);
export const Check = makeIcon(Tick02Icon);
/** @primitive CircleCheck @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers None in the sidebar now; kept for done states elsewhere. */
/** @primitive Briefcase @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Briefcase = makeIcon(Briefcase01Icon);
/** @primitive User @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`, Settings > Profiles. */
export const User = makeIcon(UserIcon);
/** @primitive ImageAdd @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfilesPage` (Upload image). */
export const ImageAdd = makeIcon(ImageAdd02Icon);
/** @primitive Users @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Users = makeIcon(UserGroupIcon);
/** @primitive Building @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Building = makeIcon(Building03Icon);
/** @primitive GraduationCap @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const GraduationCap = makeIcon(Mortarboard01Icon);
/** @primitive Camera @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Camera = makeIcon(Camera01Icon);
/** @primitive Music @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Music = makeIcon(MusicNote01Icon);
/** @primitive Gamepad @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Gamepad = makeIcon(GameController03Icon);
/** @primitive Coffee @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Coffee = makeIcon(Coffee01Icon);
/** @primitive ShoppingBag @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const ShoppingBag = makeIcon(ShoppingBag01Icon);
/** @primitive Rocket @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Rocket = makeIcon(Rocket01Icon);
/** @primitive Heart @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Heart = makeIcon(FavouriteIcon);
/** @primitive Leaf @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProfileTile`. */
export const Leaf = makeIcon(Leaf01Icon);
export const CircleCheck = makeIcon(CheckmarkCircle02Icon);
/** @primitive MarkDone @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ThreadRow` (Mark as done). */
export const MarkDone = makeIcon(Tick01Icon);
/** @primitive MarkNotDone @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ThreadRow` (Mark as not done). */
export const MarkNotDone = makeIcon(CheckUnread01Icon);
export const ChevronDown = makeIcon(ArrowDown01Icon);
export const ChevronLeft = makeIcon(ArrowLeft01Icon);
export const ChevronRight = makeIcon(ArrowRight01Icon);
export const CirclePlus = makeIcon(AddCircleIcon);
export const Clock = makeIcon(Clock01Icon);
export const Code = makeIcon(CodeIcon);
export const Columns2 = makeIcon(LayoutTwoColumnIcon);
export const Compass = makeIcon(CompassIcon);
export const Copy = makeIcon(Copy01Icon);
export const CornerDownLeft = makeIcon(ArrowMoveDownLeftIcon);
export const Cpu = makeIcon(CpuIcon);
export const Download = makeIcon(Download01Icon);
export const Ellipsis = makeIcon(MoreHorizontalIcon);
/** @primitive EllipsisCircle @invariants Thin-stroke semantic Hugeicons glyph wrapper, sized by class. @consumers `Composer` (the folded permission and preset menu). */
export const EllipsisCircle = makeIcon(MoreHorizontalCircle02Icon);
export const Eraser = makeIcon(Eraser01Icon);
export const ExternalLink = makeIcon(LinkSquare01Icon);
export const File = makeIcon(File01Icon);
export const FileText = makeIcon(File02Icon);
export const FlaskConical = makeIcon(TestTube01Icon);
export const Folder = makeIcon(Folder01Icon);
export const FolderOpen = makeIcon(FolderOpenIcon);
/** @primitive FolderTree @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` activity rail (Explorer). */
export const FolderTree = makeIcon(FolderTreeIcon);
/** @primitive GitCompare @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` top shell (Git changes). */
export const GitCompare = makeIcon(GitCompareIcon);
export const FolderPlus = makeIcon(FolderAddIcon);
/** A stack of folders: a group of projects in the sessions pane. */
export const Folders = makeIcon(FoldersIcon);
export const Gauge = makeIcon(DashboardSpeed01Icon);
export const GitBranch = makeIcon(GitBranchIcon);
/** Two branches joining: the Inspector Project card's Git actions menu button. */
export const GitMerge = makeIcon(GitMergeIcon);
export const Menu01 = makeIcon(Menu01Icon);
/** A forked branch: marks a session that runs in its own git worktree. */
export const GitWorktree = makeIcon(GitForkIcon);
export const GitCommitHorizontal = makeIcon(GitCommitIcon);
export const GitPullRequest = makeIcon(GitPullRequestIcon);
/** @primitive IssueDot @invariants Thin-stroke semantic Hugeicons glyph wrapper: a GitHub issue. @consumers `<GithubAttachWindow />`, `<ComposerAttachMenu />`, composer and message chips. */
export const IssueDot = makeIcon(CircleDotIcon);
export const Globe = makeIcon(Globe02Icon);
export const History = makeIcon(HistoryIcon);
export const Home = makeIcon(Home09Icon);
export const Lightbulb = makeIcon(IdeaIcon);
export const GripVertical = makeIcon(DragDropVerticalIcon);
export const Hand = makeIcon(HandIcon);
export const Image = makeIcon(Image01Icon);
export const Info = makeIcon(InformationCircleIcon);
export const Keyboard = makeIcon(KeyboardIcon);
export const Laptop = makeIcon(LaptopIcon);
export const Layers = makeIcon(Layers01Icon);
export const LayoutGrid = makeIcon(DashboardSquare01Icon);
export const ListChecks = makeIcon(CheckListIcon);
/** @primitive AiContentGenerator @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ContextDividers` (compaction line and live compacting row). */
export const AiContentGenerator = makeIcon(AiContentGenerator01Icon);
/** @primitive ListCollapse @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `FileExplorerPane` (collapse all folders). */
export const ListCollapse = makeIcon(ListCollapseIcon);
export const ListTree = makeIcon(LeftToRightListBulletIcon);
export const Eye = makeIcon(ViewIcon);
export const EyeOff = makeIcon(ViewOffSlashIcon);
export const Lock = makeIcon(LockIcon);
export const LockOpen = makeIcon(SquareUnlock01Icon);
export const Maximize = makeIcon(Maximize01Icon);
/** @primitive ExpandPane @invariants Thin-stroke semantic Hugeicons glyph wrapper; pairs with `CollapsePane`. @consumers `AppShell` (expand panel), `KeybindingsSettingsPanel`. */
export const ExpandPane = makeIcon(ExpandIcon);
/** @primitive CollapsePane @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (restore a panel that `ExpandPane` enlarged). */
export const CollapsePane = makeIcon(CollapseIcon);
/** @primitive PenTool @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `BrowserPreviewPanel` (annotate page). */
export const PenTool = makeIcon(PenTool01Icon);
/** @primitive Queue @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ComposerSendButton` (queue follow-up), `QueuedFollowUpStrip`. */
export const Queue = makeIcon(Queue01Icon);
export const Maximize2 = makeIcon(Maximize02Icon);
export const MessageSquare = makeIcon(BubbleChatIcon);
export const MessageSquarePlus = makeIcon(MessageAdd01Icon);
/** The quote icon (quote a passage, quoted references). */
export const MessageSquareQuote = makeIcon(HugeQuoteIcon);
export const QuoteChat = makeIcon(Chat01Icon);
export const Mic = makeIcon(Mic01Icon);
export const Minimize = makeIcon(Minimize01Icon);
export const Minus = makeIcon(MinusSignIcon);
export const Monitor = makeIcon(ComputerIcon);
/** @primitive ComputerTerminal @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `SidebarFooter` (the WSL environment). */
export const ComputerTerminal = makeIcon(ComputerTerminal01Icon);
export const Moon = makeIcon(Moon02Icon);
export const Package = makeIcon(PackageIcon);
export const Palette = makeIcon(PaintBoardIcon);
/** @primitive PanelLeft @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (sidebar toggle). */
export const PanelLeft = makeIcon(PanelLeftIcon);
/** @primitive PanelLeftOpen @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ThreadSidebar` (collapse the sessions pane). */
export const PanelLeftOpen = makeIcon(PanelLeftOpenIcon);
/** @primitive PanelRight @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (split pane toggle), `ProjectDetailsCard`. */
export const PanelRight = makeIcon(PanelRightIcon);
/** @primitive Paperclip @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `GitWorkspace` (line-comment attach). */
export const Paperclip = makeIcon(Attachment01Icon);
export const Pencil = makeIcon(PencilEdit01Icon);
/** @primitive PencilLine @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `QueuedFollowUpStrip`, `PendingSteersList` (edit queued message). */
export const PencilLine = makeIcon(PencilLineIcon);
export const PenLine = makeIcon(PencilEdit02Icon);
export const Pin = makeIcon(PinIcon);
/** @primitive Comment @invariants Thin-stroke semantic Hugeicons glyph wrapper (a speech bubble). @consumers `AppShell` activity rail (Chat / sessions). */
export const Comment = makeIcon(Comment02Icon);
/** @primitive Pulse @invariants Thin-stroke semantic Hugeicons glyph wrapper (a bare pulse line). @consumers `ThreadSidebar` (Active view). */
export const Pulse = makeIcon(Pulse01Icon);
export const Plug = makeIcon(Plug01Icon);
export const Plus = makeIcon(Add01Icon);
export const Puzzle = makeIcon(PuzzleIcon);
export const RefreshCw = makeIcon(RefreshCwIcon);
export const RotateCcw = makeIcon(Undo02Icon);
export const RotateCw = makeIcon(RefreshIcon);
export const RotateCwSquare = makeIcon(RotateClockwiseIcon);
export const Search = makeIcon(Search01Icon);
export const SearchList = makeIcon(SearchList02Icon);
export const Settings = makeIcon(Settings01Icon);
/** @primitive Settings05 @invariants Thin-stroke semantic Hugeicons glyph wrapper, sized by class. @consumers `ModelPicker` (provider settings footer button). */
export const Settings05 = makeIcon(Settings05Icon);
export const ShieldCheck = makeIcon(Shield01Icon);
export const ShieldAlert = makeIcon(ShieldEnergyIcon);
/** @primitive SecurityLock @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `permissionOptions` (Ask every time). */
export const SecurityLock = makeIcon(SecurityLockIcon);
/** @primitive AiSecurity @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `permissionOptions` (Ask on writes). */
export const AiSecurity = makeIcon(AiSecurity01Icon);
/** @primitive SecurityWarning @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `permissionOptions` (Full access). */
export const SecurityWarning = makeIcon(SecurityWarningIcon);
/** @primitive AlertCircle @invariants Thin-stroke semantic Hugeicons glyph wrapper, sized by class. @consumers `BackgroundTasksPill` (a failed task's mark). */
export const AlertCircle = makeIcon(AlertCircleIcon);
/** @primitive AlertTriangle @invariants Thin-stroke semantic Hugeicons glyph wrapper, sized by class. @consumers `ThinkingBlock` (a failed step's mark). */
export const AlertTriangle = makeIcon(Alert02Icon);
/** @primitive CancelCircle @invariants Thin-stroke semantic Hugeicons glyph wrapper, sized by class. @consumers `BackgroundTasksPill` (a stopped task's mark). */
export const CancelCircle = makeIcon(CancelCircleIcon);
export const SlidersHorizontal = makeIcon(SlidersHorizontalIcon);
/** @primitive Filter @invariants Thin-stroke semantic Hugeicons glyph wrapper, sized by class. @consumers `ModelPicker` (provider filter button beside the model search). */
export const Filter = makeIcon(FilterIcon);
export const Smartphone = makeIcon(SmartPhone01Icon);
export const Sparkles = makeIcon(SparklesIcon);
export const Split = makeIcon(GitForkIcon);
export const Square = makeIcon(SquareIcon);
export const SquarePen = makeIcon(Edit02Icon);
export const SquareTerminal = makeIcon(CommandLineIcon);
export const Star = makeIcon(StarIcon);
export const Tablet = makeIcon(Tablet01Icon);
export const Sun = makeIcon(Sun01Icon);
export const Target = makeIcon(Target01Icon);
/** @primitive Terminal @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` top shell and terminal pane. */
export const Terminal = makeIcon(ComputerTerminal01Icon);
export const ThumbsUp = makeIcon(ThumbsUpIcon);
export const Trash2 = makeIcon(Delete02Icon);
/** @primitive FolderRemove @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProjectThreadGroup` (remove a project from the sidebar). */
export const FolderRemove = makeIcon(FolderRemoveIcon);
/** @primitive ClockFading @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ThreadSidebar` (Sort by: Time created). */
export const ClockFading = makeIcon(ClockFadingIcon);
/** @primitive ListSetting @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ThreadSidebar` (Display mode button). */
export const ListSetting = makeIcon(ListSettingIcon);
/** @primitive ProjectFolder @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `ProjectFolderBlock` (a folder of sessions inside a project). */
export const ProjectFolder = makeIcon(FolderOpenIcon);
/** @primitive UnfoldMore @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `SidebarFooter` (segmented project picker). */
export const UnfoldMore = makeIcon(UnfoldMoreIcon);
export const Type = makeIcon(TextFontIcon);
/** @primitive TextWrap @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `GitWorkspace` (wrap lines toggle). */
export const TextWrap = makeIcon(TextWrapIcon);
export const Video = makeIcon(Video01Icon);
export const Volume2 = makeIcon(VolumeHighIcon);
export const AiScheduling = makeIcon(AiSchedulingIcon);
export const Workflow = makeIcon(WorkflowSquare01Icon);
export const Wrench = makeIcon(Wrench01Icon);
export const X = makeIcon(Cancel01Icon);
export const Zap = makeIcon(FlashIcon);
export const ZoomIn = makeIcon(ZoomInAreaIcon);
export const ZoomOut = makeIcon(ZoomOutAreaIcon);
/** @primitive ALargeSmall @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (interface font size). */
export const ALargeSmall = makeIcon(ALargeSmallIcon);
/** @primitive CursorPointer @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (button ripple). */
export const CursorPointer = makeIcon(CursorPointer01Icon);
/** @primitive ExpandParagraph @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (spacing density). */
export const ExpandParagraph = makeIcon(ExpandParagraphIcon);
/** @primitive FitToScreen @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (chat width). */
export const FitToScreen = makeIcon(FitToScreenIcon);
/** @primitive LaptopProgramming @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (code theme). */
export const LaptopProgramming = makeIcon(LaptopProgrammingIcon);
/** @primitive TextSmallcaps @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (chat font size). */
export const TextSmallcaps = makeIcon(TextSmallcapsIcon);
/** @primitive Transparency @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (reduce transparency). */
export const Transparency = makeIcon(TransparencyIcon);
/** @primitive TextBold @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (interface font weight). */
export const TextBold = makeIcon(TextBoldIcon);
/** @primitive ChatDownload @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (auto-scroll). */
export const ChatDownload = makeIcon(ChatDownload01Icon);
/** @primitive ChatQuestion @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (reply buttons). */
export const ChatQuestion = makeIcon(ChatQuestion01Icon);
/** @primitive DownloadTray @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings General (close to tray). */
export const DownloadTray = makeIcon(Download02Icon);
/** @primitive Languages @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (language). */
export const Languages = makeIcon(LanguagesIcon);
/** @primitive ListTriangle @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (jump to messages). */
export const ListTriangle = makeIcon(LeftToRightListTriangleIcon);
/** @primitive Power @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings General (open at startup). */
export const Power = makeIcon(PowerIcon);
/** @primitive Bell @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (notifications). */
export const Bell = makeIcon(Notification03Icon);
/** @primitive QueueList @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers Settings mock (when agent is busy). */
export const QueueList = makeIcon(Queue02Icon);
/** @primitive Heading @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers MarkdownEditor toolbar. */
export const Heading = makeIcon(HeadingIcon);
/** @primitive TextItalic @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers MarkdownEditor toolbar. */
export const TextItalic = makeIcon(TextItalicIcon);
/** @primitive ListNumber @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers MarkdownEditor toolbar. */
export const ListNumber = makeIcon(LeftToRightListNumberIcon);
/** @primitive Link @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers MarkdownEditor toolbar. */
export const Link = makeIcon(Link01Icon);
/** @primitive Configuration @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (Settings: General). */
export const Configuration = makeIcon(Configuration01Icon);
/** @primitive CloudServer @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (Settings: Providers). */
export const CloudServer = makeIcon(CloudServerIcon);
/** @primitive AiProgramming @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (Settings: Harnesses). */
export const AiProgramming = makeIcon(AiProgrammingIcon);
/** @primitive Robot @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (Settings: Agents). */
export const Robot = makeIcon(Robot01Icon);
/** @primitive McpServer @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (Settings: MCP). */
export const McpServer = makeIcon(McpServerIcon);
/** @primitive BookOpen @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (Settings: Skills). */
export const BookOpen = makeIcon(BookOpen01Icon);
/** @primitive Zsh @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (Settings: Commands). */
export const Zsh = makeIcon(ZshIcon);
/** @primitive Pause @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AutomationsDrawer` (pause all). */
export const Pause = makeIcon(PauseIcon);
/** @primitive Play @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AutomationsDrawer` (run now). */
export const Play = makeIcon(PlayIcon);
/** @primitive InstallingUpdates @invariants Thin-stroke semantic Hugeicons glyph wrapper. @consumers `AppShell` (Settings: Updates & backups). */
export const InstallingUpdates = makeIcon(InstallingUpdates02Icon);
