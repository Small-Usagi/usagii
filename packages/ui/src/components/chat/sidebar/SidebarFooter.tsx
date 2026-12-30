import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { ChromeIconButton } from '../../../primitives/controls/ChromeIconButton';
import { AiChat, Archive, ComputerTerminal, Laptop, UnfoldMore } from '../../../primitives/icon';
import { canAnimate, motionAnimate } from '../../../primitives/motion';
import { ContextMenu, ContextMenuItem } from '../../../primitives/overlay';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ProjectMark } from '../ProjectMark';

export interface SidebarFooterProps {
  readonly envKind: 'local' | 'wsl';
  readonly onToggleEnv: () => void;
  /** Shows the archive button, which opens the archived sessions pane (or goes back from it). */
  readonly onToggleArchive?: () => void;
  /** True while the archived sessions pane is the one showing. */
  readonly archiveOpen?: boolean;
  /**
   * In segmented display mode, the project picker at the row's left: which project's sessions the
   * pane shows. An option with an empty id is the Workspace (sessions in no project).
   */
  readonly segment?: SidebarSegmentPicker;
}

export interface SidebarSegmentPicker {
  readonly value: string;
  /** `root` is the project's folder, for its own icon and color. */
  readonly options: readonly {
    readonly id: string;
    readonly label: string;
    readonly root?: string;
  }[];
  readonly onChange: (id: string) => void;
}

const segmentIcon = (
  option: { readonly id: string; readonly root?: string } | undefined,
): JSX.Element =>
  !option?.id ? (
    <AiChat class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
  ) : (
    <ProjectMark root={option.root} class="w-4 h-4" />
  );

const envIcon = (kind: 'local' | 'wsl'): JSX.Element =>
  kind === 'wsl' ? (
    <ComputerTerminal
      class="stroke-icon w-4 h-4 shrink-0"
      opticalWeight="area"
      aria-hidden="true"
    />
  ) : (
    <Laptop class="stroke-icon w-4 h-4 shrink-0" opticalWeight="area" aria-hidden="true" />
  );

/**
 * The sessions pane's bottom row: in segmented display mode a project picker at the left, then an
 * archive button that opens the archived sessions pane, and an
 * environment button whose icon shows where sessions run (a laptop for Local, a terminal screen for
 * WSL) and which opens a context menu to switch between them.
 */
export function SidebarFooter(props: SidebarFooterProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [envMenuOpen, setEnvMenuOpen] = createSignal(false);
  const [segmentMenuOpen, setSegmentMenuOpen] = createSignal(false);
  let segmentAnchorEl: HTMLButtonElement | undefined;
  const segmentLabel = (): string =>
    props.segment?.options.find((option) => option.id === props.segment?.value)?.label ?? '';
  let segmentLabelEl: HTMLSpanElement | undefined;
  // The picker slides in from the left when segmented mode turns on, and its label fades across
  // when the shown project changes.
  const slideIn = (el: HTMLElement): void => {
    queueMicrotask(() => {
      if (!canAnimate(el)) return;
      void motionAnimate(
        el,
        { opacity: [0, 1], transform: ['translate3d(-8px, 0, 0)', 'translate3d(0, 0, 0)'] },
        { spring: 'soft' },
      );
    });
  };
  createEffect(
    () => props.segment?.value,
    (value, previous) => {
      const el = segmentLabelEl;
      if (previous === undefined || value === undefined || value === previous) return;
      if (!el || !canAnimate(el)) return;
      void motionAnimate(
        el,
        { opacity: [0, 1], transform: ['translate3d(0, 3px, 0)', 'translate3d(0, 0, 0)'] },
        { spring: 'soft' },
      );
    },
  );
  let envAnchorEl: HTMLButtonElement | undefined;
  const envName = (kind: 'local' | 'wsl'): string =>
    kind === 'wsl' ? t('shell.env.wsl') : t('shell.env.local');

  return (
    <div class="ura-sidebar-footer shrink-0">
      <Show when={props.segment}>
        {(segment) => (
          <>
            <button
              ref={(el) => {
                segmentAnchorEl = el;
                slideIn(el);
              }}
              type="button"
              class="ura-sidebar-segment-select"
              aria-label={t('chat.threads.segmentPicker', { project: segmentLabel() })}
              aria-haspopup="menu"
              aria-expanded={segmentMenuOpen() ? 'true' : 'false'}
              onClick={() => setSegmentMenuOpen((prev) => !prev)}
            >
              {segmentIcon(segment().options.find((option) => option.id === segment().value))}
              <span
                ref={(el) => {
                  segmentLabelEl = el;
                }}
                class="ura-sidebar-segment-label"
              >
                {segmentLabel()}
              </span>
              <UnfoldMore class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            </button>
            <ContextMenu
              open={segmentMenuOpen()}
              onClose={() => setSegmentMenuOpen(false)}
              ariaLabel={t('chat.threads.segmentMenu')}
              placement="up"
              align="start"
              anchorEl={() => segmentAnchorEl}
            >
              <For each={segment().options}>
                {(option) => (
                  <ContextMenuItem
                    icon={segmentIcon(option)}
                    checked={segment().value === option.id}
                    onSelect={() => {
                      setSegmentMenuOpen(false);
                      if (option.id !== segment().value) segment().onChange(option.id);
                    }}
                  >
                    {option.label}
                  </ContextMenuItem>
                )}
              </For>
            </ContextMenu>
          </>
        )}
      </Show>
      <Show when={props.onToggleArchive}>
        {(onToggleArchive) => (
          <ChromeIconButton
            variant="toolbar"
            ariaLabel={t('chat.threads.archivedPane')}
            title={t('chat.threads.archivedPane')}
            pressed={Boolean(props.archiveOpen)}
            onClick={() => onToggleArchive()()}
            icon={() => (
              <Archive
                class="stroke-icon w-4 h-4 shrink-0"
                opticalWeight="area"
                aria-hidden="true"
              />
            )}
          />
        )}
      </Show>
      <ChromeIconButton
        ref={(el) => {
          envAnchorEl = el;
        }}
        variant="toolbar"
        ariaLabel={t('shell.env.current', { env: envName(props.envKind) })}
        title={t('shell.env.current', { env: envName(props.envKind) })}
        ariaHasPopup="menu"
        ariaExpanded={envMenuOpen()}
        onClick={() => setEnvMenuOpen((prev) => !prev)}
        icon={() => envIcon(props.envKind)}
      />
      <ContextMenu
        open={envMenuOpen()}
        onClose={() => setEnvMenuOpen(false)}
        ariaLabel={t('shell.env.switchLabel')}
        placement="up"
        align="end"
        anchorEl={() => envAnchorEl}
      >
        <For each={['local', 'wsl'] as const}>
          {(kind) => (
            <ContextMenuItem
              icon={envIcon(kind)}
              checked={props.envKind === kind}
              onSelect={() => {
                if (kind !== props.envKind) props.onToggleEnv();
                setEnvMenuOpen(false);
              }}
            >
              {envName(kind)}
            </ContextMenuItem>
          )}
        </For>
      </ContextMenu>
    </div>
  );
}
