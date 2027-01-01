# Usagii Component Library & UI Reference

> **Living catalog of every UI primitive, control, layout host, registry, chat component, inline block, and GenUI macro in `packages/ui/src/`.**
>
> - **Live Interactive Component Library (Zero-Drift):** run `bun run --filter @usagii/ui dev` and open `http://localhost:1420/?dev=kit` (`packages/ui/src/dev/ComponentKitShowcase.tsx` + `packages/ui/src/dev/kit/docs/*`) to interact with the **real Solid 2.0 primitives, Hugeicons, and live Light / Dark / High-Contrast tokens** with search and a "Drift / legacy only" filter. Its pages sit in 15 sections (`DOC_SECTIONS` in `dev/kit/types.ts`), from Foundations and Motion through the controls to Composer, Chat Timeline, Side Chat, Workspace Panes, Usage Meters and GenUI; inside a section, `KIT_PAGE_ORDER` in `dev/kit/order.ts` sets the reading order (simple parts first), and a page it leaves out goes after the listed ones.
> - **Sources of Truth:** `packages/ui/src/styles/tokens.css`, `packages/ui/src/styles/index.css`, `packages/shared/src/theme-tokens.ts`, `docs/DESIGN_SYSTEM.md`, `docs/PRIMITIVES.md`.
> - **Status:** Snapshot of current codebase as-is, paired with canonical **"Use This, Not That"** rules and a **[Consistency & Drift Audit](#11-consistency--drift-audit)** so future work converges on one grammar.

---

## Table of Contents

1. [Design Foundations & Tokens](#1-design-foundations--tokens)
2. [Use This, Not That (Canonical Decision Guide)](#2-use-this-not-that-canonical-decision-guide)
3. [Layout & Workspace Hosts](#3-layout--workspace-hosts)
4. [Navigation & Tabs](#4-navigation--tabs)
5. [Overlays, Modals & Feedback](#5-overlays-modals--feedback)
6. [Form & Input Controls](#6-form--input-controls)
7. [Cards, Lists & Display](#7-cards-lists--display)
8. [Motion & Presence](#8-motion--presence)
9. [Typed UI Registries](#9-typed-ui-registries)
10. [Chat Components, Inline Blocks & GenUI Macros](#10-chat-components-inline-blocks--genui-macros)
11. [Consistency & Drift Audit](#11-consistency--drift-audit)

---

## 1. Design Foundations & Tokens

All UI components consume `--ura-*` CSS custom properties defined in `packages/ui/src/styles/tokens.css` and bridged to Tailwind utilities in `packages/ui/src/styles/theme.css`. **Zero hardcoded hex/rgb values in `.tsx`** (enforced by `scripts/check-ui-tokens.ts` and `@shadcn/lint` in `oxlint.config.ts`).

### 1.1 Surfaces & Palette

| Role | Token | Light (`[data-mode="light"]`) | Dark (`[data-mode="dark"]`) | Usage |
|---|---|---|---|---|
| Recessed Shell | `--ura-bg-surface` | `#F3F1EC` | `#0D0C0E` | Outer chrome, `56px` ActivityRail, titlebar |
| Elevated Canvas | `--ura-bg-canvas` | `#FCFBF9` | `#131214` | Main chat, split panes, bottom drawer (`16px` radius, `1px` border, zero shadow) |
| Elevated Card | `--ura-bg-elevated` | `#FFFFFF` | `#1a191d` | Raised cards, active tabs, pills on recessed surfaces |
| Subtle Surface | `--ura-bg-subtle` | `#F7F5F0` | `#17161A` | Recessed wells, inset sections, table headers |
| Frosted Surface | `--ura-surface-frosted-bg` | `#FCFBF9ED` | `#131214EF` | `blur(16px)` sheets & backdrops |
| Glass Floating | `--ura-glass-floating-bg` | `#FCFBF98F` | `#17161A8A` | `blur(24px) saturate(120%/125%)` popovers & menus |
| Control Fill (Rest / Hover / Selected) | `--ura-element-fill-{rest,hover,selected}` | `#26221D0A` / `12` / `1A` | `#F5F2EC0D` / `14` / `1D` | Translucent hover/press fills for buttons, rows, icons |
| Opaque Control Fill | `--ura-element-opaque-{rest,hover,selected}` | `#DFD8D0` / `#D9D2CA` / `#D5CEC6` | `#332D28` / `#3A3530` / `#413C37` | Non-translucent fills where glass/layer bleed is unwanted |
| Borders (Subtle / Strong) | `--ura-border-{subtle,strong}` | `#26221D14` / `#787066` | `#F5F2EC14` / `#908A82` | `1px` hairlines (fields, menus, dividers) vs active/emphasis outlines; cards and dropdown buttons use the transparent `--ura-edge-container` instead |
| Text (Primary / Secondary / Muted / Disabled) | `--ura-fg-{primary,secondary,muted,disabled}` | `#181614` / `#433E38` / `#575049` / `#9E968D` | `#EAE7E1` / `#CBC5BC` / `#ADA79E` / `#5B5650` | Hierarchy across chrome and chat |

### 1.2 Accent, Status, Safety & Role Tints

| Group | Tokens | Light | Dark | Notes |
|---|---|---|---|---|
| **Honey-Gold Accent** | `--ura-accent-solid` / `-hover` / `-on-solid` / `-fg` / `-subtle` | `#E5A31A` / `#D19110` / `#1B1508` / `#784A00` / `#FDF2D6` | `#F5C451` / `#F8D273` / `#191408` / `#F5C451` / `#2B2416` | Primary CTA, active rings, brand emphasis |
| **Success** | `--ura-status-success-{bg,fg,border}` | `#E8F5EE` / `#146C43` / `#1E8A56` | `#11251B` / `#4ADE80` / `#299D69` | Diff additions, healthy quota, pass badges |
| **Info** | `--ura-status-info-{bg,fg,border}` | `#EAF2FB` / `#1B5EA6` / `#2D7CD1` | `#111E2F` / `#60A5FA` / `#3B82CE` | Informational banners, progress bars |
| **Locked Safety (Warning)** | `--ura-safety-warning-{bg,fg,border}` | `#FCF0D9D9` / `#6E4300` / `#B06A0A` | `#2B1F08D9` / `#FBBF24` / `#C9951F` | Locked WCAG-AA; custom themes cannot weaken |
| **Locked Safety (Error)** | `--ura-safety-error-{bg,fg,border,solid,on-solid}` | `#FBE9E6D9` / `#8C1D1D` / `#C93B3B` / `#C93B3B` / `#FFFFFF` | `#391E20D9` / `#F87171` / `#D45454` / `#F87171` / `#141312` | Destructive actions, error alerts |
| **Locked Safety (Elevated)** | `--ura-safety-elevated-{bg,fg,border}` | `#F3E8FDD9` / `#59208A` / `#7B35B8` | `#28153BD9` / `#D6ADFF` / `#A86EE6` | Elevated permission / privilege gates |
| **Locked Focus Ring** | `--ura-safety-focus-ring` | `#9E6600` | `#F5C451` | `2px` width, `2px` offset (`--ura-focus-ring-*`) |
| **Role Tints (8)** | `--ura-role-{honey,sky,emerald,violet,coral,amber,rose,slate}-{bg,fg,dot}` | Pastel bg + AA fg + dot | Deep tinted bg + bright fg + dot | Subagent/role tags, category chips (fixed palette — see [Drift #9](#11-consistency--drift-audit)) |

### 1.3 Radii Grammar (Concentric 4-Step + Pill Scale)

| Radius | Token / Utility | Value | Canonical Surfaces |
|---|---|---|---|
| **Stacked Row / Tooltip** | `--ura-radius-row` / `rounded-row` | `8px` | Stacked list rows, menu items (`14px` popover − `6px` pad = `8px`), tooltips (`[role="tooltip"]`), thinking chips |
| **Control / Field** | `--ura-radius-control` / `rounded-control` | `12px` | `Input`, `Textarea`, `Select`, `InlineAlert`, `ChoiceCardGrid`, `ActionCardGrid` (`16px` panel − `4px` inset = `12px`) |
| **Floating Overlay / Group** | `--ura-radius-floating` / `rounded-floating` | `14px` | `GlassPopover`, `GlassMenu`, `Select` listboxes, settings `PropertyGroup` |
| **Workspace Panel / Modal / Card** | `--ura-radius-panel` / `rounded-panel` | `16px` | Main Chat canvas, `RightSplitHost` panes, `BottomDrawerHost`, `ModalShell`, `SectionCard`, Composer shell |
| **Pill / Circle** | `--ura-radius-pill` / `rounded-pill` | `9999px` | Standalone buttons, icon buttons, segmented controls, switches, badges, search/close pills, scrollbars |
| **Checkbox** | *(inline)* | `5px` | `16×16px` checkboxes |

### 1.4 Spacing, Typography & Motion

- **4px Grid:** `--ura-space-1` (`4px`) through `--ura-space-10` (`40px`), with half-steps `1_5` (`6px`), `2_5` (`10px`), `3_5` (`14px`).
- **Fonts:** UI `--ura-font-ui` (`Inter`, `12–13px`, weight `500`, lh `1.25`); Chat `--ura-chat-body-size` (`13.5px`, weight `400`, lh `1.65–1.7`); Code `--ura-font-code` (`JetBrains Mono`, `13px`, `tabular-nums`).
- **Motion Curves & Springs:**
  - Runtime springs (`packages/ui/src/primitives/motion/springs.ts`, published as `--ura-spring-<name>` + `-duration`):
    `snappy` (`220ms`, bounce `0.14`), `popover` (`300ms`, `0.18`), `soft` (`300ms`, `0.08`), `pane` (`380ms`, `0`), `expand` (`340ms`, `0`), `exit` (`240ms`, `0`).
  - CSS easings (`theme.css`): `--ura-ease-expo-out` (`cubic-bezier(0.16, 1, 0.3, 1)`), `--ura-ease-spring-tactile`, `--ura-ease-spring-soft`, `--ura-ease-spring-expressive`, `--ura-ease-snap-in`, `--ura-ease-whip`.
  - Origin Bloom (`bloom.ts`): opacity + scale from `scale(0.9)` on the `popover` spring (`300ms`, bounce `0.18`) / `150ms` close `[0.7, 0, 0.84, 0]`; glass roots rest at `scale: var(--ura-glass-rest-scale)` so the backdrop-filter never snaps when the spring reaches identity.
  - Accordions (`Collapse.tsx`): `ACCORDION_OPEN_DURATION_MS = 480ms` / `CLOSE = 360ms`, `cubic-bezier(0.16, 1, 0.3, 1)`.
  - Press micro-interaction: `--ura-press-scale: 0.96` (`80ms`). Reduced motion (`[data-reduced-motion="true"]` / `prefers-reduced-motion: reduce`) collapses durations to `0ms` and press scale to `1`.

---

## 2. Use This, Not That (Canonical Decision Guide)

When multiple primitives look similar, follow this table so every new surface matches the rest of the app.

| Need | ✅ Use This (Canonical) | ❌ Not This (Legacy / Wrong Layer) | Why |
|---|---|---|---|
| **Import base controls (`Button`, `Input`, `Select`, `Switch`, `SegmentedControl`)** | `packages/ui/src/primitives` barrel | Deep paths into one primitive's file | `primitives/` is the one primitives layer and its barrel the public surface. |
| **Modal dialog** | `ModalHost` + `modalRegistry` + `ModalShell` | A raw `<dialog>` (the old non-modal `Dialog` primitive was removed) | `ModalHost` coordinates `setModalOverlayActive(true)` for native `WebView2` panes and enforces split/palette sizing. |
| **Popover / Floating Panel** | `GlassPopover` (or `PopoverPortal` for custom content) | Custom `position: fixed` div or `Tooltip`'s `clampFloatingPopover` | `GlassPopover` applies `14px` frosted glass, `BLOOM_FROM_SCALE = 0.9` origin bloom, and registers WebView2 `SetWindowRgn` cutouts. |
| **Dropdown Action Menu** | `GlassMenu` | Raw `primitives/overlay/Menu.tsx` | `GlassMenu` wraps `Menu` with standardized glass surface, `GlassMenuAlign`, and `PopoverPortal` integration. |
| **Side Drawer / Slide-over** | `SecondaryDrawerHost` (left rail) or `PaneAside` (in-pane aside) | `primitives/overlay/Sheet.tsx` (deprecated) | `SecondaryDrawerHost` respects `WorkspaceShell` push-slide motion and `220–420px` resize bounds; `Sheet` is an uncoordinated floating panel. |
| **Workspace Pane Tabs** | `PaneTabBar` (inside `RightSplitHost` / `BottomDrawerHost`) | Custom tab strips or `primitives/tabs/Tabs.tsx` | `PaneTabBar` enforces corner-pinned `36px` height, `10×10` outward scoops, and the `+` registry bloom menu. Two strips are their own on purpose: `BrowserTabStrip` and the tab bar of `AutomationBuilder`. |
| **Settings / Section Navigation** | `IndexTabsHost` (with `VerticalTabList`) or `ListDetailHost` | Hand-rolled sidebar + content divs | Shared search, subpage navigation (`useIndexSubpage`), and unsaved leave-guard (`useLeaveGuard`). |
| **2–5 Mutually Exclusive Mode Toggle** | `SegmentedControl` (`32px` pill track) | `Tabs` or row of `PillButton`s | Built-in sliding spring indicator (`--ura-spring-soft`) and proper radio/segment semantics. The sidebar Active \| Done switch is the one override (`.ura-sidebar-view`): `32px` transparent track on `--ura-radius-control`, styled like the row buttons above it. |
| **Inline Pill Tabs (within a card/panel)** | `Tabs` (`variant="pills" \| "compact"`) | `PaneTabBar` | `PaneTabBar` is strictly for workspace split/drawer hosts. |
| **Icon-only Action Button** | `IconButton` (content/cards) or `ChromeIconButton` (`rail \| nav \| toolbar`) | Raw `<button>` or `<Button iconOnly>` directly | Enforces required `ariaLabel`, consistent `24/28/32/38px` square sizing, and chrome pressed states. |
| **Destructive Confirmation** | `HoldToConfirmButton` (inline) or `confirm-gate` via `ModalHost` | Instant click destructive `<Button>` | Prevents accidental data loss with tactile `1150ms` hold-to-confirm or modal confirmation. |
| **Scrollable Region** | `SmartScrollArea` (or `POPOVER_SURFACE_CLASS` with `.smart-scroll`); `FloatingScrollbar` only over a scroller that already exists | Raw `overflow-y-auto` | `.smart-scroll` hides thumbs when cursor is outside or at scroll edges. |
| **Chat Inline Card / Widget** | Register in `inlineBlockRegistry` + render via `InlineBlockHost` (or `CollapsibleCard` / `EmbeddedSection`) | Ad-hoc JSX inside `Timeline.tsx` | Keeps `Timeline` decoupled from feature blocks and ensures consistent hairline/collapse motion. |
| **AI-Generated Rich UI** | `GenUiBlock` + `OpenUiRenderer` (`usagii-genui` library) | Custom HTML strings or one-off chat widgets | Schema-validated Zod props, safe action plans (`@Set`, `@ToAssistant`, `@OpenUrl`), and native token parity. |

---

## 3. Layout & Workspace Hosts

All workspace layout hosts live in `packages/ui/src/primitives/`. **Zero `features/*` imports allowed.**

| Primitive | Import / Path | Key Props & Constants | Invariants & Role |
|---|---|---|---|
| `WorkspaceShell` | `primitives/shell/WorkspaceShell.tsx` | `rail`, `drawer`, `drawerRevealPx`, `topBar`, `main`, `rightSplit`, `overlays`, `splitFocused` | Root recessed shell (`--ura-bg-surface`, `56px` rail) framing elevated `--ura-bg-canvas` (`16px` radius). |
| `ShellTitleBar` | `primitives/shell/ShellTitleBar.tsx` | `brand`, `leading`, `trailing`, `windowControls`, `platform?` | The `topBar`: logo + sidebar toggle on the left and window controls on the right; on macOS traffic lights + toggle on the left and the logo on the right. |
| `AppLogo` | `primitives/shell/AppLogo.tsx` | `label`, `class?` | usagii lockup SVG filled from `--ura-accent-solid` / `--ura-fg-primary`, so it follows the theme. |
| `AppWordmark` | `primitives/shell/AppLogo.tsx` | `label`, `class?` | The word from the logo without the emblem; the page sets its width. |
| `MoonProgress` | `primitives/shell/MoonProgress.tsx` | `value` (0 to 1), `label`, `progress?`, `class?` | The logo's rabbit before a moon that waxes with `value`; with `progress` it is a progress bar. |
| `WindowControls` | `primitives/shell/WindowControls.tsx` | `labels`, `windowLabel?` | Native-style titlebar window buttons. `windowLabel` controls a separate pane window instead of the main one. |
| `DetachedWindowHost` | `primitives/detached-window/DetachedWindowHost.tsx` | `window`, `title`, `onReady`, `onLost`, `onStartDrag`, `onToggleMaximize` | Draws its children into another OS window with this page's styles and events. |
| `ActivityRail` | `primitives/rail/ActivityRail.tsx` | `items: ActivityRailActionItem[]`, active state | `56px` vertical icon rail driving `SecondaryDrawerHost`. |
| `ActivityRailItem` | `primitives/rail/ActivityRailItem.tsx` | `entry: ActivityRailItemEntry` | Single rail slot (internal to rail; not in top barrel). |
| `SecondaryDrawerHost` | `primitives/rail/SecondaryDrawerHost.tsx` | `DEFAULT=264px`, `MIN=220px`, `MAX=420px`, `drawerRegistry` | Push-sliding left drawer beside `ActivityRail`; horizontal drag-resize. |
| `RightSplitHost` | `primitives/split-pane/RightSplitHost.tsx` | `MAX_RIGHT_PANES = 2`, `panes`, `registry`, `fused`, `overlay`, `expanded`, `primarySplitter`, `resolveSpawnEntries` | Manages up to **2 concurrent right panes** (`1 Main + 2 Right = 3 Panes max`); auto-collapses when last tab closes. |
| `PaneContainer` | `primitives/split-pane/PaneContainer.tsx` | `PANE_KEEP_ALIVE_MAX = 4`, `RightPaneColumnState`, `RightPaneTabState` | Single right-pane column with `PaneTabBar` and keep-alive tab slots. |
| `PaneLauncher` | `primitives/split-pane/PaneLauncher.tsx` | `items: PaneLauncherItem[]` | Empty-pane / new-tab launcher surface. |
| `PaneAside` | `primitives/split-pane/PaneAside.tsx` | `DEFAULT=160px`, `MIN=120px`, `MAX=360px` | Resizable secondary aside docked inside a pane. |
| `BottomDrawerHost` | `primitives/bottom-drawer/BottomDrawerHost.tsx` | `MIN=140px`, `DEFAULT=220px`, `MAX=560px`, `MAX_RATIO=0.65`, `open`, `tabs`, `activeTabId`, `registry` (the host toggles `open`; `Ctrl+\`` is the `layout.toggleTerminal` manifest entry, not a drawer prop) | Docks **strictly inside Main Chat column** (never spans under `RightSplitHost`); shares `PaneTabBar`. |
| `ListDetailHost` | `primitives/list-detail/ListDetailHost.tsx` | `items: ListDetailItem[]`, `addAction?: ListDetailAddAction` | Master-detail split layout (e.g., Agents, Subagents, Workflows) using `VerticalTabList`. |
| `Splitter` | `primitives/split-pane/Splitter.tsx` | Orientation, drag-resize callbacks | Resizable divider handle used by every layout host. |

---

## 4. Navigation & Tabs

| Primitive | Import / Path | Key Props & Variants | Notes |
|---|---|---|---|
| `PaneTabBar` | `primitives/tabs/PaneTabBar.tsx` | `tabs: PaneTabItem[]`, `spawnEntries: PaneSpawnEntry[]`, `+` bloom menu | Shared by `RightSplitHost` and `BottomDrawerHost`. Flush corner-pinned hybrid, `36px` height, `10×10` outward scoops, active tab continuous with the page below on a recessed strip, `PaneTabMenu` on right-click, collapse button. |
| `IndexTabsHost` | `primitives/tabs/IndexTabsHost.tsx` | `tabs: IndexTab[]`, `groups: IndexTabGroup[]`, `search: IndexSearchConfig`, `useIndexSubpage`, `useIndexHeaderSearch`, `useLeaveGuard` | Settings Hub & multi-section modal navigator with live search and subpage stack. |
| `VerticalTabList` | `primitives/tabs/VerticalTabList.tsx` *(re-exported from `primitives`)* | `items: VerticalTabItem[]`, `variant?: 'list' \| 'index'`, `activeLine?` | Vertical grouped tab rail with soft-spring sliding accent line. |
| `Tabs` | `primitives/tabs/Tabs.tsx` | `ariaLabel`, `tabs: TabItem<T>[]`, `value`, `size?: 'regular' \| 'compact'` (`'regular'`; legacy `variant="compact"` supported), `onChange` | Unified hairline-underlined tab switcher in two sizes (`36px` / `28px`) with `VerticalTabList`-matched hover/active tint and soft-spring horizontal accent line. |
| `SubpageBackButton` | `primitives/controls/SubpageBackButton.tsx` | Back navigation label & click handler | Standardized back button for `IndexTabsHost` subpages. |
| `Pagination` | `primitives/controls/Pagination.tsx` | Page index, page count, `onChange` | Compact page stepper (used in paginated `DataTable` / GenUI `Table`). |

---

## 5. Overlays, Modals & Feedback

### 5.1 Modals, Popovers & Menus

| Primitive | Path | Key Props & Variants | WebView2 & Glass Behavior |
|---|---|---|---|
| `ModalHost` | `primitives/modal/ModalHost.tsx` | `activeModal: ActiveModalEntry`, `registry` | Signals `setModalOverlayActive(true)` so native WebView2 panes park/screencast under the backdrop. |
| `ModalShell` | `primitives/modal/ModalShell.tsx` | `open`, `title`, `description?`, `size?: 'sm'\|'md'\|'lg'\|'xl'\|'palette'`, `layout?: 'default'\|'split'`, `dismissible?`, `modal?`, `origin?`, `footer?` | Canonical modal frame. Split layout: `min(1300px, …) × min(860px, …)` with `--ura-modal-gutter`. |
| `GlassPopover` | `primitives/overlay/GlassPopover.tsx` | Anchor, placement (`'down'\|'up'\|'left'\|'right'`), open state, bloom origin, `padding?: 'default'\|'compact'` (compact for small cards such as the Inspector's) | Frosted glass (`blur(24px)`, `14px` radius, `6px` pad, `max-h: 360px`), origin bloom `0.9 → 1`, registers `SetWindowRgn` cutout. |
| `GlassMenu` | `primitives/overlay/GlassMenu.tsx` | `items: GlassMenuItem[]`, `variant: GlassMenuVariant`, `align: GlassMenuAlign` | Canonical dropdown action menu; wraps `primitives/overlay/Menu`. |
| `PopoverPortal` | `primitives/overlay/PopoverPortal.tsx` | `placement ('down'\|'up'\|'left'\|'right')`, `align ('start'\|'end')`, optional container for side placements (a `'left'` panel sits outside the container, falling back below or above when cramped), `createPopoverBloom` | Low-level portal + positioning + bloom engine shared by `Select`, `Menu`, `GlassPopover`. |
| `GlassToastHost` | `primitives/overlay/GlassToastHost.tsx` | `toast`, `spawnToast`, `dismissToast`, `ToastTone` | Floating toast stack (`16px` radius, frosted glass). |
| `Sheet` ⚠️ | `primitives/overlay/Sheet.tsx` (`@deprecated`) | `open`, `title`, `description?`, `actions?`; scrollable body | Uncoordinated slide-over. **Prefer `SecondaryDrawerHost` or `PaneAside`.** |
| `Menu` ⚠️ | `primitives/overlay/Menu.tsx` | `items: MenuItem[]`, `variant?: 'default'\|'ghost'`, `placement`, `align` | Internal base wrapped by `GlassMenu`. **Prefer `GlassMenu`.** |
| `Command` | `primitives/command/` | `CommandRoot` (`filter?: fn \| false`, `value`/`onValueChange`, `loop?`, `selectOnTab?`, `onEscape?`, `controllerRef?`), `CommandInput`, `CommandList`, `CommandGroup`, `CommandHeadingButton`, `CommandItem` (`shortcut?`), `CommandEmpty`, `CommandPopover` (list in a popover with pinned search and `footer?`), `fuzzyScore` | Keyboard-first listbox behind the command palette and the composer trigger menus. A controller lets an outside input (the composer) drive it without losing focus. |
| `CommandPalette` | `features/command-palette/CommandPalette.tsx` | `ModalComponentProps<CommandPalettePayload>` | Ctrl+K / Cmd+K, registered as `command-palette`. Rows call real actions; a row whose handler is not set is left out. Each row is an icon well, a label, a muted detail and an end note or shortcut (`.ura-palette-*`). Groups: Actions (new session, new worktree session, harness/model, compact context), View (terminal, light or dark, settings), Open beside the chat (panes; at the limit a row is disabled and says how many are open), Recent sessions, Projects. Text comes from `palette.*` strings in all four locales; key hints sit in the foot. Shut while the engine reconnects and during IME composition. |
| `Tooltip` | `primitives/overlay/Tooltip.tsx` | `content`, `placement?`, `align?`, `maxWidth?`, `open?`, `defaultOpen?`, `children: (triggerProps) => JSX` | Portaled `8px` frosted tooltip via `PopoverPortal` + `createPopoverBloom` (`snappy` spring), viewport-clamped `280px` max-width wrapping. |

### 5.2 Feedback & Native WebView2 Bridges

| Primitive | Path | Key Props / Exports | Purpose |
|---|---|---|---|
| `InlineAlert` | `primitives/controls/InlineAlert.tsx` | `message`, `tone?: 'error'\|'warning'` (`'error'`), `variant?: 'boxed'\|'docked'` (`'boxed'`), `action?` | Locked safety-token alert banner (`ErrorIcon`, `WarningIcon`). |
| `ErrorBoundaryCard` | `primitives/controls/ErrorBoundaryCard.tsx` | `name?`, `title?`, `layout?: 'card' \| 'surface'`, `retryLabel?`, `onReset?` | Standardized Solid `<Errored>` fallback surface. |
| `WebView2Surface` | `primitives/webview-surface/WebView2Surface.tsx` | `mode: WebView2SurfaceMode`, `viewportInset`, `liveBloomCutout`, `insetTransformOrigin` | Native WebView2 host with screencast fallback & cutout syncing. |
| `WebViewPopoverBackdrop` | `primitives/webview-surface/WebViewPopoverBackdrop.tsx` | `BackdropRect`, `computeInnerBackdropStyle`, `createClonedBackdropBitmap` | Cloned backdrop bitmap for frosted popovers over WebView2. |
| `OverlayBoundsRegistry` | `primitives/overlay/OverlayBoundsRegistry.ts` | `registerOverlayBounds`, `registerSurfaceBounds`, `getSurfaceIntersection` | Tracks popover/surface geometry for WebView2 cutouts. |
| `modal-overlay-bridge` | `primitives/modal/modal-overlay-bridge.ts` | `setModalOverlayActive`, `setPopoverOverlayActive`, `getOverlappingPopoverCutouts` | Global bridge coordinating native WebView2 visibility. *(Missing `@primitive` header)* |

---

## 6. Form & Input Controls

### 6.1 Buttons & Actions

| Control | Path | Variants / Sizes / Defaults | Notes |
|---|---|---|---|
| `Button` | `primitives/controls/Button.tsx` | `variant?: 'primary'\|'secondary'\|'ghost'\|'destructive'` (**default `'secondary'`**), `tone?: 'default'\|'info'`, `size?: 'xs'(24px)\|'sm'(28px)\|'md'(32px)\|'lg'(38px)` (default `'md'`), `radius?: 'pill'\|'row'` (default `'pill'`), `leadingIcon?`, `trailingIcon?`, `loading?`, `iconOnly?`, `ripple?`, `shine?` | Primary button primitive. Note default variant is `'secondary'`, not `'primary'`. |
| `IconButton` | `primitives/controls/IconButton.tsx` | `ariaLabel` (req), `icon` (req), `variant?: 'primary'\|'secondary'\|'ghost'\|'destructive'` (`'ghost'`), `size?: 'xs'\|'sm'\|'md'\|'lg'` (`'sm'`), `radius?: 'pill'\|'row'` (`'pill'`), `active?`, `loading?` | Square icon-only button wrapping `<Button iconOnly>`. With `loading`, a spinner replaces the icon. |
| `PillButton` | `primitives/controls/PillButton.tsx` | Extends `ButtonProps` with `radius="pill"` locked | Explicit pill button wrapper. |
| `ChromeIconButton` | `primitives/controls/ChromeIconButton.tsx` | `variant: 'rail'\|'nav'\|'toolbar'` (req), `size?` (`toolbar→sm 28px`, `rail/nav→md 32px`, `lg 38px`), `pressed?`, `quietPressed?`, `shortcut?` | Window/rail/toolbar chrome icon button with quiet pressed state. |
| `DashedAddButton` | `primitives/controls/DashedAddButton.tsx` | `label`, `empty?`, `emptyTitle?`, `emptyDescription?`, `icon?`, `bare?`, `onClick` | Dashed slot button for adding items (e.g., subagents, providers, rules). |
| `HoldToConfirmButton` | `primitives/controls/HoldToConfirmButton.tsx` | `variant?: 'destructive'\|'secondary'` (`'destructive'`), `iconOnly?: 'circle'\|'square'`, `durationMs?` (`1150`), `holdingLabel?`, `confirmedLabel?`, `onConfirm` | Tactile press-and-hold fill confirmation for dangerous actions. |
| `SplitMenuButton` | `primitives/controls/SplitMenuButton.tsx` | `label`, `icon`, `onClick`, `menuLabel`, `items: SplitMenuItem[]`, `onSelect`, `defaultTag?` | Primary action button fused with a chevron dropdown menu. |
| `ActionRow` | `primitives/controls/ActionRow.tsx` | Row label, description, trailing action | Clickable `8px`-radius action row. |
| `UnstyledButton` | `primitives/controls/UnstyledButton.tsx` | `UnstyledButton.recipes.ts` | Accessible reset button + shared recipe helpers. |

### 6.2 Text, Selection & Value Inputs

| Control | Path | Key Props & Geometry | Notes |
|---|---|---|---|
| `Input` | `primitives/controls/Input.tsx` (also exported from `primitives/form`) | `label` (req), `hideLabel?`, `value`, `type?: 'text'\|'search'\|'url'\|'email'\|'password'`, `clearable?`, `helperText?`, `error?`, `onInput` | `36px` height, `rounded-control` (`12px`, `--ura-radius-control`). |
| `Textarea` | `primitives/controls/Textarea.tsx` | `label` (req), `value`, `mono?`, `maxLength?`, `helperText?`, `error?`, `onInput`, `onPaste?` | Auto-grows `120–360px` (`ura-autogrow`), `12px` radius. |
| `UnstyledInput` | `primitives/controls/UnstyledInput.tsx` | Bare accessible input reset | For custom composite fields (e.g., search bars, tag inputs). |
| `Select` | `primitives/controls/Select.tsx` (also exported from `primitives/form`) | `label`, `value`, `options: SelectOption<T>[]`, `variant?: 'default'\|'ghost'\|'icon'`, `compact?` (`28px` vs `36px`), `placement`, `align`, `onChange` | `PopoverPortal`-backed listbox with groups, details, and badges. |
| `Checkbox` | `primitives/controls/Checkbox.tsx` | `label?`, `ariaLabel?`, `checked`, `indeterminate?`, `disabled?`, `error?`, `onChange` | `16×16px`, `5px` radius, supports `aria-checked="mixed"`. |
| `Switch` | `primitives/controls/Switch.tsx` (also exported from `primitives/form`) | `label?`, `ariaLabel?`, `checked`, `disabled?`, `error?`, `onChange` | `36×20px` pill track, `role="switch"`. |
| `SegmentedControl` | `primitives/controls/SegmentedControl.tsx` | `ariaLabel`, `options: SegmentOption<T>[]`, `value`, `variant?: 'neutral'\|'accent'` (`'neutral'`), `compact?` (`28px` vs `32px`), `onChange` | Pill track (`3px` inset) with `--ura-spring-soft` sliding indicator. `SegmentOption.icon?: () => JSX.Element` puts a `14px` glyph before the label (`.ura-segmented-icon`, `aria-hidden`). `.ura-sidebar-view` (sessions pane Active \| Done, with icons) uses a `32px` pill track with `26px` segments, sized to its content on the recessed `--ura-bg-canvas` fill. |
| `RadioRowList` | `primitives/controls/RadioRowList.tsx` | `label`, `options: RadioRowOption[]` (`id`, `label`, `description?`, `disabledReason?`), `value`, `quiet`, `onChange` | Stacked `8px` radio rows with inline disabled reasons. |
| `CheckboxRowList` | `primitives/controls/CheckboxRowList.tsx` | `label`, `options: CheckboxRowOption[]` (`id`, `label`, `description?`, `disabledReason?`), `value: string[]`, `onChange(next, id, checked)` | Stacked `8px` multi-select rows with a trailing check; picked rows fill amber. |
| `DetentSlider` | `primitives/controls/DetentSlider.tsx` | `ariaLabel`, `options: DetentOption[]` (`≥2`), `value?`, `unsetLabel?`, `tone?: 'default'\|'low'\|'medium'\|'high'\|'xhigh'\|'max'`, `sparkles?`, `hideTicks?`, `onChange` | Magnetic detent slider with effort gradient fills, hover preview when unset & breakaway physics. |
| `RangeSlider` | `primitives/controls/RangeSlider.tsx` | `ariaLabel`, `value`, `min? (0)`, `max? (100)`, `step? (1)`, `label?`, `valueText?` (a pill over the track; without a `label`, plain text beside it), `onChange` | Continuous numeric range slider. |
| `NumberStepper` | `primitives/controls/NumberStepper.tsx` | `ariaLabel`, `value`, `min`, `max`, `step? (1)`, `unit?`, `size? (md)`, `defaultValue?`, `onChange` | Increment/decrement stepper with optional reset-to-default button. |
| `DatePicker` | `primitives/controls/DatePicker.tsx` | Date value, `min`, `displayValue`, `size? (md)`, `onChange` | Calendar popover date selector; `lg` is a headline with day arrows. |
| `TimeField` | `primitives/controls/TimeField.tsx` | `value` (`HH:mm`), `ariaLabel`, `hourLabel`, `minuteLabel`, `size? (md)`, `stepMinutes? (30)`, `onChange` | Hour and minute with arrow buttons that step the time. |
| `ExpandingChoiceBar` | `primitives/controls/ExpandingChoiceBar.tsx` | `lead`, `groups` (`id`, `label`, `icon`, `options`), `value`, `pinned`, `maxInline`, `onChange`, `onPinnedChange`, `children` | One choice from a long, grouped list in a toolbar, where a popover would cover a native view. |
| `ToggleGrid` | `primitives/controls/ToggleGrid.tsx` | `options` (`value`, `label`, `ariaLabel?`), `selected`, `columns`, `tone`, `onToggle` | Several choices from short labels, such as weekdays. |
| `ColorPicker` | `primitives/controls/ColorPicker.tsx` | Hex/color value, swatches, `onChange` | Theme/color picker control. |
| `TagChipInput` | `primitives/controls/TagChipInput.tsx` | `tags`, `placeholder?`, `maxTags?`, `error?`, `onChange` | Multi-tag pill chip editor. |
| `AttachmentChip` | `primitives/controls/AttachmentChip.tsx` | `label`, `icon?`, `preview?`, `onRemove?`, `removeLabel?`, `open?`, `data?`, `as?` | The one attachment pill (file, picture, annotation, quote, session, pull request, issue); pressing it opens a short preview. |
| `InlineAttachmentBar` | `primitives/controls/InlineAttachmentBar.tsx` | `attachments`, `disabled?`, `onAdd`, `onRemove`, `maxAttachments?` | Compact file/image attachment strip of `AttachmentChip` pills. |

### 6.3 Form Layout & Persistence

| Control | Path | Exports & Purpose |
|---|---|---|
| `PropertyGroup` / `PropertyRow` / `PropertyIdentity` | `primitives/form/PropertyRow.tsx` | Settings card (`14px` `--ura-radius-group`) with aligned label/description/control rows. |
| `StickyActionBar` | `primitives/form/StickyActionBar.tsx` | Pinned bottom bar for contextual actions (save forms pass Discard / Save and pair it with `useLeaveGuard`); rises in and sinks out through `<Presence />`. |

---

## 7. Cards, Lists & Display

| Primitive | Path | Key Props & Variants | Visual Grammar |
|---|---|---|---|
| `SectionCard` | `primitives/display/SectionCard.tsx` | `ariaLabel`, `title?`, `trailing?`, `header?`, `idle?`, `collapsible?`, `open?`, `defaultOpen? (true)` | `rounded-panel` (`16px`, `--ura-radius-panel`) card with idle / static / `<Collapse>` modes; base for Inspector cards. |
| `DeviceViewport` | `primitives/display/DeviceViewport.tsx` | `mode: 'desktop' \| 'mobile'`, `class?` | Frames a preview at a device width: desktop fills its host, mobile caps it at `--ura-device-viewport-mobile-width` (390px); the switch eases `max-width` and snaps under reduced motion. Used by `MockCanvas`. |
| `CollapsibleCard` | `primitives/inline-block/CollapsibleCard.tsx` | Header, open/defaultOpen, children | Collapsible inline card using `Collapse` (`480ms`/`360ms`). |
| `EmbeddedSection` | `primitives/inline-block/EmbeddedSection.tsx` | `EmbeddedSectionContext` | Hairline-framed embedded section for GenUI / inline chat blocks. |
| `ChoiceCardGrid` | `primitives/controls/ChoiceCardGrid.tsx` | `ariaLabel`, `value`, `items: ChoiceCardItem[]`, `busyId?`, `onChange` | `148px` tall, `min 260px` cards (`12px` radius) with `2px` selection ring & badges (`neutral\|info\|success`). |
| `ActionCardGrid` | `primitives/controls/ActionCardGrid.tsx` | `ariaLabel`, `items: ActionCardItem[]` (`href?` makes a card a link), `onOpen?`, `leadingAction?`, `density?: 'default'(72px)\|'tall'(120px)` | Actionable card grid with optional dashed leading add-card. |
| `GenUiInfoCardGrid` | `features/genui/GenUiInfoCardGrid.tsx` (GenUI-only) | `chips?`, `items: InfoCardItem[]`, `InfoCardTone ('neutral'\|'accent'\|'info'\|'success'\|'warning'\|'error')` | 2–3 column metric/info cards with `28×28px` icon squircles. |
| `DataTable` | `primitives/genui/DataTable.tsx` (GenUI-only) | `columns`, `rows`, `sortable?`, `sort?`, `onSortChange?`, `caption?`, `emptyMessage?` | Cycles `asc → desc → unsorted`; parses inline `:badge[...]` syntax. |
| `CommitGraph` | `primitives/display/CommitGraph.tsx` | `items: CommitGraphItem[]`, `variant?: 'default'\|'inline'`, `compact?`, `onSelectCommit?` | Multi-lane (`MAX_LANES = 5`) SVG git commit rail with diff stats & refs. |
| `UsageMeter` family | `primitives/display/UsageMeter.tsx` | `UsageMeter` (`billing: 'quota'\|'credit'\|'unbounded'`, `size: 'sm'26\|'md'36\|'lg'44px`), `UsageMeterIcon`, `UsageMeterBar`, `UsageMeterSparkbar`, `usageMeterTone` | Threshold tones: `≥50%` success, `21–49%` warning, `≤20%` error. |
| `ProgressBar` | `primitives/display/ProgressBar.tsx` | `value` (`0–100`), `tone?: 'neutral'\|'accent'\|'info'\|'success'\|'warning'\|'error'` (`'info'`) | `6px` pill progress track. |
| `Badge` | `primitives/display/Badge.tsx` | `tone?` (7 tones incl. `accent`), `size?: 'xs'\|'sm'`, `variant?: 'subtle'\|'solid'`, `shape?: 'pill'\|'square'`, `showIcon?`, `interactive?` | Borderless tonal/solid badge. `warning` tone always renders the warning icon and prefixes localized `"Warning:"` (R6 accessibility rule). |
| `EmptyState` | `primitives/display/EmptyState.tsx` | `icon?`, `title?`, `description` (req), `action?`, `compact?` | Centered empty placeholder with `40×40px` icon well. |
| `ThemeSwatchPreview` | `primitives/display/ThemeSwatchPreview.tsx` | `palette: SwatchPalette` | Mini multi-color swatch preview for theme pickers. |
| `ResizableStage` | `primitives/split-pane/ResizableStage.tsx` | `size`, `resizable`, `frame`, `onResize`, `onReset` | Content at a chosen size with draggable right, bottom and corner handles (browser device emulation). |
| `FadeTruncate` | `primitives/controls/FadeTruncate.tsx` | Text string | Tab labels: fades out at the end when the text does not fit. |
| `MiddleTruncate` | `primitives/controls/MiddleTruncate.tsx` | Text string | Preserves start & end of long file paths / IDs. |
| `List` / `VirtualList` | `primitives/display/List.tsx`, `primitives/virtual/VirtualList.tsx` | `ListProps`, `ListItemRenderState`, `createVirtualizer` (`primitives/virtual/`) | Keyboard-navigable list + virtualized list. |
| `ReorderList` | `primitives/reorder/ReorderList.tsx` | `ReorderListProps`, `ReorderItemRenderContext` | Drag-to-reorder list with FLIP animation. |
| `SmartScrollArea` | `primitives/controls/SmartScrollArea.tsx` | Children, scroll props | `.smart-scroll` container (`3px` pill thumb hidden at edges / outside hover). |
| `FloatingScrollbar` | `primitives/controls/FloatingScrollbar.tsx` | `viewport`, `watch?` | The floating thumb that `SmartScrollArea` wraps; use it directly only over a scroller that already exists (session list, model menu, composer box, background tasks). |
| `Icon` + `icons.tsx` | `primitives/icon/{Icon,icons}.tsx` | `IconProps` (`opticalOffset`), 197 exported semantic icons (`Activity`, `ArrowUp`, `ChevronDown`, `History`, `TextWrap`, …) | Unified `2px` stroke icon system (`--ura-icon-stroke`). |

---

## 8. Motion & Presence

All `motion/mini` imports are strictly confined to `packages/ui/src/primitives/motion/*` (verified by `bun run verify`).

| Primitive / Utility | Path | Contract |
|---|---|---|
| `Collapse` | `primitives/motion/Collapse.tsx` | Smooth height accordion (`ACCORDION_OPEN_DURATION_MS = 480`, `CLOSE = 360`, `cubic-bezier(0.16, 1, 0.3, 1)`). |
| `OrbitalIconSpinner` | `primitives/motion/OrbitalIconSpinner.tsx` | Orbiting spinner wrapping `<BrainIcon />` for live thinking indicators (no yellow circle). |
| `Presence` | `primitives/motion/RetainedPresence.tsx` | Retains unmounting DOM until exit animation finishes. |
| `StreamingText` | `primitives/motion/StreamingText.tsx` | Token-by-token streaming text reveal (`--ura-stream-token-enter: 240ms`). |
| `springs.ts` | `primitives/motion/springs.ts` | `SPRING_PRESETS` (`snappy`, `popover`, `soft`, `pane`, `expand`, `exit`), `installSpringTokens`. |
| `bloom.ts` | `primitives/motion/bloom.ts` | `animateOriginBloom`, `BLOOM_FROM_SCALE = 0.9`, `BLOOM_OPEN_DURATION_MS = 300` (`popover` spring), `BLOOM_CLOSE_DURATION_MS = 150`. |
| `animate.ts` / `presence.ts` / `flip.ts` / `flat-pill.ts` | `primitives/motion/*.ts` | `motionAnimate`, `createPresence`, `sizePresence`, `flexPresence`, `createFlipList`, pill indicator transitions. |

---

## 9. Typed UI Registries

All registries live in `packages/ui/src/registries/` and decouple generic primitive hosts from domain features.

| Registry | File | Exported in `registries/index.ts`? | Registered Kinds / Slot Contract |
|---|---|---|---|
| `rightPaneRegistry` | `rightPaneRegistry.ts` | ✅ Yes | `RightPaneComponentProps { paneId, tabId, kind, hidden?, onClose }` — `browser`, `terminal`, `side-chat`, `file-explorer`, `diff`, `git`, `git-history`, `context-inspector`, `subagent-chat` *(+ runtime `preview`, `new-tab` via escape hatch)* |
| `bottomPaneRegistry` | `bottomPaneRegistry.ts` | ✅ Yes | `BottomPaneComponentProps { tabId, kind, hidden?, onClose }` (+ `headerActions?`, `floatingAccessory?`) — `terminal`, `verify-output`, `code-mode` |
| `inlineBlockRegistry` | `inlineBlockRegistry.ts` | ✅ Yes | `InlineBlockComponentProps { id, kind, resourceUri?, payload }` — `reasoning-pill`, `subagent-card`, `inline-diff`, `inline_question`, `approval-gate`, `ephemeral-secret`, `jit-tool-install`, `jit_install`, `mcp-ui`, `genui-block` *(+ runtime `auto-verify-receipt`, `git-graph`)* |
| `drawerRegistry` | `drawerRegistry.ts` | ✅ Yes | `DrawerComponentProps { drawerId, onClose }` — `threads`, `explorer`, `extensions`, `automation` on the rail; `archive` and `git` registered with `hideFromRail: true` |
| `modalRegistry` | `modalRegistry.ts` | ✅ Yes | `ModalComponentProps { modalId, payload, onClose }` — `command-palette`, `settings-hub`, `confirm-gate`, `custom-provider-wizard`, `onboarding` |
| `settingsRegistry` | `settingsRegistry.ts` | ✅ Yes *(omits `SettingsGroup` type)* | Sections `{ id, label, description?, icon?, group?, tint?, component, entries? }` + `groups()`, `search()` |
| `slashCommandRegistry` | `slashCommandRegistry.ts` | ✅ Yes | `{ id, command, group, description?, detail?, glyph?, tone?, acceptsArgs?, argumentsSchema?, disabled?, hidden?, matchPrefix?, run? }`; a command with `argumentsSchema` opens `ComposerArgumentsBar` |
| `mentionProviderRegistry` | `mentionRegistry.ts` | ✅ Yes | `{ prefix, kind, mode: 'named'\|'scoped'\|'single', label, search, resolve? }` across the triggers: `@` files, context, agents and sessions (`@file:`, `@folder:`, `@symbol:`, `@diff`, `@staged`, `@commit:`, `@branch:`, `@terminal`, `@agent:`, `@thread:`), `/` commands, `$` skills, `#` snippets; `!` lists nothing. Git and file sources are secret-masked on resolve. |
| `usageMeterRegistry` | `usageMeterRegistry.ts` | ✅ Yes | `{ id, providerId, label, sourceKind: 'quota'\|'credit', meter }` |
| `createTerminalProfileRegistry` / `TerminalProfileRegistry` | `terminalProfileRegistry.ts` | ✅ Yes | `{ id, label, icon? }` |

---

## 10. Chat Components, Inline Blocks & GenUI Macros

### 10.1 Core Chat Surface (`packages/ui/src/components/chat/`)

- **Timeline & Messages:** `Timeline.tsx`, `timeline/UserPromptBubble.tsx`, `timeline/MarkdownReplyBody.tsx`, `timeline/PendingSteersList.tsx`, `timeline/PromptNavigator.tsx`, `PassageToolbar.tsx`.
- **Timeline markers (`timeline/ContextDividers.tsx`):** `HarnessSwitchDivider` (a smooth wavy line, one SVG path on each side, above the first turn on a new harness: `A → B` with both harness icons and one line on what the new harness got of the chat), `CompactionDivider` (dashed `Context compacted` line under the last summarised turn; its label is a toggle with a chevron that opens the summary in place, as muted text in a short centred area with who wrote it, the token change and icon buttons for Copy and Open beside the chat; folded by default), `CompactingBlock` (live `Compacting context…` row at the end of the chat, with the elapsed time; it opens by itself when the first summary text arrives and streams it in the same place, following the newest lines like the thinking block, unless the reader folds it), and `CompactionSummaryDoc` (the compacted context in the `compaction-summary` side pane: who wrote it, the token change, Copy and the summary; while compaction runs it shows the summary as the utility model writes it, from `context.compaction.state` `running` pushes that carry `summaryMd`). An Open beside the chat pick follows a live compaction: once it settles the pane shows the newest checkpoint.
- **Side chat:** `SideChatPane` (one Side chat, quote or not: full composer, an optional pinned passage that can be folded or removed, one Clear), `SideChatComposer`, `SideChatModelCapsule`; `SubagentSideChatPane` is view-only (a subagent works from its brief), with a bottom bar that says why and holds Stop or Retry, permission requests above it, and steps oldest first.
- **Thinking & Tool Trail:** `thinking/ThinkingBlock.tsx` (`OrbitalIconSpinner` + semantic chapter grouping + live open / auto-collapse on completion; alternating thinking and tool-call blocks in the order they happened, older ones sealed; internal tool rows & `FullOutputBlock` — no standalone exported tool-call block).
- **Composer (`composer/`):** `Composer.tsx`, `ModelPicker` (its list eases to a new height whenever the rows change: a harness switch, a provider folded or opened, a provider filter, a search or a star; rows that come into view fade in and the scrollbar stays hidden while it moves, and reduced motion snaps), `ModelPickerGroup`, `ModelHarnessStrip`, `ModelEffortCapsule`, `EffortSlider`, `EffortPopover`, `IconPillMenu` (`triggerMode="field"` with `placement="down"` puts the same menu in a settings row: icon, chosen option and chevron), `ComposerPopover`, `ComposerSendButton`, `ComposerDraftParts`, `ComposerInlineEditor` (the one message box: text and chips for attached sessions, files, pull requests and pasted images share one flow, like OpenChamber; a chip goes in at the caret and Backspace or its X removes it), `ComposerContextRing`, `MicButton`, `SlashCommandMenu`, `DraftTargetBar` (the row under the composer on a blank new-session draft: Project ▾, Branch ▾ and Local / New worktree chips; each menu ends with a separator and a New project… / New branch… action; the picks live in `lib/draft-target.ts` and apply when the first message is sent).
- **Composer triggers (`features/composer/`):** `ComposerTriggerPopover` (the menu above the composer for `@ / $ # !`), `trigger-controller.ts` (shared grammar; keeps inline code and fenced blocks literal), `ComposerArgumentsBar` (fields for a `/` command's `argumentsSchema`), `QueuedFollowUpStrip` (follow-ups queued while a turn runs, shown inside the composer box at the top through its `queuedFollowUps` prop, with Steer, Edit and Delete), `bind-mention-providers.ts`, `custom-commands.ts`.
- **Navigation:** `sidebar/ThreadSidebar.tsx`, `ThreadRow` (two lines: name and age, then branch with the worktree icon and the status mark), `SidebarRenameInput` (the field all renames share), `SessionStatusMark`, `LimitedThreadList` (one list cut to the Sessions per list setting, with Show more), `SessionHoverCard` (the card beside the pane that all rows share), `SidebarSettingsMenu` (Session settings), `SidebarSections` (Pinned and Workspace), `sidebar-prefs.ts` (what the pane remembers), `DraftRow` (an unsent new session: its first words in italics and a pencil mark, "Draft Session" on hover), `ProjectThreadGroup`, `SidebarGroupBlock` (user-made project groups), `sidebar-layout.ts` (group and project order, kept in `usagii.sidebarLayout`), `sidebar-drag.ts` (pointer dragging of sessions, projects and groups; a session only moves between folders of its own project, never to another project), `sidebar-folders.ts` (folders inside a project, kept in `usagii.projectFolders`), the shared Delete session and Remove project confirm dialog, `SidebarEnvSwitcher`, `AddProjectPopover`.

### 10.2 Chat Inline Blocks (`features/chat/` & `InlineBlockHost`)

Rendered via `<InlineBlockHost id kind resourceUri payload registry={inlineBlockRegistry} />`:

| Block | File | Registry Kind | Purpose |
|---|---|---|---|
| `ReasoningPillBlock` | `features/chat/ChatInlineBlocks.tsx` | `reasoning-pill` | Compact collapsible reasoning summary card. |
| `ApprovalGateBlock` | `features/chat/ChatInlineBlocks.tsx` | `approval-gate` | Open requests whose tool card is off screen, docked on the composer (Reject / Allow in session / Allow once). |
| `InlineDiffBlock` | `features/chat/ChatInlineBlocks.tsx` | `inline-diff` | Compact file diff card embedded in timeline. |
| `GitGraphBlock` | `features/chat/ChatInlineBlocks.tsx` | `git-graph` *(untyped in union)* | Inline `CommitGraph` embedded in chat. |
| `SubagentCard` | `features/chat/blocks/SubagentCard.tsx` | `subagent-card` | Live subagent status card with `Now / Next` pill & side-chat launch. |
| `InlineQuestionCard` | `features/chat/blocks/InlineQuestionCard.tsx` | `inline_question` | Structured agent question prompt inside timeline. |
| `AutoVerifyReceiptBlock` | `features/chat/blocks/AutoVerifyReceipt.tsx` | `auto-verify-receipt` *(untyped in union)* | Result of the check command, as a tool card that opens in place. |
| `QueuedFollowUpStrip` | `features/composer/QueuedFollowUpStrip.tsx` | `<Composer queuedFollowUps>` | Follow-ups queued while a turn runs, in an inset list at the top of the composer box, above where you type, so it never stacks with the plan dock. Each can become a steer, go back to the composer or be deleted. |

### 10.3 GenUI / OpenUI Macro Library (`features/genui/openui-library.tsx`, `id: 'usagii-genui'`)

Rendered by `<GenUiBlock />` → `<OpenUiRenderer />` (`primitives/genui/openui-solid/`). **53 components are registered** (36 explicit entries including `MockHtmlView` plus 17 legacy `Mock*` entries in `LEGACY_MOCK_OPENUI_COMPONENTS`): the original 23, the live controls and read-outs in `openui-live-controls.tsx`, `Segmented`, `Calculator`, `BarChart`, `LineChart`, `MockHtmlView`, and `MockCanvas` with its 16 `Mock*` parts (`mock-primitives.tsx`). Live controls bind to a `$variable` and update as you edit. Every timeline widget also takes optional `accent`, `tone`, `variant` (`default\|subtle\|elevated\|outline`), `density`, `striped` and `bordered`, applied by `GenUiStyleScope` (`timeline-style.tsx`) to that widget only:

| Category | Registered Macros |
|---|---|
| **Layout (4)** | `Stack` (`direction`, `gap: sm\|md\|lg`), `Grid` (`columns: 1–3`, `gap`), `Card` (`title`, hairline `EmbeddedSection`), `Calculator` (live card whose children are limited to the 12 calculator components) |
| **Interactive Inputs (13)** | `Choice` (single/multi/card-grid + custom answer), `Form` (text/textarea/number/stepper/range/select/segmented/boolean/checkbox/date/color), `SecretInput` (ephemeral masked input, scrubbed on submit), `PagedPrompt` (multi-step wizard), `Slider` (reactive `$var`), `Toggle` (reactive `$var`), live `Checkbox`, `Input`, `TextArea`, `Stepper`, `DatePicker` (ISO date), `ColorPicker` (hex), and `Segmented` (options picker, no selection when the value matches none) |
| **Actions (1)** | `ActionButton` (`variant: primary\|secondary\|ghost`, runs `@Set`, `@Reset`, `@ToAssistant`, `@OpenUrl`) |
| **Data & Viz (9)** | `Table` (wraps `DataTable`, sortable + paginated), `Chart` (pure-SVG `bar\|line\|donut\|radar`; a radar fills its first series and marks its points, lists each axis as `88 vs 64` beside it, and takes `max` for the outer ring and `scaleLabel` for the footer, such as `0–100 score`), `BarChart` / `LineChart` (direct forms of `Chart`), `Diagram` (Pele SVG `flowchart\|sequence\|er`), `StatRow` (KPI strip + deltas), `MetricBars` (horizontal percentage bars), `KeyValueCard` (copyable KV list), `ArchitectureStack` (layered stack diagram) |
| **App mocks (17)** | `MockCanvas` (isolated app preview on the standard `EmbeddedSection` frame: title, Mock badge, one Desktop / Mobile toggle button driving `DeviceViewport`, and the usual Quote button; styled only by its own `mode`, `accent`, `canvas`, `surface`, `radius`, `font` and `density` through `--mock-*` variables, never the chat theme), with `MockScreen`, `MockNav`, `MockSidebar`, `MockSection`, `MockGrid`, `MockCard`, `MockTabs`, `MockStat`, `MockTable`, `MockList`, `MockBadge`, `MockForm`, `MockInput`, `MockSelect`, `MockToggle` and `MockButton`. Mock controls keep their own preview state and never send a message. |
| **Content & Status (8)** | `Tabs` (hairline-underlined markdown panels), `Steps` (numbered vertical timeline), `StatusCards` (card grid with bullets/links), `InfoCardGrid` (renders `GenUiInfoCardGrid`), `MediaCards` (`carousel\|stack\|grid`), `CodeSnippet` (filename, line numbers, highlights, copy), live read-outs `Badge` (text may be an expression over `$variables`) and `Progress` (0–100 with label) |

### 10.4 Other Domain Feature Blocks

- **Diff:** `features/diff/DiffHunkActions.tsx` (worktree review lives in `pages/GitWorkspace.tsx`)
- **Git changes toolbar:** two rows in `pages/GitWorkspace.tsx`. Top: branch switcher and sync menu (push, pull, fetch, stash), then a project switcher (only with several projects) and Commit. Second: the Unstaged / Staged switch with line totals, then icon-only view tools (stage or unstage all, Split view and Wrap lines toggles with `aria-pressed`, Refresh). Actions are `IconButton`s; a `PillButton` with a leading icon is used only where the words carry the meaning (Refresh on the stale-index warning, load-more rows). File status shows as a tinted `.ura-git-status-chip`.
- **Session Overview (`features/inspector`):** `InspectorContent`, `ProjectDetailsCard`, `ProjectTimeline` (git card: `CommitRow`s with coloured lanes, each opening History on that commit; the header's Git tree button picks Detailed, Compact or Hide, kept in `usagii.inspectorGitTree`), `SubagentsListCard`, `ProjectChangesAccordion` (all composed on `SectionCard`)
- **Terminal / Browser / Explorer:** `TerminalView`, `TerminalChrome`, `BrowserToolbar`, `BrowserTabStrip`, `BrowserOverflowMenu`, `FindBar`, `LoadingBar`, `DeviceEmulationBar`, `FileExplorerPane`, `ExplorerHeaderActions` (the Explorer drawer header's Collapse folders and Open in file manager buttons, beside its title; in `mode="sidebar"` the pane's search row holds only the search)
- **Other:** `UsageLimitRings`, `JitInstallCard`, `SubagentSideChatPane`, `SubagentInspectorCard`, `AnnotationChipPopover`, `MentionChipPopover`

---

## 11. Consistency & Drift Audit

These are the inconsistencies found across `packages/ui/src/` and `docs/`, and where each stands. Item 4 is the one still open.

| # | Severity | Issue | Exact Locations | Recommended Fix |
|---|---|---|---|---|
| **1** | ✅ Resolved | **One primitives layer** | The old `components/primitives/` folder is gone: its 15 real files now live in `primitives/` (`shared.tsx`, with its glyphs split into `shared-icons.tsx`; `controls/{Checkbox,Input,Select,Switch,Textarea,SegmentedControl,FloatingScrollbar}`; `split-pane/Splitter`; `tabs/Tabs`; `overlay/{Menu,Sheet}`; `display/List`; `virtual/VirtualList`), its `Badge`/`Button`/`Tooltip`/`index` re-export shims are removed, and what they exported now comes from the `primitives` barrel | Enforced by `packages/ui/test/primitives-single-layer.test.ts`, which fails if the folder comes back or anything imports from it. |
| **2** | ✅ Resolved | **One shared tone vocabulary** | `primitives/types.ts` defines `SemanticTone` (`neutral\|accent\|info\|success\|warning\|error\|elevated`) and `StatusTone` (all but `elevated`); `BadgeTone`, `ProgressBarTone`, `UsageMeterTone`, `ChoiceCardBadgeTone`, `InlineAlertTone`, `ToastTone` (+ `action`), `GenUiInfoCardTone`, `GenUiVisualTone` and `InlineBadgeTone` now narrow it | New tone unions narrow `SemanticTone` with `Extract<>` / `Exclude<>` instead of listing tones. |
| **3** | ✅ Resolved | **Overlapping overlay, drawer, tab & list primitives** | `Dialog` removed (only the kit used it; the kit's secret prompt now uses `ModalShell`); `Sheet` marked `@deprecated` (one use, the browser preview inspector); `FloatingScrollbar` kept as the thumb `SmartScrollArea` wraps (5 callers over existing scrollers); `Tabs` kept for GenUI content tabs; `Menu` stays the base under `GlassMenu`; `Tooltip` on `PopoverPortal` | Follow [Section 2](#2-use-this-not-that-canonical-decision-guide). Moving the preview inspector off `Sheet` is a visible change, so it waits for a mockup. |
| **4** | Low (open) | **Specialized badge CSS classes alongside canonical `<Badge />`** | Canonical `<Badge />` (`primitives/display/Badge.tsx`, 7 tones incl. `accent`, `xs\|sm`, borderless `subtle\|solid`, `pill\|square`); 9 specialized classes remain: `.ura-sa-badge`, `.ura-tool-icon-badge`, `.ura-git-menu-badge`, `.ura-media-badge`, `.ura-ctx-folder-badge`, `.ura-ctx-diff-hunk-badge`, `.ura-cmp-token-badge`, `.ura-checkpoint-badge`, `.ura-cg-badge` | Move them onto `<Badge />` after a kit mockup, since the swap changes how they look (AGENTS §6); `.ura-inline-badge` stays for markdown HTML output. |
| **5** | ✅ Resolved | **Consolidated concentric 4-step (+ pill) radius scale** (`row 8px`, `control 12px`, `floating 14px`, `panel 16px`, `pill 9999px`) | `tokens.css`, `index.css`, `theme-tokens.ts`, `cn.ts`, `scripts/check-ui-tokens.ts` | Enforced by `bun run check:ui-tokens` (zero role-based `.rounded-floating` overrides or `20px–24px` radii). |
| **6** | ✅ Resolved | **Undocumented primitives** | `FloatingScrollbar`, `Tabs`, `Menu`, `Sheet`, `List`, `VirtualList`, `shared.tsx` and `types.ts` now carry `@primitive` / `@invariants` / `@consumers` headers (the controls already did), and `docs/PRIMITIVES.md` lists them at their new paths | Keep a header on every new public primitive (AGENTS §5.2). |
| **7** | ✅ Resolved | **Barrel omissions forcing direct path imports** | `registries/index.ts` now exports `createTerminalProfileRegistry` (with `type TerminalProfileRegistry`; `SettingsGroup` remains in `settingsRegistry.ts`); `primitives/tabs/index.ts` exports `VerticalTabList` | Import them from the barrels. |
| **8** | ✅ Resolved | **Registry union drift** (runtime kinds relying on `(string & {})` escape hatch) | Each kind type is now its built-in list (`BUILT_IN_PANE_KINDS`, `BUILT_IN_BOTTOM_PANE_KINDS`, `BUILT_IN_DRAWER_IDS`, `BUILT_IN_MODAL_IDS`, `BUILT_IN_INLINE_BLOCK_KINDS`) plus `(string & {})` for plugins; the lists gained `git-graph`, `auto-verify-receipt`, `inline_shell_run`, the rail's `threads`, `explorer`, `git`, `automation` and the modals `confirm-rewind`, `github-attach`, `import-chats`, `profile-busy`, `engine-reconnecting` | Enforced by `packages/ui/test/registry-kind-drift.test.ts`, which fails when the shell or a block registers a kind its list leaves out. |
| **9** | ✅ Resolved | **Theme token reachability** | All 68 themeable colour tokens are in `COLOR_TOKEN_VARS`; `--ura-accent-blush` is pruned; `adjustForContrast` and `deriveAaSafetyColors` (`packages/shared/src/contrast.ts`) clamp the recolourable safety tokens to WCAG AA (4.5:1 text, 3:1 border and focus) | Fixed palettes stay out of themes on purpose: composer `--ura-cmp-*`, Catppuccin file icons `--ura-ctp-*`, effort fills, and terminal ANSI `--ura-term-*` (mapping VS Code `terminal.ansi*` would be a new feature). |
| **10** | ✅ Resolved | **Doc contradictions & stale metadata** | `docs/PRIMITIVES.md` documents `RangeSlider` and `36px` pane tabs and no longer quotes a bloom scale (the code's is `BLOOM_FROM_SCALE = 0.9`); `genui-component-redesign.md` says SolidJS `2.0`; about 450 mis-encoded characters in `docs/PRIMITIVES.md` (`â€”` for —, `â†’` for →) repaired | `docs/design/usagi-duo-palette.json` keeps its pre-`--ura-` names because it is the user-supplied colour reference, not a token file. |
| **11** | ✅ Resolved | **`@primitive` tag on feature modules** | 36 modules in `features/*`, `components/*` and `pages/*` now use `@feature` (inline chat blocks `GenUiBlock` and `JitInstallCard` use `@block`); `@primitive` stays on `primitives/`, `registries/` and `lib/` services | Enforced by `primitives-single-layer.test.ts`. |
