import type { JSX } from '@solidjs/web';
import { For, Match, Show, Switch } from 'solid-js';
import { cn } from '../../lib/cn';
import { ArrowRight, Image } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

/** Layout variant for one media card in {@link GenUiMediaCards}. */
export type GenUiMediaCardVariant = 'overlay' | 'split' | 'compact';

/** One media card in {@link GenUiMediaCards}. */
export interface GenUiMediaCardItem {
  /** `'overlay'` (full-bleed image + frosted caption), `'split'` (image beside text) or `'compact'` (thumbnail row). */
  readonly variant?: GenUiMediaCardVariant;
  /** Image source URL, checked by {@link sanitizeMediaSrc}; a blocked source falls back to the placeholder. */
  readonly src?: string;
  /** Accessible alternative text for the image. */
  readonly alt?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly chips?: readonly string[];
  /** `http(s)` link for the overlay card's arrow; anything else is dropped. */
  readonly href?: string;
}

export interface GenUiMediaCardsProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly layout?: 'carousel' | 'stack' | 'grid';
  readonly items: readonly GenUiMediaCardItem[];
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-zA-Z0-9+/=]+$/;

/**
 * Validates media image sources to preserve Usagii's zero-beacon Tauri CSP:
 * allows local/relative paths, `asset:` / `tauri:` / `blob:` URLs, and safe raster `data:image/*`
 * URIs; rejects `javascript:`, SVG data URIs, and unallowlisted remote origins.
 */
export function sanitizeMediaSrc(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\t\r\n]/.test(trimmed)) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    return trimmed;
  }
  if (
    trimmed.startsWith('asset://') ||
    trimmed.startsWith('https://asset.localhost/') ||
    trimmed.startsWith('http://asset.localhost/') ||
    trimmed.startsWith('blob:')
  ) {
    return trimmed;
  }
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return trimmed;
  return null;
}

function sanitizeSafeLink(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return null;
}

/** One card. GenUI only: the gallery below is its only consumer. */
function MediaCard(
  props: GenUiMediaCardItem & { readonly variant: GenUiMediaCardVariant },
): JSX.Element {
  const safeSrc = (): string | null => sanitizeMediaSrc(props.src);
  const safeHref = (): string | null => sanitizeSafeLink(props.href);

  const renderMedia = (): JSX.Element => (
    <Show
      when={safeSrc()}
      fallback={
        <div class="ura-media-placeholder" aria-hidden="true">
          <Image class="ura-media-placeholder-icon stroke-icon" />
        </div>
      }
    >
      {(src) => <img class="ura-media-img" src={src()} alt={props.alt ?? props.title} />}
    </Show>
  );

  const badge = (): JSX.Element => (
    <Show when={props.badge}>{(text) => <span class="ura-media-badge">{text()}</span>}</Show>
  );

  return (
    <Switch>
      <Match when={props.variant === 'overlay'}>
        <article data-media-card="true" data-variant="overlay" class="ura-media-card-overlay">
          {renderMedia()}
          <div class="ura-media-overlay-top">
            <Show when={props.badge} fallback={<span />}>
              {(text) => <span class="ura-media-pill">{text()}</span>}
            </Show>
            <Show when={safeHref()}>
              {(href) => (
                <a
                  class="ura-media-arrow-btn"
                  href={href()}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={props.title}
                >
                  <ArrowRight class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
                </a>
              )}
            </Show>
          </div>
          <div class="ura-media-overlay-caption">
            <span class="ura-media-title">{props.title}</span>
            <Show when={props.subtitle}>
              {(sub) => <span class="ura-media-subtitle">{sub()}</span>}
            </Show>
          </div>
        </article>
      </Match>

      <Match when={props.variant === 'compact'}>
        <article data-media-card="true" data-variant="compact" class="ura-media-card-compact">
          <div class="ura-media-compact-thumb">{renderMedia()}</div>
          <div class="ura-media-split-copy">
            <div class="ura-media-split-head">
              <span class="ura-media-title">{props.title}</span>
              {badge()}
            </div>
            <Show when={props.subtitle}>
              {(sub) => <p class="ura-media-subtitle m-0">{sub()}</p>}
            </Show>
          </div>
        </article>
      </Match>

      <Match when={true}>
        <article data-media-card="true" data-variant="split" class="ura-media-card-split">
          <div class="ura-media-split-art">{renderMedia()}</div>
          <div class="ura-media-split-body">
            <div class="ura-media-split-copy">
              <div class="ura-media-split-head">
                <span class="ura-media-title">{props.title}</span>
                {badge()}
              </div>
              <Show when={props.subtitle}>
                {(sub) => <p class="ura-media-subtitle m-0">{sub()}</p>}
              </Show>
            </div>
            <Show when={props.chips && props.chips.length > 0}>
              <div class="ura-media-chips">
                <For each={props.chips}>{(chip) => <span class="ura-media-chip">{chip}</span>}</For>
              </div>
            </Show>
          </div>
        </article>
      </Match>
    </Switch>
  );
}

/**
 * GenUI `MediaCards`: media cards (`overlay`, `split` or `compact`) in a horizontal strip, stack or
 * grid inside the standard `<EmbeddedSection />` frame. Image sources go through {@link sanitizeMediaSrc}
 * so remote beacons, `javascript:` and SVG data URIs never load; a blocked or missing image shows a
 * calm placeholder.
 */
export function GenUiMediaCards(props: GenUiMediaCardsProps): JSX.Element {
  const layoutClass = (): string => {
    switch (props.layout) {
      case 'carousel':
        return 'ura-genui-media-carousel';
      case 'grid':
        return 'ura-genui-media-grid';
      default:
        return 'ura-genui-media-stack';
    }
  };

  return (
    <EmbeddedSection title={props.title} subtitle={props.subtitle} onQuote={props.onQuote}>
      <div class={cn(layoutClass())}>
        <For each={props.items}>
          {(item) => (
            <MediaCard
              variant={item.variant ?? (props.layout === 'carousel' ? 'overlay' : 'split')}
              src={item.src}
              alt={item.alt}
              title={item.title}
              subtitle={item.subtitle}
              badge={item.badge}
              chips={item.chips}
              href={item.href}
            />
          )}
        </For>
      </div>
    </EmbeddedSection>
  );
}
