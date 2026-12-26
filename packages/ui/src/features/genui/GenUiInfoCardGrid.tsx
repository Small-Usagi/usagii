import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import {
  Activity,
  Bot,
  Check,
  Clock,
  Code,
  Cpu,
  FlaskConical,
  Gauge,
  GitBranch,
  Globe,
  Layers,
  LayoutGrid,
  Lock,
  Package,
  Palette,
  ShieldCheck,
  Sparkles,
  Star,
  Terminal,
  Zap,
} from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import type { StatusTone } from '../../primitives/types';

/** Semantic tint for an info card's icon tile. */
export type GenUiInfoCardTone = StatusTone;

/** Icon names a model may pick for an info card. Kept in sync with the shared GenUI schema. */
export type GenUiInfoCardIcon =
  | 'grid'
  | 'clock'
  | 'shield'
  | 'zap'
  | 'sparkles'
  | 'branch'
  | 'bot'
  | 'gauge'
  | 'lock'
  | 'package'
  | 'terminal'
  | 'code'
  | 'globe'
  | 'layers'
  | 'activity'
  | 'star'
  | 'check'
  | 'flask'
  | 'palette'
  | 'cpu';

const ICONS: Record<GenUiInfoCardIcon, (props: { class?: string }) => JSX.Element> = {
  grid: LayoutGrid,
  clock: Clock,
  shield: ShieldCheck,
  zap: Zap,
  sparkles: Sparkles,
  branch: GitBranch,
  bot: Bot,
  gauge: Gauge,
  lock: Lock,
  package: Package,
  terminal: Terminal,
  code: Code,
  globe: Globe,
  layers: Layers,
  activity: Activity,
  star: Star,
  check: Check,
  flask: FlaskConical,
  palette: Palette,
  cpu: Cpu,
};

/** Single informational tile. */
export interface GenUiInfoCardItem {
  readonly title: string;
  readonly subtitle?: string;
  readonly metric?: string;
  readonly metricContext?: string;
  readonly tone?: GenUiInfoCardTone;
  readonly icon?: GenUiInfoCardIcon;
}

export interface GenUiInfoCardGridProps {
  readonly title?: string;
  readonly subtitle?: string;
  /** Summary chips shown above the section, such as a branch, a count or a version. */
  readonly chips?: readonly string[];
  readonly items: readonly GenUiInfoCardItem[];
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * GenUI-only snapshot grid: optional summary chips above an `<EmbeddedSection />` holding 2–3
 * column tiles, each with a tinted icon tile, title, muted subtitle and a bold metric with
 * muted context. Purely informational: tiles have no click handlers or hover lifts.
 */
export function GenUiInfoCardGrid(props: GenUiInfoCardGridProps): JSX.Element {
  return (
    <div class="ura-genui-info" data-info-card-grid="true">
      <Show when={props.chips && props.chips.length > 0}>
        <div class="ura-genui-info-chips">
          <For each={props.chips}>{(chip) => <span class="ura-genui-info-chip">{chip}</span>}</For>
        </div>
      </Show>
      <EmbeddedSection title={props.title} subtitle={props.subtitle} onQuote={props.onQuote}>
        <div class="ura-genui-info-grid">
          <For each={props.items}>
            {(item) => (
              <div class="ura-genui-info-tile">
                <div class="ura-genui-info-top">
                  <Show when={item.icon ? ICONS[item.icon] : undefined}>
                    {(IconCmp) => {
                      const Glyph = IconCmp();
                      return (
                        <span
                          class="ura-genui-info-icon"
                          data-tone={item.tone ?? 'neutral'}
                          aria-hidden="true"
                        >
                          <Glyph class="w-4 h-4" />
                        </span>
                      );
                    }}
                  </Show>
                  <div class="ura-genui-info-copy">
                    <div class="ura-genui-info-title">{item.title}</div>
                    <Show when={item.subtitle}>
                      {(sub) => <div class="ura-genui-info-sub">{sub()}</div>}
                    </Show>
                  </div>
                </div>
                <Show when={item.metric || item.metricContext}>
                  <div class="ura-genui-info-metric">
                    <Show when={item.metric}>
                      {(metric) => <strong class="ura-genui-info-metric-val">{metric()}</strong>}
                    </Show>
                    <Show when={item.metricContext}>
                      {(ctx) => <span class="ura-genui-info-metric-ctx">{ctx()}</span>}
                    </Show>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </div>
      </EmbeddedSection>
    </div>
  );
}
