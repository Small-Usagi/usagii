import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';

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
        <path d="M146 393 A156 156 0 0 0 122 616 C124 588 142 558 170 539 C179 533 186 529 193 527 C186 515 186 499 189 484 C191 475 194 468 197 464 C175 448 157 424 146 393 Z" />
        <path d="M311 656 A156 156 0 0 0 280 365 C290 385 294 406 291 424 C323 429 346 454 357 487 C365 503 364 522 353 537 C345 549 335 557 323 562 C329 581 329 608 315 634 C311 642 310 649 311 656 Z" />
      </g>
      <g class="ura-app-logo-ink">
        <path d="M176 345 C205 356 232 387 248 434 L253 434 C244 400 230 368 225 344 C223 331 232 323 243 329 C250 333 255 340 260 350 C273 375 281 406 278 435 C312 439 334 462 345 492 C351 504 350 518 342 529 C334 541 322 550 306 554 C314 574 315 602 302 628 C297 640 297 654 300 666 C302 671 306 673 311 676 C316 679 316 688 309 691 C306 692 302 692 296 692 H287 C280 692 276 689 273 682 L260 658 L252 664 C258 649 256 632 248 620 C239 607 225 602 212 605 C226 608 238 616 244 629 C250 643 247 659 239 670 H251 C261 670 268 677 269 685 C270 691 266 695 259 695 H184 C169 695 158 690 151 679 C138 685 125 681 117 672 C109 663 108 650 112 640 C116 631 125 628 134 631 C134 596 151 566 177 549 C187 542 198 537 206 532 C199 518 199 501 202 486 C204 475 208 465 212 458 C188 441 169 419 159 394 C154 381 153 367 156 356 C158 346 166 341 176 345 Z" />
      </g>
      {/* Wordmark at 1.9x the source artwork so it stays legible at title-bar size; its x-height is centred on
          the rabbit's body. */}
      <g transform={WORDMARK_TRANSFORM}>
        <rect class="ura-app-logo-accent" x="864" y="561" width="71" height="16" rx="5" />
        <g class="ura-app-logo-ink">
          <path d="M450 491 H462 C464.5 491 466 493 466 497 V536 C466 547 472 554 483 554 C494 554 500 547 500 536 V497 C500 493 501.5 491 504 491 H516 C518.5 491 520 493 520 497 V538 C520 560 506 571 483 571 C460 571 446 560 446 538 V497 C446 493 447.5 491 450 491 Z" />
          <path d="M567 489 C576 489 585 492 590 497 C593 500 592 504 590 507 C587 511 584 512 580 510 C575 507 570 504 564 504 C557 504 552 507 552 512 C552 517 558 519 567 521 C584 525 595 531 595 545 C595 560 583 571 565 571 C553 571 543 567 536 562 C532 559 531 555 534 551 C537 547 540 546 544 548 C550 552 556 555 564 555 C571 555 575 552 575 547 C575 542 570 540 560 538 C544 534 533 528 533 514 C533 499 546 489 567 489 Z" />
          <path
            fill-rule="evenodd"
            d="M642 489 C652 489 660 492 666 499 V497 C666 493 668 491 672 491 H680 C684 491 686 493 686 497 V564 C686 568 684 570 680 570 H672 C668 570 666 568 666 564 V562 C660 569 652 571 642 571 C620 571 605 555 605 530 C605 505 620 489 642 489 Z M645 506 C633 506 625 515 625 530 C625 544 633 553 645 553 C657 553 666 544 666 530 C666 515 657 506 645 506 Z"
          />
          <path
            fill-rule="evenodd"
            d="M737 489 C748 489 756 492 761 499 V497 C761 493 763 491 767 491 H774 C778 491 780 493 780 497 V562 C780 588 765 603 739 603 C728 603 717 600 709 595 C705 592 704 588 707 584 C709 580 713 578 717 580 C724 584 730 586 738 586 C752 586 760 579 760 564 V562 C754 568 746 571 737 571 C715 571 699 555 699 530 C699 505 715 489 737 489 Z M740 506 C728 506 719 515 719 530 C719 544 728 553 740 553 C752 553 760 544 760 530 C760 515 752 506 740 506 Z"
          />
          <circle cx="805" cy="471" r="10" />
          <rect x="795" y="491" width="20" height="79" rx="5" />
          <circle cx="841" cy="471" r="10" />
          <rect x="831" y="491" width="20" height="79" rx="5" />
        </g>
      </g>
    </svg>
  );
}
