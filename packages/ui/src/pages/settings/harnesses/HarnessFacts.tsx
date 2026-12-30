import type { JSX } from '@solidjs/web';
import type { CatalogKey } from '../../../i18n/types';
import { usePrimitiveTranslate } from '../../../primitives';
import { ExternalLink } from '../../../primitives/icon';

/** Harnesses whose vendor may use the chats, with what to know before the first one. */
export const HARNESS_DATA_NOTES: Readonly<Record<string, CatalogKey>> = {
  // Freepi's terms and privacy policy of December 11, 2026, and Typo's docs on other providers and web search.
  typo: 'harnessesPage.data.typo',
};

export function formatWebsiteHost(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** The vendor's page, opened in the user's own browser. */
export function HarnessWebsiteLink(props: {
  readonly name: string;
  readonly url: string;
  readonly openLink?: (url: string) => void | Promise<boolean | void>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <a
      class="ura-set-text-link"
      href={props.url}
      target="_blank"
      rel="noreferrer"
      aria-label={t('harnessesPage.websiteAria', { name: props.name })}
      onClick={(event) => {
        if (!props.openLink) return;
        event.preventDefault();
        void props.openLink(props.url);
      }}
    >
      {formatWebsiteHost(props.url)}
      <ExternalLink class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
    </a>
  );
}
