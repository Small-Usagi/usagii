import type { JSX } from '@solidjs/web';
import type { DevTarget } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Switch } from '../../components/primitives/Switch';
import { cn } from '../../lib/cn';
import { Button, PillButton } from '../../primitives/controls';
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Globe,
  Square,
  Terminal,
} from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay';
import type { DevServerStore } from './useDevServerStore';

/**
 * @primitive DevServerPill (`packages/ui/src/features/devserver/DevServerPill.tsx`)
 * @invariants
 * - Strictly a feature consumer mounted inside the workspace header / status bar; renders zero
 *   raw `<button>` elements, zero hardcoded hex/RGB values, and zero custom fixed overlays.
 * - Uses `<PillButton />` (`9999px` `--ura-radius-pill`) for primary trigger and `<GlassPopover />`
 *   (`14px` `--ura-radius-floating`, `8px` `--ura-radius-row` target rows) with automatic
 *   `OverlayBoundsRegistry` WebView2 cutout coordination.
 * - Clicking a running `web` pill opens/focuses WebView2; clicking a `desktop-tauri`,
 *   `desktop-electron`, or `desktop-native` pill launches the native dev command when idle or
 *   focuses its managed PTY tab when running (never auto-opening WebView2 on suppressed ports).
 * - Multi-target monorepo popover exposes per-target `Launch` / `Stop` / `Open in WebView2`
 *   (including suppressed renderer ports on explicit user click) / `Open External` / `Copy URL`
 *   actions plus an `Auto-open web preview` toggle.
 * @consumers `AppShell.tsx`, `dev-server-pill.test.tsx`
 */

export interface DevServerPillProps {
  readonly store: DevServerStore;
  readonly class?: string;
}

function targetPreviewUrl(target: DevTarget): string | null {
  if (target.url) return target.url;
  const port = target.detectedPort ?? target.suppressedRendererPort;
  if (port !== undefined) return `http://127.0.0.1:${port}`;
  return null;
}

function targetPreviewPort(target: DevTarget): number | undefined {
  return target.detectedPort ?? target.suppressedRendererPort;
}

function primaryPillLabel(target: DevTarget): string {
  if (target.status === 'starting') {
    if (target.kind === 'desktop-tauri') return 'Starting Tauri…';
    if (target.kind === 'desktop-electron') return 'Starting Electron…';
    return `Starting ${target.label}…`;
  }

  if (target.status === 'running') {
    switch (target.kind) {
      case 'web':
        return target.detectedPort ? `Preview :${target.detectedPort}` : 'Preview';
      case 'desktop-tauri':
        return 'Tauri Running';
      case 'desktop-electron':
        return 'Electron Running';
      case 'desktop-native':
        return `${target.label} Running`;
      case 'api-backend':
        return target.detectedPort ? `API :${target.detectedPort}` : `${target.label} Running`;
    }
  }

  switch (target.kind) {
    case 'web':
      return 'Start Dev';
    case 'desktop-tauri':
      return 'Launch Tauri Dev';
    case 'desktop-electron':
      return 'Launch Electron';
    case 'desktop-native':
      return `Launch ${target.label}`;
    case 'api-backend':
      return `Start ${target.label}`;
  }
}

function statusDotClass(status: DevTarget['status']): string {
  switch (status) {
    case 'running':
      return 'bg-status-success-fg';
    case 'starting':
      return 'bg-safety-warning-fg';
    case 'error':
      return 'bg-safety-error-fg';
    default:
      return 'bg-fg-muted';
  }
}

function isDesktopTarget(kind: DevTarget['kind']): boolean {
  return kind === 'desktop-tauri' || kind === 'desktop-electron' || kind === 'desktop-native';
}

export function DevServerPill(props: DevServerPillProps): JSX.Element {
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [copiedId, setCopiedId] = createSignal<string | null>(null);
  let anchorRef: HTMLDivElement | undefined;

  const targets = createMemo(() => props.store.activeTargets());
  const primary = createMemo(() => props.store.primaryTarget());
  const hasTargets = createMemo(() => targets().length > 0);
  const showMenuTrigger = createMemo(() => {
    const list = targets();
    if (list.length > 1) return true;
    const only = list[0];
    return Boolean(only && (only.status !== 'idle' || only.suppressedRendererPort !== undefined));
  });

  const handlePrimaryClick = (): void => {
    const target = primary();
    if (!target) return;

    if (target.status === 'idle' || target.status === 'error') {
      void props.store.launch(target.id);
      return;
    }

    if (isDesktopTarget(target.kind)) {
      if (target.ptyId) {
        props.store.focusTerminal(target.ptyId);
      } else {
        setMenuOpen((prev) => !prev);
      }
      return;
    }

    const url = targetPreviewUrl(target);
    if (url) {
      props.store.openInWebView(url, targetPreviewPort(target));
    } else if (target.ptyId) {
      props.store.focusTerminal(target.ptyId);
    }
  };

  const handleCopy = (target: DevTarget, url: string): void => {
    props.store.copyUrl(url);
    setCopiedId(target.id);
    setTimeout(() => {
      if (copiedId() === target.id) setCopiedId(null);
    }, 1500);
  };

  return (
    <Show when={hasTargets()}>
      <div
        ref={anchorRef}
        class={cn('inline-flex items-center gap-1 shrink-0', props.class)}
        data-devserver-pill="true"
      >
        <Show when={primary()}>
          {(current) => (
            <PillButton
              variant="secondary"
              size="sm"
              compact
              onClick={handlePrimaryClick}
              title={current().command}
              leadingIcon={
                <span
                  aria-hidden="true"
                  class={cn('w-2 h-2 rounded-pill shrink-0', statusDotClass(current().status))}
                  data-devserver-status={current().status}
                />
              }
            >
              <span class="truncate">{primaryPillLabel(current())}</span>
            </PillButton>
          )}
        </Show>

        <Show when={showMenuTrigger()}>
          <PillButton
            variant="ghost"
            size="sm"
            compact
            iconOnly
            ariaLabel="Dev server targets"
            title="Dev server targets"
            onClick={() => setMenuOpen((prev) => !prev)}
            leadingIcon={
              <ChevronDown
                class={cn(
                  'stroke-icon w-3.5 h-3.5 shrink-0 ura-chevron',
                  menuOpen() && 'rotate-180',
                )}
                aria-hidden="true"
              />
            }
          />
        </Show>

        <GlassPopover
          open={menuOpen()}
          onClose={() => setMenuOpen(false)}
          role="dialog"
          ariaLabel="Dev servers"
          placement="down"
          align="end"
          width="md"
          anchorEl={() => anchorRef}
        >
          <div class="flex flex-col gap-2">
            <div class="flex items-center justify-between gap-2 px-1">
              <span class="text-caption font-medium text-fg-muted">Dev Servers</span>
              <span class="text-caption text-fg-muted">{targets().length} detected</span>
            </div>

            <ul class="flex flex-col gap-1 list-none m-0 p-0">
              <For each={targets()}>
                {(target) => {
                  const previewUrl = createMemo(() => targetPreviewUrl(target));
                  const isRunningOrStarting = createMemo(
                    () => target.status === 'running' || target.status === 'starting',
                  );

                  return (
                    <li
                      data-devserver-target={target.id}
                      class="flex flex-col gap-1.5 rounded-row px-2.5 py-2 bg-element-fill-rest border border-border-subtle"
                    >
                      <div class="flex items-center justify-between gap-2 min-w-0">
                        <div class="flex items-center gap-2 min-w-0">
                          <span
                            aria-hidden="true"
                            class={cn(
                              'w-2 h-2 rounded-pill shrink-0',
                              statusDotClass(target.status),
                            )}
                          />
                          <span class="text-body font-medium text-fg-primary truncate">
                            {target.label}
                          </span>
                          <Show when={targetPreviewPort(target)}>
                            {(port) => (
                              <span class="text-caption font-code text-fg-muted shrink-0">
                                :{port()}
                              </span>
                            )}
                          </Show>
                        </div>

                        <div class="flex items-center gap-1 shrink-0">
                          <Show
                            when={isRunningOrStarting()}
                            fallback={
                              <PillButton
                                variant="primary"
                                size="xs"
                                onClick={() => {
                                  void props.store.launch(target.id);
                                }}
                              >
                                Launch
                              </PillButton>
                            }
                          >
                            <PillButton
                              variant="destructive"
                              size="xs"
                              onClick={() => {
                                void props.store.stop(target.id);
                              }}
                              leadingIcon={
                                <Square class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                              }
                            >
                              Stop
                            </PillButton>
                          </Show>
                        </div>
                      </div>

                      <div class="flex flex-wrap items-center gap-1">
                        <Show when={previewUrl()}>
                          {(url) => (
                            <>
                              <Button
                                variant="ghost"
                                size="xs"
                                radius="row"
                                onClick={() => {
                                  props.store.openInWebView(url(), targetPreviewPort(target));
                                  setMenuOpen(false);
                                }}
                                leadingIcon={
                                  <Globe class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                                }
                              >
                                Open in WebView2
                              </Button>
                              <Button
                                variant="ghost"
                                size="xs"
                                radius="row"
                                onClick={() => {
                                  props.store.openExternal(url());
                                  setMenuOpen(false);
                                }}
                                leadingIcon={
                                  <ExternalLink
                                    class="stroke-icon w-3 h-3 shrink-0"
                                    aria-hidden="true"
                                  />
                                }
                              >
                                Open External
                              </Button>
                              <Button
                                variant="ghost"
                                size="xs"
                                radius="row"
                                onClick={() => handleCopy(target, url())}
                                leadingIcon={
                                  copiedId() === target.id ? (
                                    <Check
                                      class="stroke-icon w-3 h-3 shrink-0"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Copy class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                                  )
                                }
                              >
                                {copiedId() === target.id ? 'Copied' : 'Copy URL'}
                              </Button>
                            </>
                          )}
                        </Show>
                        <Show when={target.ptyId}>
                          {(ptyId) => (
                            <Button
                              variant="ghost"
                              size="xs"
                              radius="row"
                              onClick={() => {
                                props.store.focusTerminal(ptyId());
                                setMenuOpen(false);
                              }}
                              leadingIcon={
                                <Terminal class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                              }
                            >
                              Terminal
                            </Button>
                          )}
                        </Show>
                      </div>
                    </li>
                  );
                }}
              </For>
            </ul>

            <div class="flex items-center justify-between gap-2 pt-2 ura-divider-t px-1">
              <span class="text-caption text-fg-secondary">Auto-open web preview</span>
              <Switch
                ariaLabel="Auto-open web preview"
                checked={props.store.autoOpenEnabled()}
                onChange={(checked) => props.store.setAutoOpenEnabled(checked)}
              />
            </div>
          </div>
        </GlassPopover>
      </div>
    </Show>
  );
}
