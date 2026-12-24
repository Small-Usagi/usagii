import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';
import { MOON_PATH, RABBIT_PATH, WordmarkArtwork } from './logo-artwork';

/**
 * Wordmark scale relative to the source artwork, and where its left edge and x-height centre land
 * (the source wordmark starts at x = 446 with its x-height band centred on y = 531).
 */
const WORDMARK_SCALE = 1.9;
// The right moon's arc bulges to x ≈ 397; starting at the source's own x keeps its 49-unit gap.
const WORDMARK_LEFT = 446;
const WORDMARK_MID_Y = 540;
const WORDMARK_TRANSFORM = `translate(${WORDMARK_LEFT - 446 * WORDMARK_SCALE} ${WORDMARK_MID_Y - 531 * WORDMARK_SCALE}) scale(${WORDMARK_SCALE})`;
/**
 * Artwork bounds, measured on the arcs (they bulge past their endpoints): left moon from x ≈ 87, right moon to
 * x ≈ 397, scaled wordmark to x ≈ 1375; y 323..695. Keep `.ura-app-logo`'s aspect ratio in step.
 */
const VIEW_BOX = '78 316 1306 388';

/** Props for {@link AppLogo}. */
export interface AppLogoProps {
  /** Accessible name; the logo is an image of the product name. */
  readonly label: string;
  readonly class?: string;
}

/**
 * @primitive AppLogo
 * @invariants
 * - The usagii lockup (moon emblem, rabbit, wordmark) as inline SVG, cropped to its artwork.
 * - Theme-driven: the moon and underline fill with `--ura-accent-solid` (`.ura-app-logo-accent`), the rabbit and
 *   wordmark with `--ura-fg-primary` (`.ura-app-logo-ink`), so it follows every theme, light, dark and
 *   high contrast, with no colour literals here.
 * - Sized by `.ura-app-logo` (a share of `--ura-control-height`), width follows the aspect ratio.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `<ShellTitleBar />` brand slot (`AppShell.tsx`)
 */
export function AppLogo(props: AppLogoProps): JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={VIEW_BOX}
      role="img"
      aria-label={props.label}
      data-app-logo="true"
      class={cn('ura-app-logo', props.class)}
    >
      <g class="ura-app-logo-accent">
        <path d={MOON_PATH} />
      </g>
      <g class="ura-app-logo-ink">
        <path d={RABBIT_PATH} />
      </g>
      {/* Wordmark at 1.9x the source artwork so it stays legible at title-bar size; its x-height is centred on
          the rabbit's body. */}
      <g transform={WORDMARK_TRANSFORM}>
        <WordmarkArtwork />
      </g>
    </svg>
  );
}

/**
 * @primitive AppWordmark
 * @invariants The word from {@link AppLogo} without the emblem, in the same theme fills. The page sets its width.
 * @consumers Settings `AboutPage`
 */
export function AppWordmark(props: AppLogoProps): JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="446 461 489 142"
      role="img"
      aria-label={props.label}
      class={cn('ura-app-wordmark', props.class)}
    >
      <WordmarkArtwork />
    </svg>
  );
}
