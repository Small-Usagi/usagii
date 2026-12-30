import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import {
  Button,
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ErrorBoundaryCard,
  GlassMenu,
  GlassPopover,
  InlineAlert,
  ModalShell,
  SegmentedControl,
  Tooltip,
  toast,
} from '../../../primitives';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Clock,
  Folder,
  Paperclip,
  Pencil,
  Pin,
  Trash2,
} from '../../../primitives/icon';
import { POPOVER_ITEM_BASE_CLASS } from '../../../primitives/shared';
import {
  CornersCompare,
  type CornersMode,
  CornersToggle,
  StaticFloatingSurface,
} from '../concentric';
import type { ComponentDocEntry } from '../types';

function ContextMenuDemo(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [pinned, setPinned] = createSignal(false);
  let anchor: HTMLDivElement | undefined;
  const pick = (what: string) => () => {
    setOpen(false);
    toast.info(what);
  };
  const icon = (Glyph: typeof Pin): JSX.Element => (
    <Glyph class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: right-click is a pointer shortcut to the button beside it, which keyboard users reach directly
    <div
      ref={anchor}
      onContextMenu={(ev) => {
        ev.preventDefault();
        setOpen(true);
      }}
      class="flex flex-col items-start gap-2"
    >
      <Button variant="secondary" size="sm" onClick={() => setOpen((prev) => !prev)}>
        Open the menu
      </Button>
      <span class="text-caption text-fg-muted">Right-clicking here opens it too.</span>
      <ContextMenu
        open={open()}
        onClose={() => setOpen(false)}
        ariaLabel="Session actions"
        align="start"
        anchorEl={() => anchor}
      >
        <ContextMenuItem icon={icon(Paperclip)} onSelect={pick('Attached as context')}>
          Attach session as context
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          icon={icon(Pin)}
          onSelect={() => {
            setPinned((prev) => !prev);
            setOpen(false);
          }}
        >
          {pinned() ? 'Unpin' : 'Pin'}
        </ContextMenuItem>
        <ContextMenuItem icon={icon(Pencil)} onSelect={pick('Rename')}>
          Rename session
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuSub menuOpen={open()} label="Move to" icon={icon(Folder)}>
          <ContextMenuItem icon={icon(Folder)} onSelect={pick('Moved to usagii')}>
            usagii
          </ContextMenuItem>
          <ContextMenuItem icon={icon(Folder)} onSelect={pick('Moved to website')}>
            website
          </ContextMenuItem>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem icon={icon(Archive)} onSelect={pick('Archived')}>
          Archive session
        </ContextMenuItem>
        <ContextMenuItem danger icon={icon(Trash2)} onSelect={pick('Deleted')}>
          Delete session
        </ContextMenuItem>
      </ContextMenu>
    </div>
  );
}

type DemoSort = 'newest' | 'az' | 'za';

function ContextMenuChoicesDemo(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [sort, setSort] = createSignal<DemoSort>('newest');
  const [pinned, setPinned] = createSignal(true);
  let anchor: HTMLButtonElement | undefined;
  const icon = (Glyph: typeof Pin): JSX.Element => (
    <Glyph class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
  );
  return (
    <div class="flex flex-col items-start gap-2">
      <Button
        ref={(el) => {
          anchor = el;
        }}
        variant="secondary"
        size="sm"
        ariaHasPopup="menu"
        ariaExpanded={open()}
        onClick={() => setOpen((prev) => !prev)}
      >
        Sort and filter
      </Button>
      <ContextMenu
        open={open()}
        onClose={() => setOpen(false)}
        ariaLabel="Session filter"
        align="start"
        anchorEl={() => anchor}
      >
        <ContextMenuGroup heading="Sort by">
          <ContextMenuItem
            checked={sort() === 'newest'}
            icon={icon(Clock)}
            onSelect={() => setSort('newest')}
          >
            Newest
          </ContextMenuItem>
          <ContextMenuItem
            checked={sort() === 'az'}
            icon={icon(ArrowDown)}
            hint="A-Z"
            onSelect={() => setSort('az')}
          >
            Ascending
          </ContextMenuItem>
          <ContextMenuItem
            checked={sort() === 'za'}
            icon={icon(ArrowUp)}
            hint="Z-A"
            onSelect={() => setSort('za')}
          >
            Descending
          </ContextMenuItem>
        </ContextMenuGroup>
        <ContextMenuSeparator />
        <ContextMenuItem
          kind="checkbox"
          checked={pinned()}
          icon={icon(Pin)}
          onSelect={() => setPinned((prev) => !prev)}
        >
          Pinned
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          icon={icon(Folder)}
          description="Pick an existing folder on disk"
          onSelect={() => {
            setOpen(false);
            toast.info('Import from local folder');
          }}
        >
          Import from local folder
        </ContextMenuItem>
      </ContextMenu>
    </div>
  );
}

export const overlayDocs: readonly ComponentDocEntry[] = [
  {
    id: 'glass-popover',
    name: 'GlassPopover',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Frosted 14px glass popover (blur 24px) with origin bloom (0.78 → 1) and WebView2 SetWindowRgn cutout registration.',
    guidelines: {
      doUse: [
        'Use it for small panels with inputs or pickers that open from a control.',
        'Anchor it to the control that opens it.',
        'Use padding="compact" for small hover cards, such as the Inspector step and commit popovers.',
      ],
      avoid: [
        'Using it for action lists; use GlassMenu or ContextMenu.',
        'Large forms; use a modal.',
      ],
    },
    importStatement: "import { GlassPopover } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/GlassPopover.tsx',
    props: [
      { name: 'open', type: 'boolean', description: 'Controlled visibility.' },
      {
        name: 'anchorEl',
        type: '() => HTMLElement | undefined',
        description: 'Trigger element accessor.',
      },
      {
        name: 'placement',
        type: '"down" | "up" | "left" | "right"',
        defaultValue: '"down"',
        description: 'Popover side.',
      },
      {
        name: 'padding',
        type: '"default" | "compact"',
        defaultValue: '"default"',
        description: 'Content inset: 12px/14px by default, 6px/8px for compact hover cards.',
      },
      {
        name: 'align',
        type: '"start" | "end"',
        defaultValue: '"start"',
        description: 'Cross-axis alignment.',
      },
      {
        name: 'originBloom',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Enables 385ms/225ms scale(0.78) bloom.',
      },
      {
        name: 'corners',
        type: '"token" | "concentric"',
        defaultValue: '"token"',
        description:
          'Row corners: the fixed 8px row token, or parallel to the surface corner (outer - inset - border, 14 - 6 - 1 = 7px).',
      },
    ],
    playground: () => {
      const [open, setOpen] = createSignal(false);
      const [menuOpen, setMenuOpen] = createSignal(false);
      const [corners, setCorners] = createSignal<CornersMode>('token');
      const [anchor, setAnchor] = createSignal<HTMLElement | null>(null);
      const [menuAnchor, setMenuAnchor] = createSignal<HTMLElement | null>(null);
      return (
        <div class="flex flex-col gap-4">
          <CornersToggle value={corners()} onChange={setCorners} />
          <div class="flex flex-wrap items-center gap-2">
            <Button
              ref={(el) => setAnchor(el)}
              variant="secondary"
              ariaHasPopup="dialog"
              ariaExpanded={open()}
              onClick={() => setOpen((v) => !v)}
            >
              Toggle GlassPopover
            </Button>
            <Button
              ref={(el) => setMenuAnchor(el)}
              variant="secondary"
              ariaHasPopup="menu"
              ariaExpanded={menuOpen()}
              onClick={() => setMenuOpen((v) => !v)}
            >
              Toggle menu popover
            </Button>
          </div>
          <GlassPopover
            open={open()}
            anchorEl={() => anchor() ?? undefined}
            placement="down"
            align="start"
            originBloom
            shadow
            corners={corners()}
            onClose={() => setOpen(false)}
            class="p-3 flex flex-col gap-2"
          >
            <span class="text-caption font-label text-fg-primary">Origin-Blooming Popover</span>
            <span class="text-caption text-fg-muted">
              Registers WebView2 cutouts automatically so native browser views never clip over it.
            </span>
            <Button size="sm" variant="primary" onClick={() => setOpen(false)}>
              Close
            </Button>
          </GlassPopover>
          <GlassPopover
            open={menuOpen()}
            role="menu"
            ariaLabel="Pane actions"
            anchorEl={() => menuAnchor() ?? undefined}
            placement="down"
            align="start"
            corners={corners()}
            onClose={() => setMenuOpen(false)}
          >
            <For each={['Split right', 'Copy path', 'Close pane']}>
              {(label) => (
                <button
                  type="button"
                  role="menuitem"
                  class={cn(
                    POPOVER_ITEM_BASE_CLASS,
                    'bg-transparent text-fg-primary hover:bg-element-fill-hover',
                  )}
                  onClick={() => setMenuOpen(false)}
                >
                  {label}
                </button>
              )}
            </For>
          </GlassPopover>
        </div>
      );
    },
    examples: [
      {
        title: 'Corners: token and concentric side by side',
        description:
          'The same menu surface in both modes. Only surfaces with rows change; a dialog popover with free content looks the same in both.',
        render: () => (
          <CornersCompare
            probe='[role="menuitem"]'
            render={(mode) => (
              <StaticFloatingSurface
                role="menu"
                corners={mode}
                rows={['Split right', 'Copy path', 'Close pane']}
              />
            )}
          />
        ),
      },
    ],
  },
  {
    id: 'context-menu',
    name: 'ContextMenu',
    section: 'overlays',
    status: 'canonical',
    summary:
      "A menu of actions on one thing, such as a session, a project or a group, opened from a ••• button or a right-click. It is tighter than a popover: the model picker's 3px inset, 1px between rows, rows with corners that follow the menu's own, and a little more width so labels stay on one line. ContextMenuSub opens a nested menu beside its row on hover, click or the right arrow key. ContextMenuGroup puts rows under a small heading, such as Sort by. Rows can be radio choices, on/off checkboxes, carry a second line or a small hint like A-Z. The sidebar's session, project, group, Session settings, new project and environment menus all use it. Popovers that hold forms stay GlassPopovers.",
    importStatement:
      "import { ContextMenu, ContextMenuGroup, ContextMenuItem, ContextMenuSeparator, ContextMenuSub } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/ContextMenu.tsx',
    props: [
      { name: 'open', type: 'boolean', description: 'Whether the menu shows.' },
      {
        name: 'onClose',
        type: '() => void',
        description: 'Escape, or a click outside the menu and its anchor.',
      },
      { name: 'ariaLabel', type: 'string', description: 'What the menu acts on.' },
      {
        name: 'anchorEl',
        type: '() => HTMLElement | undefined',
        description: 'The ••• button or row the menu opens from.',
      },
      {
        name: 'placement / align',
        type: "'down' | 'up' | 'left' | 'right' / 'start' | 'end'",
        defaultValue: "'down' / 'end'",
        description: 'Where it opens next to the anchor.',
      },
      {
        name: 'ContextMenuItem',
        type: '{ icon?, onSelect, danger?, disabled?, checked?, kind?, description?, hint?, children }',
        description:
          'One row. danger makes it red, for actions that remove something; checked makes it a radio row with a check (kind="checkbox" for an on/off row); description adds a quieter second line; hint shows a small note such as A-Z at the right.',
      },
      {
        name: 'ContextMenuGroup / ContextMenuSwatches',
        type: '{ heading, children } / { heading, options, value, onSelect }',
        description: 'Rows, or one line of round color choices, under a small heading.',
      },
      {
        name: 'ContextMenuSub',
        type: '{ menuOpen, label, icon?, children }',
        description: 'A row that opens a nested menu beside it; it closes with the outer menu.',
      },
    ],
    guidelines: {
      doUse: [
        'Use it for ••• menus and right-click menus on a row.',
        'Put the action that removes something last, with danger, after a separator.',
      ],
      avoid: ['Do not put inputs, toggles or pickers in it: use a GlassPopover for those.'],
    },
    playground: () => <ContextMenuDemo />,
    examples: [
      {
        title: 'Heading, choices, an on/off row and a second line',
        render: () => <ContextMenuChoicesDemo />,
      },
    ],
    keywords: ['context menu', 'right-click', 'menu', 'actions', 'submenu', 'more'],
  },
  {
    id: 'glass-menu',
    name: 'GlassMenu',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Canonical dropdown action menu wrapping the base Menu primitive with frosted glass styling and danger rows.',
    guidelines: {
      doUse: [
        'Use it for dropdowns of actions opened from a button.',
        'Put destructive actions last, in the danger style.',
      ],
      avoid: [
        'Inputs or toggles inside the menu; use GlassPopover.',
        'Right-click menus on rows; use ContextMenu.',
      ],
    },
    importStatement: "import { GlassMenu } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/GlassMenu.tsx',
    props: [
      { name: 'label', type: 'string', description: 'Trigger label.' },
      {
        name: 'items',
        type: 'readonly GlassMenuItem[]',
        description: '{ id, label, shortcut?, danger?, disabled?, onSelect? }.',
      },
      {
        name: 'align',
        type: '"start" | "end"',
        defaultValue: '"start"',
        description: 'Menu horizontal alignment.',
      },
      {
        name: 'corners',
        type: '"token" | "concentric"',
        defaultValue: '"token"',
        description:
          'Row corners: the fixed 8px row token, or parallel to the surface corner (outer - inset - border, 14 - 6 - 1 = 7px).',
      },
    ],
    playground: () => {
      const [corners, setCorners] = createSignal<CornersMode>('token');
      return (
        <div class="flex flex-col gap-4">
          <CornersToggle value={corners()} onChange={setCorners} />
          <GlassMenu
            label="Pane Actions"
            align="start"
            corners={corners()}
            items={[
              {
                id: 'split',
                label: 'Split Right',
                shortcut: 'Ctrl+\\',
                onSelect: () => toast.info('Split Right'),
              },
              { id: 'copy', label: 'Copy Path', onSelect: () => toast.success('Copied path') },
              {
                id: 'close',
                label: 'Close Pane',
                danger: true,
                onSelect: () => toast.warning('Closed pane'),
              },
            ]}
          />
        </div>
      );
    },
    examples: [
      {
        title: 'Corners: token and concentric side by side',
        render: () => (
          <CornersCompare
            probe='[role="menuitem"]'
            render={(mode) => (
              <StaticFloatingSurface
                role="menu"
                corners={mode}
                rows={['Split Right', 'Copy Path', 'Close Pane']}
              />
            )}
          />
        ),
      },
    ],
  },
  {
    id: 'modal-shell',
    name: 'ModalShell',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Canonical modal frame hosted by ModalHost, which automatically parks native WebView2 panes under the backdrop.',
    importStatement: "import { ModalShell } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/modal/ModalShell.tsx',
    props: [
      { name: 'open', type: 'boolean', description: 'Controls modal visibility.' },
      { name: 'title', type: 'string', description: 'Dialog heading.' },
      {
        name: 'size',
        type: '"sm" | "md" | "lg" | "xl" | "palette"',
        defaultValue: '"md"',
        description: 'Frame width preset.',
      },
      {
        name: 'layout',
        type: '"default" | "split"',
        defaultValue: '"default"',
        description: 'Split layout for Settings Hub.',
      },
    ],
    guidelines: {
      doUse: [
        'Register modals in modalRegistry and open via ModalHost so WebView2 coordination runs automatically.',
      ],
      avoid: ['Do not use the deprecated Sheet; use PaneAside or SecondaryDrawerHost.'],
    },
    playground: () => {
      const [open, setOpen] = createSignal(false);
      return (
        <div>
          <Button variant="primary" onClick={() => setOpen(true)}>
            Open ModalShell
          </Button>
          <Show when={open()}>
            <ModalShell
              open={open()}
              title="Canonical ModalShell"
              description="Mounted through ModalHost in production so native WebView2 panes never clip above modals."
              size="sm"
              onClose={() => setOpen(false)}
              footer={
                <div class="flex items-center justify-end gap-2">
                  <Button variant="ghost" onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button variant="primary" onClick={() => setOpen(false)}>
                    Confirm
                  </Button>
                </div>
              }
            >
              <p class="m-0 text-body text-fg-secondary">Press Escape or click Confirm to close.</p>
            </ModalShell>
          </Show>
        </div>
      );
    },
  },
  {
    id: 'glass-toast',
    name: 'GlassToastHost',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Frosted notification stack at the bottom right, up to three at once, from toast.info / success / warning / error. Each toast has a tone icon, its message (up to three lines), an optional action, and a close button ringed by a countdown that pauses while you point at or focus the toast.',
    guidelines: {
      doUse: [
        'Use toasts for short news that needs no action, such as Saved or a failure to retry.',
        'Pick the tone that matches what happened.',
        'Keep the message short; it wraps to three lines at most.',
      ],
      avoid: [
        'Toasts for questions or decisions; use an InlineAlert or modal.',
        'Several toasts for the same event.',
      ],
    },
    importStatement: "import { GlassToastHost, toast } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/GlassToastHost.tsx',
    props: [
      {
        name: 'toast.info / success / warning / error',
        type: '(message: string) => number',
        description: 'Spawns a frosted toast notification.',
      },
      {
        name: 'toast.dismiss',
        type: '(id: number) => void',
        description: 'Programmatically dismisses a toast.',
      },
    ],
    playground: () => (
      <div class="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => toast.info('Info toast from GlassToastHost')}>
          Info
        </Button>
        <Button size="sm" onClick={() => toast.success('Saved configuration')}>
          Success
        </Button>
        <Button size="sm" onClick={() => toast.warning('Quota below 20%')}>
          Warning
        </Button>
        <Button
          size="sm"
          variant="destructive"
          onClick={() => toast.error('Sidecar exited (code 1)')}
        >
          Error
        </Button>
        <Button
          size="sm"
          onClick={() =>
            toast.info('Moved 3 files to the trash', 'Undo', () => toast.success('Restored'))
          }
        >
          With an action
        </Button>
      </div>
    ),
  },
  {
    id: 'tooltip',
    name: 'Tooltip',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Portaled 8px frosted hover/focus tooltip with snappy-spring origin bloom, viewport-clamped 280px max-width wrapping, and aria-describedby linkage.',
    guidelines: {
      doUse: [
        'Use tooltips for extra detail on hover or focus, such as an exact count or a full path.',
        'Give icon-only buttons a tooltip with their name.',
      ],
      avoid: [
        'Putting information people need only in a tooltip.',
        'Interactive content inside a tooltip; use GlassPopover.',
      ],
    },
    importStatement: "import { Tooltip } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/overlay/Tooltip.tsx',
    props: [
      {
        name: 'content',
        type: 'JSX.Element',
        description:
          'Tooltip content rendered inside the 8px rounded-row surface (auto-wraps; never overflows).',
      },
      {
        name: 'placement',
        type: '"up" | "down" | "left"',
        defaultValue: '"up"',
        description: 'Preferred side relative to trigger; auto-flips to avoid viewport clipping.',
      },
      {
        name: 'align',
        type: '"start" | "center" | "end"',
        defaultValue: '"center"',
        description: 'Cross-axis alignment relative to the trigger.',
      },
      {
        name: 'maxWidth',
        type: 'number',
        defaultValue: '280',
        description: 'Max width in pixels before wrapping (also clamped to viewport width).',
      },
      {
        name: 'open / defaultOpen',
        type: 'boolean',
        defaultValue: 'false',
        description: 'Controlled or initial open state.',
      },
      {
        name: 'children',
        type: '(triggerProps: TooltipTriggerProps) => JSX.Element',
        description: 'Render prop spreading aria-describedby & hover/focus handlers.',
      },
    ],
    playground: () => {
      const [placement, setPlacement] = createSignal<'up' | 'down' | 'left'>('up');
      const [align, setAlign] = createSignal<'start' | 'center' | 'end'>('center');
      return (
        <div class="flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-center gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas p-6">
            <Tooltip content="Frosted 8px tooltip" placement={placement()} align={align()}>
              {(triggerProps) => (
                <Button {...triggerProps} size="sm" variant="secondary">
                  Short tooltip
                </Button>
              )}
            </Tooltip>
            <Tooltip
              placement={placement()}
              align={align()}
              content="Long tooltip copy wraps cleanly inside the 280px max-width without overflowing, even with unbroken strings like https://github.com/vCel/usagii/packages/ui/src/primitives/overlay/Tooltip.tsx"
            >
              {(triggerProps) => (
                <Button {...triggerProps} size="sm" variant="secondary">
                  Long &amp; unbroken URL
                </Button>
              )}
            </Tooltip>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <SegmentedControl
              ariaLabel="Tooltip placement"
              compact
              value={placement()}
              onChange={setPlacement}
              options={[
                { value: 'up', label: 'up' },
                { value: 'down', label: 'down' },
                { value: 'left', label: 'left' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Tooltip align"
              compact
              value={align()}
              onChange={setAlign}
              options={[
                { value: 'start', label: 'start' },
                { value: 'center', label: 'center' },
                { value: 'end', label: 'end' },
              ]}
            />
          </div>
        </div>
      );
    },
  },
  {
    id: 'inline-alert',
    name: 'InlineAlert',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Borderless WCAG-AA tonal safety alert banner (boxed & docked) with tone-matched trailing action button slot.',
    guidelines: {
      doUse: [
        'Use it for a warning or error tied to the content around it, with one action when there is a fix.',
        'Dock it above the composer or form it belongs to.',
      ],
      avoid: [
        'Using it for short news that needs no action; use a toast.',
        'Nesting it inside an input.',
      ],
    },
    importStatement: "import { InlineAlert } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/InlineAlert.tsx',
    props: [
      {
        name: 'tone',
        type: '"error" | "warning"',
        defaultValue: '"error"',
        description: 'WCAG-AA safety palette.',
      },
      {
        name: 'variant',
        type: '"boxed" | "docked"',
        defaultValue: '"boxed"',
        description: 'Borderless tonal card vs docked strip attached above a surface.',
      },
      { name: 'message', type: 'JSX.Element | string', description: 'Alert message.' },
      {
        name: 'action',
        type: 'JSX.Element',
        description: 'Optional trailing action button (auto-tinted to match alert tone).',
      },
      {
        name: 'id / class',
        type: 'string',
        description: 'Optional DOM id and extra layout classes.',
      },
    ],
    playground: () => {
      const [tone, setTone] = createSignal<'error' | 'warning'>('error');
      const [variant, setVariant] = createSignal<'boxed' | 'docked'>('boxed');
      return (
        <div class="flex flex-col gap-3">
          <InlineAlert
            tone={tone()}
            variant={variant()}
            message={
              tone() === 'error' ? 'Engine sidecar exited with code 1.' : 'Weekly quota below 20%.'
            }
            action={
              <Button size="xs" variant="ghost" onClick={() => toast.info('Retry clicked')}>
                Retry
              </Button>
            }
          />
          <div class="flex flex-wrap gap-2">
            <SegmentedControl
              ariaLabel="Alert tone"
              compact
              value={tone()}
              onChange={setTone}
              options={[
                { value: 'error', label: 'error' },
                { value: 'warning', label: 'warning' },
              ]}
            />
            <SegmentedControl
              ariaLabel="Alert variant"
              compact
              value={variant()}
              onChange={setVariant}
              options={[
                { value: 'boxed', label: 'boxed' },
                { value: 'docked', label: 'docked' },
              ]}
            />
          </div>
        </div>
      );
    },
  },
  {
    id: 'error-boundary-card',
    name: 'ErrorBoundaryCard',
    section: 'overlays',
    status: 'canonical',
    summary:
      'Solid 2.0 <Errored> fallback card isolating pane/plugin render crashes with a destructive Retry action.',
    guidelines: {
      doUse: [
        'Wrap each pane and plugin so a crash stays contained.',
        'Offer Retry so people can recover without reloading.',
      ],
      avoid: [
        'Showing stack traces to people.',
        'Using it for expected errors; handle those with InlineAlert.',
      ],
    },
    importStatement: "import { ErrorBoundaryCard } from '../primitives';",
    sourcePath: 'packages/ui/src/primitives/controls/ErrorBoundaryCard.tsx',
    props: [
      { name: 'name', type: 'string', description: 'What failed; becomes the localized title.' },
      { name: 'title', type: 'string', description: 'Replaces the title made from `name`.' },
      { name: 'layout', type: "'card' | 'surface'", description: 'Boxed, or centred in its host.' },
      {
        name: 'retryLabel',
        type: 'string',
        defaultValue: '"Try again"',
        description: 'Label for the recovery PillButton.',
      },
      {
        name: 'onReset',
        type: '() => void',
        description: 'Called before resetting the Solid <Errored> boundary.',
      },
      { name: 'children', type: 'JSX.Element', description: 'Guarded subtree.' },
    ],
    playground: () => {
      const [crashed, setCrashed] = createSignal(true);
      // Throws as it renders. Mounted from reactive JSX below, so every Trigger crash mounts it again.
      const Crash = (): JSX.Element => {
        throw new Error('TypeError: Cannot read properties of undefined (reading "paneId")');
      };
      const Recovered = () => (
        <div class="flex items-center justify-between gap-3 rounded-control border border-solid border-border-subtle bg-bg-canvas px-4 py-3">
          <span class="text-caption text-fg-secondary">
            Surface recovered cleanly inside ErrorBoundaryCard.
          </span>
          <Button size="xs" variant="destructive" onClick={() => setCrashed(true)}>
            Trigger crash
          </Button>
        </div>
      );
      return (
        <ErrorBoundaryCard
          name="Sample surface"
          layout="surface"
          retryLabel="Retry surface"
          onReset={() => {
            setCrashed(false);
            toast.success('Reset error boundary');
          }}
        >
          <Show when={crashed()} fallback={<Recovered />}>
            <Crash />
          </Show>
        </ErrorBoundaryCard>
      );
    },
  },
];
