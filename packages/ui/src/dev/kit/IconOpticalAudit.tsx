import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowLeft01Icon,
  ArrowLeft02Icon,
  ArrowMoveDownLeftIcon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  ArrowUp02Icon,
  ArrowUpRight01Icon,
  Attachment01Icon,
  Backward01Icon,
  Bookmark01Icon,
  Download01Icon,
  Forward01Icon,
  LinkSquare01Icon,
  Notification03Icon,
  PlayIcon,
  Sent02Icon,
  SentIcon,
  Shield01Icon,
  Upload01Icon,
} from '@hugeicons/core-free-icons';
import type { JSX } from '@solidjs/web';
import { createSignal, For } from 'solid-js';
import {
  Button,
  IconButton,
  PillButton,
  SegmentedControl,
  SplitMenuButton,
  Switch,
} from '../../primitives';
import {
  Check,
  ChevronDown,
  Copy,
  computeDampedStrokeWidth,
  Ellipsis,
  Icon,
  type IconOpticalMode,
  type IconSvgElement,
  Info,
  Menu01,
  type OpticalVector,
  Plus,
  RefreshCw,
  resolveOpticalVector,
  Search,
  Settings,
  Square,
  X,
} from '../../primitives/icon';

interface AuditGlyphEntry {
  readonly label: string;
  readonly icon: IconSvgElement;
  readonly devVector?: OpticalVector;
  readonly note: string;
}

const APP_ASYMMETRIC_GLYPHS: readonly AuditGlyphEntry[] = [
  { label: 'Download01', icon: Download01Icon, note: 'damped (0, -3.5%)' },
  { label: 'ArrowRight02', icon: ArrowRight02Icon, note: 'damped (-3%, 0) rtl' },
  { label: 'ArrowLeft02', icon: ArrowLeft02Icon, note: 'damped (+3%, 0) rtl' },
  { label: 'ArrowUp02', icon: ArrowUp02Icon, note: 'damped (0, +3%)' },
  { label: 'ArrowDown02', icon: ArrowDown02Icon, note: 'damped (0, -3%)' },
  {
    label: 'CornerDownLeft',
    icon: ArrowMoveDownLeftIcon,
    note: '(-1.5%, -3.5%) / box (-1%, -2.5%)',
  },
  { label: 'Shield01', icon: Shield01Icon, note: 'damped (0, +2.5%)' },
  { label: 'ChevronRight', icon: ArrowRight01Icon, note: '(+2%, 0) rtl' },
  { label: 'ChevronLeft', icon: ArrowLeft01Icon, note: '(-2%, 0) rtl' },
  { label: 'ChevronDown', icon: ArrowDown01Icon, note: '(0, +1.5%)' },
  { label: 'Bookmark01', icon: Bookmark01Icon, note: 'unmapped (0%)' },
  { label: 'LinkSquare01', icon: LinkSquare01Icon, note: 'unmapped (0%)' },
  { label: 'Attachment01', icon: Attachment01Icon, note: 'unmapped (0%)' },
];

const AUDIT_ONLY_GLYPHS: readonly AuditGlyphEntry[] = [
  {
    label: 'PlayIcon',
    icon: PlayIcon,
    devVector: { x: 4, y: 0, rtlMirror: false },
    note: 'media (no RTL flip)',
  },
  {
    label: 'Forward01',
    icon: Forward01Icon,
    devVector: { x: 4, y: 0, rtlMirror: false },
    note: 'media (no RTL flip)',
  },
  {
    label: 'Backward01',
    icon: Backward01Icon,
    devVector: { x: -4, y: 0, rtlMirror: false },
    note: 'media (no RTL flip)',
  },
  {
    label: 'SentIcon',
    icon: SentIcon,
    devVector: { x: -3.5, y: 3.5, box: { x: -2, y: 2 }, rtlMirror: true },
    note: 'diagonal up-right',
  },
  {
    label: 'Sent02Icon',
    icon: Sent02Icon,
    devVector: { x: -3, y: 1, box: { x: -2, y: 0.5 }, rtlMirror: true },
    note: 'diagonal up-right',
  },
  {
    label: 'Alert02',
    icon: Alert02Icon,
    devVector: { x: 0, y: -3.5, rtlMirror: false },
    note: 'triangle + dot',
  },
  {
    label: 'Notification03',
    icon: Notification03Icon,
    devVector: { x: 0, y: -3, rtlMirror: false },
    note: 'bell',
  },
  {
    label: 'Upload01',
    icon: Upload01Icon,
    devVector: { x: 0, y: -2.5, rtlMirror: false },
    note: 'tray + up arrow',
  },
  {
    label: 'ArrowUpRight01',
    icon: ArrowUpRight01Icon,
    devVector: { x: -3, y: 3, box: { x: -2, y: 2 }, rtlMirror: true },
    note: 'diagonal arrow',
  },
];

const STROKE_SIZES = [12, 14, 16, 20] as const;

function rawAbsoluteStrokeWidth(sizePx: number): number {
  return Math.round(((1.5 * 24) / sizePx) * 100) / 100;
}

/**
 * Dev-only visual calibration harness for inspecting Hugeicons 4-layer optical centering,
 * crosshair alignment at 1x & 3x zoom, damped stroke scaling, LTR/RTL mirroring, and button archetypes.
 */
export function IconOpticalAudit(): JSX.Element {
  const [dir, setDir] = createSignal<'ltr' | 'rtl'>('ltr');
  const [themeMode, setThemeMode] = createSignal<'light' | 'dark'>('dark');
  const [opticalMode, setOpticalMode] = createSignal<IconOpticalMode>('circle');
  const [disabled, setDisabled] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [instantMotion, setInstantMotion] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [chevronOpen, setChevronOpen] = createSignal(false);

  return (
    <div
      dir={dir()}
      data-mode={themeMode()}
      data-instant-motion={instantMotion() ? 'true' : undefined}
      class="ura-optical-audit flex flex-col gap-5 p-4 rounded-panel bg-bg-canvas border border-solid border-border-subtle text-fg-primary"
    >
      <div class="flex flex-wrap items-center gap-3">
        <SegmentedControl
          ariaLabel="Text direction"
          compact
          value={dir()}
          onChange={setDir}
          options={[
            { value: 'ltr', label: 'LTR' },
            { value: 'rtl', label: 'RTL' },
          ]}
        />
        <SegmentedControl
          ariaLabel="Surface theme"
          compact
          value={themeMode()}
          onChange={setThemeMode}
          options={[
            { value: 'dark', label: 'Dark' },
            { value: 'light', label: 'Light' },
          ]}
        />
        <SegmentedControl
          ariaLabel="Optical mode"
          compact
          value={opticalMode()}
          onChange={setOpticalMode}
          options={[
            { value: 'circle', label: 'Circle' },
            { value: 'box', label: 'Box' },
            { value: 'none', label: 'None' },
          ]}
        />
        <Switch label="Disabled" checked={disabled()} onChange={setDisabled} />
        <Switch label="Loading" checked={loading()} onChange={setLoading} />
        <Switch label="Instant motion" checked={instantMotion()} onChange={setInstantMotion} />
      </div>

      <section class="flex flex-col gap-2">
        <h3 class="text-caption font-heading text-fg-secondary">
          1. App Asymmetric Glyphs (1x & 3x Zoom with Crosshairs)
        </h3>
        <div class="ura-optical-audit-grid">
          <For each={APP_ASYMMETRIC_GLYPHS}>
            {(entry) => {
              const vec = () => resolveOpticalVector(entry.icon, opticalMode());
              return (
                <div class="ura-optical-audit-card">
                  <div class="flex items-center gap-3">
                    <div class="ura-optical-audit-cell">
                      <IconButton
                        ariaLabel={entry.label}
                        variant="secondary"
                        size="md"
                        disabled={disabled()}
                        loading={loading()}
                        icon={<Icon icon={entry.icon} size={16} optical={opticalMode()} />}
                      />
                    </div>
                    <div class="ura-optical-audit-zoom-box">
                      <div class="ura-optical-audit-zoom-inner">
                        <IconButton
                          ariaLabel={`${entry.label} 3x`}
                          variant="secondary"
                          size="md"
                          disabled={disabled()}
                          loading={loading()}
                          icon={<Icon icon={entry.icon} size={16} optical={opticalMode()} />}
                        />
                      </div>
                    </div>
                  </div>
                  <div class="text-caption font-label text-fg-primary">{entry.label}</div>
                  <div class="text-caption font-code text-fg-muted">
                    {vec() ? `(${vec()?.x}%, ${vec()?.y}%)` : '(0%, 0%)'} · {entry.note}
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </section>

      <section class="flex flex-col gap-2">
        <h3 class="text-caption font-heading text-fg-secondary">
          2. Audit-Only Asymmetric Glyphs (Tree-Shaken Out of Production)
        </h3>
        <div class="ura-optical-audit-grid">
          <For each={AUDIT_ONLY_GLYPHS}>
            {(entry) => (
              <div class="ura-optical-audit-card">
                <div class="flex items-center gap-3">
                  <div class="ura-optical-audit-cell">
                    <IconButton
                      ariaLabel={entry.label}
                      variant="secondary"
                      size="md"
                      disabled={disabled()}
                      loading={loading()}
                      icon={
                        <Icon
                          icon={entry.icon}
                          size={16}
                          optical={opticalMode()}
                          opticalVector={entry.devVector}
                        />
                      }
                    />
                  </div>
                  <div class="ura-optical-audit-zoom-box">
                    <div class="ura-optical-audit-zoom-inner">
                      <IconButton
                        ariaLabel={`${entry.label} 3x`}
                        variant="secondary"
                        size="md"
                        disabled={disabled()}
                        loading={loading()}
                        icon={
                          <Icon
                            icon={entry.icon}
                            size={16}
                            optical={opticalMode()}
                            opticalVector={entry.devVector}
                          />
                        }
                      />
                    </div>
                  </div>
                </div>
                <div class="text-caption font-label text-fg-primary">{entry.label}</div>
                <div class="text-caption font-code text-fg-muted">{entry.note}</div>
              </div>
            )}
          </For>
        </div>
      </section>

      <section class="flex flex-col gap-2">
        <h3 class="text-caption font-heading text-fg-secondary">
          3. Dynamic Swap Pairs, Filled-Dot Controls, Spinner & Rotating Chevron
        </h3>
        <div class="flex flex-wrap items-center gap-3">
          <IconButton
            ariaLabel="Toggle copy"
            variant="secondary"
            size="md"
            disabled={disabled()}
            loading={loading()}
            onClick={() => setCopied((v) => !v)}
            icon={copied() ? <Check size={16} /> : <Copy size={16} />}
          />
          <IconButton
            ariaLabel="Toggle send"
            variant="primary"
            size="md"
            disabled={disabled()}
            loading={loading()}
            onClick={() => setSending((v) => !v)}
            icon={
              sending() ? (
                <Square size={16} />
              ) : (
                <Icon
                  icon={SentIcon}
                  size={16}
                  optical={opticalMode()}
                  opticalVector={{ x: -3.5, y: 3.5, rtlMirror: true }}
                />
              )
            }
          />
          <IconButton
            ariaLabel="Toggle chevron"
            variant="secondary"
            size="md"
            disabled={disabled()}
            onClick={() => setChevronOpen((v) => !v)}
            icon={
              <ChevronDown
                rotating
                size={16}
                class="ura-chevron"
                data-open={chevronOpen() ? 'true' : undefined}
              />
            }
          />
          <IconButton
            ariaLabel="Spinning refresh"
            variant="ghost"
            size="md"
            icon={<RefreshCw rotating size={16} class="animate-spin" />}
          />
          <IconButton ariaLabel="Info" variant="ghost" size="md" icon={<Info size={16} />} />
          <IconButton
            ariaLabel="Ellipsis"
            variant="ghost"
            size="md"
            icon={<Ellipsis size={16} />}
          />
          <IconButton
            ariaLabel="Settings"
            variant="ghost"
            size="md"
            icon={<Settings size={16} />}
          />
          <IconButton ariaLabel="Menu" variant="ghost" size="md" icon={<Menu01 size={16} />} />
          <IconButton ariaLabel="Plus" variant="ghost" size="md" icon={<Plus size={16} />} />
          <IconButton ariaLabel="Close" variant="ghost" size="md" icon={<X size={16} />} />
          <IconButton ariaLabel="Search" variant="ghost" size="md" icon={<Search size={16} />} />
        </div>
      </section>

      <section class="flex flex-col gap-2">
        <h3 class="text-caption font-heading text-fg-secondary">
          4. Button Archetypes & Size Tiers (24/12, 28/14, 32/16, 38/18, Rounded-Rect, Pill, Split)
        </h3>
        <div class="flex flex-wrap items-center gap-3">
          <IconButton
            ariaLabel="XS 24/12"
            variant="secondary"
            size="xs"
            icon={<Plus size={12} />}
          />
          <IconButton
            ariaLabel="SM 28/14"
            variant="secondary"
            size="sm"
            icon={<Plus size={14} />}
          />
          <IconButton
            ariaLabel="MD 32/16"
            variant="secondary"
            size="md"
            icon={<Plus size={16} />}
          />
          <IconButton
            ariaLabel="LG 38/18"
            variant="secondary"
            size="lg"
            icon={<Plus size={18} />}
          />
          <IconButton
            ariaLabel="Rounded rect"
            variant="secondary"
            radius="row"
            size="md"
            icon={<Icon icon={Download01Icon} size={16} optical="box" />}
          />
          <PillButton
            variant="secondary"
            size="md"
            disabled={disabled()}
            loading={loading()}
            leadingIcon={<Plus size={16} />}
          >
            Leading
          </PillButton>
          <PillButton
            variant="secondary"
            size="md"
            disabled={disabled()}
            loading={loading()}
            trailingIcon={<Icon icon={ArrowRight02Icon} size={16} />}
          >
            Trailing
          </PillButton>
          <Button
            variant="secondary"
            size="md"
            radius="row"
            disabled={disabled()}
            loading={loading()}
            leadingIcon={<Search size={16} />}
            trailingIcon={<ChevronDown rotating size={14} />}
          >
            Dual Rounded
          </Button>
          <SplitMenuButton
            label="Run primary"
            textLabel="Open"
            icon={() => <Plus size={14} />}
            onClick={() => {}}
            menuLabel="More actions"
            disabled={disabled()}
            items={[
              { id: 'a', label: 'Default target', isDefault: true },
              { id: 'b', label: 'Secondary target' },
            ]}
            onSelect={() => {}}
          />
        </div>
      </section>

      <section class="flex flex-col gap-2">
        <h3 class="text-caption font-heading text-fg-secondary">
          5. Damped Stroke Width vs. Raw absoluteStrokeWidth (12px / 14px / 16px / 20px)
        </h3>
        <div class="ura-optical-audit-grid">
          <For each={STROKE_SIZES}>
            {(sz) => (
              <div class="ura-optical-audit-card">
                <div class="text-caption font-code text-fg-muted">
                  {sz}px · damped {computeDampedStrokeWidth(sz)} vs raw {rawAbsoluteStrokeWidth(sz)}
                </div>
                <div class="flex items-center gap-4">
                  <div class="flex items-center gap-2">
                    <Settings size={sz} />
                    <Menu01 size={sz} />
                    <Copy size={sz} />
                  </div>
                  <div class="flex items-center gap-2 text-fg-muted">
                    <Settings size={sz} strokeWidth={rawAbsoluteStrokeWidth(sz)} />
                    <Menu01 size={sz} strokeWidth={rawAbsoluteStrokeWidth(sz)} />
                    <Copy size={sz} strokeWidth={rawAbsoluteStrokeWidth(sz)} />
                  </div>
                </div>
              </div>
            )}
          </For>
        </div>
      </section>
    </div>
  );
}
