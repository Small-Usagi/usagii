import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  Add01Icon,
  ArrowMoveDownLeftIcon,
  ArrowRight02Icon,
  Backward01Icon,
  Download01Icon,
  Forward01Icon,
  PlayIcon,
  SentIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { IconOpticalAudit } from '../src/dev/kit/IconOpticalAudit';
import {
  Button,
  ChromeIconButton,
  IconButton,
  PillButton,
  SplitMenuButton,
} from '../src/primitives';
import {
  Bookmark,
  ChevronDown,
  computeDampedStrokeWidth,
  Download,
  ExternalLink,
  Icon,
  type IconOpticalMode,
  type IconSvgElement,
  Paperclip,
  Plus,
  RefreshCw,
} from '../src/primitives/icon';

describe('Hugeicons 4-layer optical centering system', () => {
  test('normalizes Hugeicons AST camelCase attrs, strips React key & primary 1.5 strokeWidth, preserves filled dots and custom attrs', () => {
    const customAst: IconSvgElement = [
      [
        'path',
        {
          d: 'M4 12H20',
          stroke: 'currentColor',
          strokeWidth: '1.5',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          strokeMiterlimit: '4',
          strokeDasharray: '2 2',
          strokeOpacity: '0.8',
          fillRule: 'evenodd',
          clipRule: 'evenodd',
          key: '0',
        },
      ],
      [
        'circle',
        {
          cx: '12',
          cy: '8',
          r: '1.25',
          fill: 'currentColor',
          fillOpacity: '0.9',
          opacity: '0.75',
          transform: 'translate(1 0)',
          strokeWidth: 2,
          key: '1',
        },
      ],
    ];

    const view = render(() => <Icon icon={customAst} size={12} data-testid="ast-icon" />);
    const svg = view.getByTestId('ast-icon');
    const damped12 = computeDampedStrokeWidth(12);
    expect(damped12).toBeLessThanOrEqual(2.25);
    expect(svg.getAttribute('stroke-width')).toBe(String(damped12));
    expect(svg.style.strokeWidth).toBe('');

    const path = svg.querySelector('path');
    expect(path).not.toBeNull();
    expect(path?.getAttribute('key')).toBeNull();
    expect(path?.getAttribute('stroke-width')).toBeNull();
    expect(path?.getAttribute('stroke-linecap')).toBe('round');
    expect(path?.getAttribute('stroke-linejoin')).toBe('round');
    expect(path?.getAttribute('stroke-miterlimit')).toBe('4');
    expect(path?.getAttribute('stroke-dasharray')).toBe('2 2');
    expect(path?.getAttribute('stroke-opacity')).toBe('0.8');
    expect(path?.getAttribute('fill-rule')).toBe('evenodd');
    expect(path?.getAttribute('clip-rule')).toBe('evenodd');

    const dot = svg.querySelector('circle');
    expect(dot).not.toBeNull();
    expect(dot?.getAttribute('key')).toBeNull();
    expect(dot?.getAttribute('fill')).toBe('currentColor');
    expect(dot?.getAttribute('fill-opacity')).toBe('0.9');
    expect(dot?.getAttribute('opacity')).toBe('0.75');
    expect(dot?.getAttribute('transform')).toBe('translate(1 0)');
    expect(dot?.getAttribute('stroke-width')).toBe('2');

    // Damped stroke stays <= 2.25 across 12px..16px and hits 1.75 at 16px, 1.5 at 24px
    expect(computeDampedStrokeWidth(14)).toBeLessThanOrEqual(2.25);
    expect(computeDampedStrokeWidth(16)).toBe(1.75);
    expect(computeDampedStrokeWidth(24)).toBe(1.5);
  });

  test('dynamic Solid 2.0 icon/optical/size swap updates .ura-icon-frame in place without remounting or changing DOM depth', () => {
    const [currentIcon, setCurrentIcon] = createSignal<IconSvgElement>(Download01Icon);
    const [mode, setMode] = createSignal<IconOpticalMode>('circle');
    const [size, setSize] = createSignal<number>(16);

    const view = render(() => (
      <Icon icon={currentIcon()} optical={mode()} size={size()} data-testid="swap-svg" />
    ));

    const svgBefore = view.getByTestId('swap-svg');
    const frameBefore = svgBefore.parentElement;
    expect(frameBefore?.getAttribute('data-ura-icon')).toBe('true');
    expect(frameBefore?.getAttribute('data-has-optical')).toBe('true');
    expect(frameBefore?.style.getPropertyValue('--ura-opt-y')).toBe('-3.5%');
    expect(svgBefore.getAttribute('stroke-width')).toBe('1.75');

    // Swap to symmetric Tick02Icon (unmapped -> 0%, transform: none)
    setCurrentIcon(Tick02Icon);
    setSize(12);
    flush();

    const svgAfterSwap = view.getByTestId('swap-svg');
    expect(svgAfterSwap).toBe(svgBefore);
    expect(svgAfterSwap.parentElement).toBe(frameBefore);
    expect(frameBefore?.getAttribute('data-has-optical')).toBeNull();
    expect(frameBefore?.style.getPropertyValue('--ura-opt-y')).toBe('');
    expect(frameBefore?.style.getPropertyValue('--ura-icon-size')).toBe('12px');
    expect(svgAfterSwap.getAttribute('stroke-width')).toBe(String(computeDampedStrokeWidth(12)));

    // Swap back to asymmetric icon with optical="none"
    setCurrentIcon(Download01Icon);
    setMode('none');
    flush();
    expect(frameBefore?.getAttribute('data-has-optical')).toBeNull();
    expect(frameBefore?.getAttribute('data-optical-mode')).toBe('none');
  });

  test('CSS-sized icons derive the damped stroke from their square Tailwind frame', () => {
    const view = render(() => (
      <div>
        <Download class="w-3 h-3" data-testid="css-12" />
        <Download class="w-3.5 h-3.5" data-testid="css-14" />
        <Download class="w-[18px] h-[18px]" data-testid="css-arbitrary" />
        <Download class="size-4 shrink-0" data-testid="css-size-16" />
      </div>
    ));

    expect(view.getByTestId('css-12').getAttribute('stroke-width')).toBe(
      String(computeDampedStrokeWidth(12)),
    );
    expect(view.getByTestId('css-14').getAttribute('stroke-width')).toBe(
      String(computeDampedStrokeWidth(14)),
    );
    // Without a sized frame the glyph falls back to `width: 100%` and fills its button.
    const size16 = view.getByTestId('css-size-16').closest<HTMLElement>('.ura-icon-frame');
    expect(size16?.getAttribute('data-sized')).toBe('true');
    expect(size16?.style.getPropertyValue('--ura-icon-size')).toBe('16px');
    expect(view.getByTestId('css-arbitrary').getAttribute('stroke-width')).toBe(
      String(computeDampedStrokeWidth(18)),
    );
  });

  test('symmetric/unmapped icons, spinners, rotating chevrons, and optical="none" emit no optical transform', () => {
    const view = render(() => (
      <div>
        <Plus data-testid="plus" size={16} />
        <Bookmark data-testid="bookmark" size={16} />
        <Paperclip data-testid="paperclip" size={16} />
        <ExternalLink data-testid="external" size={16} />
        <RefreshCw data-testid="spinner" rotating size={16} class="animate-spin" />
        <ChevronDown data-testid="chevron-rot" class="ura-chevron" size={16} />
        <Icon icon={Download01Icon} optical="none" data-testid="opt-none" size={16} />
      </div>
    ));

    for (const id of [
      'plus',
      'bookmark',
      'paperclip',
      'external',
      'spinner',
      'chevron-rot',
      'opt-none',
    ]) {
      const svg = view.getByTestId(id);
      const frame = svg.parentElement;
      expect(frame?.className).toContain('ura-icon-frame');
      expect(frame?.getAttribute('data-has-optical')).toBeNull();
      expect(frame?.style.getPropertyValue('--ura-opt-x')).toBe('');
      expect(frame?.style.getPropertyValue('--ura-opt-y')).toBe('');
    }
    expect(view.getByTestId('chevron-rot').parentElement?.getAttribute('data-rotating')).toBe(
      'true',
    );
    expect(view.getByTestId('chevron-rot').parentElement?.getAttribute('data-optical-mode')).toBe(
      'none',
    );
  });

  test('diagonal glyphs apply box override in optical="box" vs default vector in optical="circle"', () => {
    const sentVector = { x: -3.5, y: 3.5, box: { x: -2, y: 2 }, rtlMirror: true };
    const view = render(() => (
      <div>
        <Icon icon={ArrowMoveDownLeftIcon} optical="circle" data-testid="ret-circle" />
        <Icon icon={ArrowMoveDownLeftIcon} optical="box" data-testid="ret-box" />
        <Icon
          icon={SentIcon}
          optical="circle"
          opticalVector={sentVector}
          data-testid="sent-circle"
        />
        <Icon icon={SentIcon} optical="box" opticalVector={sentVector} data-testid="sent-box" />
      </div>
    ));

    const retCircle = view.getByTestId('ret-circle').parentElement;
    const retBox = view.getByTestId('ret-box').parentElement;
    expect(retCircle?.style.getPropertyValue('--ura-opt-x')).toBe('-1.5%');
    expect(retCircle?.style.getPropertyValue('--ura-opt-y')).toBe('-3.5%');
    expect(retBox?.style.getPropertyValue('--ura-opt-x')).toBe('-1%');
    expect(retBox?.style.getPropertyValue('--ura-opt-y')).toBe('-2.5%');

    const sentCircle = view.getByTestId('sent-circle').parentElement;
    const sentBox = view.getByTestId('sent-box').parentElement;
    expect(sentCircle?.style.getPropertyValue('--ura-opt-x')).toBe('-3.5%');
    expect(sentCircle?.style.getPropertyValue('--ura-opt-y')).toBe('3.5%');
    expect(sentBox?.style.getPropertyValue('--ura-opt-x')).toBe('-2%');
    expect(sentBox?.style.getPropertyValue('--ura-opt-y')).toBe('2%');
  });

  test('rtlMirror: true emits atomic scaleX(-1) translate(...) under dir="rtl"; media icons stay unflipped', () => {
    const indexCss = readFileSync(resolve(import.meta.dir, '../src/styles/index.css'), 'utf8');
    expect(indexCss).toContain(
      '[dir="rtl"] .ura-icon-frame[data-rtl-mirror="true"] {\n  transform: scaleX(-1) translate(var(--ura-opt-x, 0%), var(--ura-opt-y, 0%));',
    );

    const view = render(() => (
      <div dir="rtl">
        <Icon icon={ArrowRight02Icon} data-testid="arrow-rtl" />
        <Icon icon={PlayIcon} opticalVector={{ x: 4, y: 0, rtlMirror: false }} data-testid="play" />
        <Icon
          icon={Forward01Icon}
          opticalVector={{ x: 4, y: 0, rtlMirror: false }}
          data-testid="forward"
        />
        <Icon
          icon={Backward01Icon}
          opticalVector={{ x: -4, y: 0, rtlMirror: false }}
          data-testid="backward"
        />
      </div>
    ));

    expect(view.getByTestId('arrow-rtl').parentElement?.getAttribute('data-rtl-mirror')).toBe(
      'true',
    );
    expect(view.getByTestId('play').parentElement?.getAttribute('data-rtl-mirror')).toBe('false');
    expect(view.getByTestId('forward').parentElement?.getAttribute('data-rtl-mirror')).toBe(
      'false',
    );
    expect(view.getByTestId('backward').parentElement?.getAttribute('data-rtl-mirror')).toBe(
      'false',
    );
  });

  test('every press shrinks surface and content together, disabled/loading suppress scale, and static icons have no translate3d promotion', () => {
    const indexCss = readFileSync(resolve(import.meta.dir, '../src/styles/index.css'), 'utf8');

    // Persistent translate3d promotion is scoped strictly to interactive buttons, not bare .ura-icon-glyph
    expect(indexCss).toMatch(/\.ura-btn\s+\.ura-icon-glyph,\s*\.ura-icon-btn\s+\.ura-icon-glyph/);
    expect(indexCss).not.toMatch(/^\.ura-icon-glyph\s*\{[^}]*translate3d/m);
    expect(indexCss).toContain('@media (hover: hover) and (pointer: fine)');
    expect(indexCss).toMatch(
      /\[data-press-mode="glyph"\]:not\(:disabled\):not\(\s*\[aria-disabled="true"\]\s*\):not\(\s*\[data-loading="true"\]\s*\):hover/,
    );
    expect(indexCss).toContain('--ura-glyph-hover-scale: 1.1111;');
    // One press for labeled and icon-only buttons; no separate icon shrink.
    expect(indexCss).toMatch(
      /:is\(\[data-press-mode="surface"\], \[data-press-mode="glyph"\]\)[^{]*:active\s*> :is\(\.ura-btn-visual, \.ura-btn-content\) \{\s*transform: translate3d\(0, 0, 0\) scale\(0\.95\)/,
    );
    expect(indexCss).not.toContain('--ura-glyph-active-scale');

    const view = render(() => (
      <div>
        <Button leadingIcon={<Plus size={16} />}>Labeled</Button>
        <IconButton ariaLabel="Glyph" icon={<Plus size={16} />} />
        <IconButton ariaLabel="Disabled" disabled icon={<Plus size={16} />} />
        <IconButton ariaLabel="Loading" loading icon={<Plus size={16} />} />
        <ChromeIconButton variant="rail" ariaLabel="Rail" icon={() => <Plus size={16} />} />
      </div>
    ));

    const labeled = view.getByRole('button', { name: 'Labeled' });
    expect(labeled.getAttribute('data-press-mode')).toBe('surface');
    expect(labeled.querySelector('.ura-btn-visual')).not.toBeNull();

    const glyph = view.getByRole('button', { name: 'Glyph' });
    expect(glyph.getAttribute('data-press-mode')).toBe('glyph');
    expect(glyph.querySelector('.ura-btn-visual')).not.toBeNull();

    const disabledBtn = view.getByRole('button', { name: 'Disabled' });
    expect(disabledBtn.getAttribute('data-press-mode')).toBe('none');
    expect(disabledBtn.getAttribute('aria-disabled')).toBe('true');

    const loadingBtn = view.getByRole('button', { name: 'Loading' });
    expect(loadingBtn.getAttribute('data-press-mode')).toBe('none');
    expect(loadingBtn.getAttribute('data-loading')).toBe('true');

    const railBtn = view.getByRole('button', { name: 'Rail' });
    expect(railBtn.getAttribute('data-press-mode')).toBe('glyph');
    expect(railBtn.querySelector('.ura-btn-visual')).not.toBeNull();
  });

  test('logical padding (ps-* / pe-*) and cn() overrides hold across pill, rounded-rect, and split buttons', () => {
    const view = render(() => (
      <div>
        <PillButton size="md" leadingIcon={<Plus size={16} />} class="mt-2">
          LeadPill
        </PillButton>
        <Button size="sm" radius="row" trailingIcon={<Plus size={14} />}>
          TrailRow
        </Button>
        <SplitMenuButton
          label="Open file"
          textLabel="Open"
          icon={() => <Icon icon={Add01Icon} size={14} />}
          onClick={() => {}}
          menuLabel="More open options"
          items={[{ id: 'code', label: 'VS Code' }]}
          onSelect={() => {}}
        />
      </div>
    ));

    const leadPill = view.getByRole('button', { name: 'LeadPill' });
    expect(leadPill.className).toContain('ps-3');
    expect(leadPill.className).toContain('pe-4');
    expect(leadPill.className).toContain('mt-2');

    const trailRow = view.getByRole('button', { name: 'TrailRow' });
    expect(trailRow.className).toContain('ps-3.5');
    expect(trailRow.className).toContain('pe-2.5');
    expect(trailRow.className).toContain('rounded-control');

    const splitPrimary = view.getByRole('button', { name: 'Open file' });
    expect(splitPrimary.className).toContain('ps-3');
    expect(splitPrimary.className).toContain('pe-2.5');
    expect(splitPrimary.className).toContain('rounded-s-pill');
  });

  test('dev-only IconOpticalAudit harness mounts cleanly', () => {
    const view = render(() => <IconOpticalAudit />);
    expect(view.container.querySelector('.ura-optical-audit')).not.toBeNull();
    expect(view.container.querySelectorAll('.ura-optical-audit-zoom-box').length).toBeGreaterThan(
      10,
    );
  });
});
