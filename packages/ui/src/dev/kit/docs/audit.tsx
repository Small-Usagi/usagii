import { DataTable } from '../../../primitives';
import { IconOpticalAudit } from '../IconOpticalAudit';
import type { ComponentDocEntry } from '../types';

export const auditDocs: readonly ComponentDocEntry[] = [
  {
    id: 'icon-optical-audit',
    name: 'Icon Optical Audit',
    section: 'audit',
    status: 'canonical',
    summary:
      'Visual calibration harness for Hugeicons 4-layer optical centering, 1x/3x crosshairs, damped stroke scaling, LTR/RTL mirroring, and button archetypes.',
    importStatement: "import { IconOpticalAudit } from '../dev/kit/IconOpticalAudit';",
    sourcePath: 'packages/ui/src/dev/kit/IconOpticalAudit.tsx',
    playground: () => <IconOpticalAudit />,
  },
  {
    id: 'use-this-not-that',
    name: 'Use This, Not That',
    section: 'audit',
    status: 'canonical',
    summary:
      'Canonical primitive selection rules to prevent overlapping patterns and legacy imports.',
    importStatement: '// See docs/COMPONENT_LIBRARY.md §2',
    sourcePath: 'docs/COMPONENT_LIBRARY.md',
    playground: () => (
      <DataTable
        columns={['Need', 'Use This (Canonical)', 'Avoid (Legacy / Wrong Layer)', 'Why']}
        rows={[
          [
            'Base controls import',
            'primitives barrel',
            'Deep path into one primitive file',
            'Single public layer',
          ],
          [
            'App modal',
            'ModalHost + ModalShell',
            'Raw <dialog> (old Dialog removed)',
            'WebView2 screencast coordination',
          ],
          [
            'Floating popover',
            'GlassPopover / PopoverPortal',
            'Tooltip helper / raw fixed div',
            'Origin bloom + WebView2 cutouts',
          ],
          [
            'Dropdown menu',
            'GlassMenu',
            'Raw primitives/overlay/Menu',
            'Unified glass surface & align',
          ],
          [
            'Side drawer / aside',
            'SecondaryDrawerHost / PaneAside',
            'Sheet (deprecated)',
            'Push-slide shell coordination',
          ],
          [
            'Workspace pane tabs',
            'PaneTabBar',
            'Tabs / custom tab strip',
            '36px scoops + registry + menu',
          ],
          [
            '2–5 mode toggle',
            'SegmentedControl',
            'Tabs / PillButton row',
            'Spring sliding indicator',
          ],
          [
            'Scrollable area',
            'SmartScrollArea / .smart-scroll',
            'Raw overflow-y-auto',
            'Auto-hiding 3px pill thumb (FloatingScrollbar over an existing scroller)',
          ],
          [
            'Destructive action',
            'HoldToConfirmButton / confirm-gate',
            'Instant destructive Button',
            'Prevents accidental data loss',
          ],
        ]}
      />
    ),
  },
  {
    id: 'typed-registries',
    name: 'Typed Registries (10)',
    section: 'audit',
    status: 'canonical',
    summary: 'All 10 UI registries decoupling generic primitive hosts from domain feature views.',
    importStatement:
      "import { rightPaneRegistry, bottomPaneRegistry, inlineBlockRegistry } from '../registries';",
    sourcePath: 'packages/ui/src/registries/index.ts',
    playground: () => (
      <DataTable
        sortable
        columns={['Registry', 'In Barrel?', 'Registered Kinds / Notes']}
        rows={[
          [
            'rightPaneRegistry',
            ':badge[Yes|success]',
            'chat, browser, preview, terminal, side-chat, subagent-chat, file-explorer, context-inspector, compaction-summary, git, git-history, new-tab, verify-output, code-mode',
          ],
          ['bottomPaneRegistry', ':badge[Yes|success]', 'terminal, verify-output, code-mode'],
          [
            'inlineBlockRegistry',
            ':badge[Yes|success]',
            'reasoning-pill, subagent-card, inline-diff, git-graph, inline_question, approval-gate, auto-verify-receipt, ephemeral-secret, jit-tool-install, jit_install, mcp-ui, genui-block, inline_script_run, inline_shell_run',
          ],
          [
            'drawerRegistry',
            ':badge[Yes|success]',
            'threads, explorer, automation on the rail; archive and git registered with hideFromRail; agents, workflows, checklist, usage, skills reserved',
          ],
          [
            'modalRegistry',
            ':badge[Yes|success]',
            'command-palette, settings-hub, confirm-gate, confirm-rewind, github-attach, import-chats, profile-busy, engine-reconnecting; custom-provider-wizard, onboarding reserved',
          ],
          [
            'settingsRegistry',
            ':badge[Yes|success]',
            'Settings sections + search (SettingsGroup exported)',
          ],
          ['slashCommandRegistry', ':badge[Yes|success]', 'Composer slash commands & groups'],
          [
            'mentionProviderRegistry',
            ':badge[Yes|success]',
            '@file, @symbol, @diff, @terminal, @errors',
          ],
          ['usageMeterRegistry', ':badge[Yes|success]', 'Provider quota & credit meter feeds'],
          [
            'terminalProfileRegistry',
            ':badge[Yes|success]',
            'Terminal profiles (createTerminalProfileRegistry exported)',
          ],
        ]}
      />
    ),
  },
  {
    id: 'drift-audit',
    name: 'Drift Audit (11 Findings)',
    section: 'audit',
    status: 'drift',
    summary:
      'Where each inconsistency found across packages/ui/src/ and docs/ stands. One is still open: specialized badge classes.',
    importStatement: '// See docs/COMPONENT_LIBRARY.md §11',
    sourcePath: 'docs/COMPONENT_LIBRARY.md',
    driftNote:
      'Drift #4 is still open: 9 specialized badge classes (.ura-sa-badge, .ura-git-menu-badge, .ura-checkpoint-badge and others) sit beside <Badge />. Moving them onto Badge changes how they look, so it waits for a mockup.',
    playground: () => (
      <DataTable
        sortable
        columns={['#', 'Status', 'Inconsistency', 'Where it stands']}
        rows={[
          [
            '1',
            ':badge[Resolved|success]',
            'Two parallel primitive layers (primitives/ and components/primitives/)',
            'One layer: the 15 legacy files moved into primitives/, shims removed; a test keeps it that way',
          ],
          [
            '2',
            ':badge[Resolved|success]',
            '5 incompatible tone unions across primitives',
            'Shared SemanticTone / StatusTone in primitives/types.ts; every tone union narrows it',
          ],
          [
            '3',
            ':badge[Resolved|success]',
            'Overlapping Dialog/ModalShell, Sheet/SecondaryDrawer, FloatingScrollbar/SmartScrollArea',
            "Dialog removed; Sheet deprecated (1 use); FloatingScrollbar kept as SmartScrollArea's thumb",
          ],
          [
            '4',
            ':badge[Open|warning]',
            'Specialized badge CSS classes beside <Badge />',
            'Waits for a mockup, since moving them onto Badge changes how they look',
          ],
          [
            '5',
            ':badge[Resolved|success]',
            'Concentric 4-step (+ pill) radius scale (row 8px, control 12px, floating 14px, panel 16px, pill 9999px)',
            'Consolidated in tokens.css/index.css and enforced by check:ui-tokens',
          ],
          [
            '6',
            ':badge[Resolved|success]',
            'Primitives without @primitive TSDoc or a PRIMITIVES.md entry',
            'Headers added to FloatingScrollbar, Tabs, Menu, Sheet, List, VirtualList, shared and types',
          ],
          [
            '7',
            ':badge[Resolved|success]',
            'Barrel omissions: terminalProfileRegistry, SettingsGroup',
            'Both exported from registries/index.ts',
          ],
          [
            '8',
            ':badge[Resolved|success]',
            'Registry kind lists missing 11 registered kinds',
            'BUILT_IN_* kind lists; a test fails when a registered kind is missing',
          ],
          [
            '9',
            ':badge[Resolved|success]',
            'All 68 active color tokens registered in COLOR_TOKEN_VARS; --ura-accent-blush pruned; safety tokens WCAG-AA clamped',
            'Recolourable via VS Code / GitHub themes; fixed palettes (terminal ANSI, file icons) stay out on purpose',
          ],
          [
            '10',
            ':badge[Resolved|success]',
            'Doc contradictions and mis-encoded characters in PRIMITIVES.md',
            'Docs match the code; about 450 broken characters repaired',
          ],
          [
            '11',
            ':badge[Resolved|success]',
            '@primitive TSDoc tag misused on feature modules',
            '36 modules use @feature or @block; a test keeps @primitive to primitives, registries and lib',
          ],
        ]}
      />
    ),
  },
];
