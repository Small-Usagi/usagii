import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type { Sun } from '../icon';
import { type SectionTab, SectionTabs } from '../tabs/SectionTabs';

/** DOM id of a `<PropertySection />`, so `<PropertyPage />`'s tabs can find it. */
const sectionDomId = (id: string): string => `ura-section-${id}`;

/** Props for {@link PropertyPage}. */
export interface PropertyPageProps {
  /** Names the tab strip for assistive tech. */
  readonly tabsLabel: string;
  /** One tab per `<PropertySection />`, in page order. */
  readonly tabs: readonly SectionTab[];
  /** Page tools (e.g. a search field) at the tab strip's trailing edge. */
  readonly tools?: JSX.Element;
  /** Runs before a tab jumps to its section, e.g. to bring back sections a filter removed. */
  readonly onSelect?: () => void;
  /** Sticky column beside the sections; it moves above them when the page is narrow. */
  readonly aside?: JSX.Element;
  readonly children: JSX.Element;
}

/**
 * @primitive PropertyPage
 * @invariants
 * - One long page of `<PropertySection />`s under sticky `<SectionTabs />` that follow the scroll. Nothing is
 *   unmounted when another tab is active, so every `[data-setting-id]` stays reachable for search.
 * - Without `aside` the sections keep a readable 760px measure; with it they share the page with a sticky column.
 * - Zero `features/*` imports.
 * @consumers Settings › General, Keybindings and Appearance; the remaining Settings pages as they move over
 */
export function PropertyPage(props: PropertyPageProps): JSX.Element {
  return (
    <div class="ura-prop-page">
      <SectionTabs
        ariaLabel={props.tabsLabel}
        tabs={props.tabs}
        sectionId={sectionDomId}
        onSelect={props.onSelect}
        trailing={props.tools}
      />
      <div class="ura-prop-page-body" data-aside={props.aside ? 'true' : undefined}>
        <div class="ura-prop-sections">{props.children}</div>
        <Show when={props.aside}>
          <aside class="ura-prop-aside">{props.aside}</aside>
        </Show>
      </div>
    </div>
  );
}

/** Props for {@link PropertySection}. */
export interface PropertySectionProps {
  /** Matches the id of its `<PropertyPage />` tab, when it has one. */
  readonly id: string;
  readonly title: string;
  readonly note?: string;
  /** Trailing content on the heading line. */
  readonly actions?: JSX.Element;
  /** One or more `<PropertyGroup />`s. */
  readonly children: JSX.Element;
}

/**
 * @primitive PropertySection
 * @invariants
 * - A titled block of `<PropertyGroup />`s. The section heading names the first group, whose own small label is
 *   hidden; later groups keep theirs.
 * - Zero `features/*` imports.
 * @consumers `<PropertyPage />` children (Settings pages)
 */
export function PropertySection(props: PropertySectionProps): JSX.Element {
  const headingId = (): string => `${sectionDomId(props.id)}-title`;
  return (
    <section id={sectionDomId(props.id)} class="ura-prop-section" aria-labelledby={headingId()}>
      <div class="ura-prop-section-head">
        <div>
          <h3 id={headingId()} class="ura-prop-section-title">
            {props.title}
          </h3>
          <Show when={props.note}>
            <p class="ura-prop-section-note">{props.note}</p>
          </Show>
        </div>
        {props.actions}
      </div>
      {props.children}
    </section>
  );
}

/**
 * @primitive PropertyIcon
 * @invariants
 * - The 32px, 8px-radius icon tile for `<PropertyRow leading>`. Decorative: the row hides its leading slot from
 *   assistive tech.
 * @consumers Top-level rows of Settings pages
 */
export function PropertyIcon(props: { readonly glyph: typeof Sun }): JSX.Element {
  return (
    <span class="ura-prop-icon">
      {props.glyph({ class: 'stroke-icon w-4 h-4', 'aria-hidden': 'true' })}
    </span>
  );
}
