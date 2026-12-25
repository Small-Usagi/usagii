import type { AppMethodResult } from '@usagii/shared';

export const REPO = 'https://github.com/Small-Usagi/usagii';

export type AboutDetails = AppMethodResult<'updates.about'>;

/** In English in every language, because the people who read reports share it. */
export function detailsOf(about: AboutDetails): string {
  return [
    `Usagii ${about.version} (${about.channel})`,
    `${about.os} (${about.osBuild})`,
    ...(about.webview ? [`WebView2 ${about.webview}`] : []),
  ].join('\n');
}

/** GitHub's new issue form, filled in. Nothing is sent until the user posts it there. */
export function reportUrl(report: {
  readonly title?: string;
  readonly questions: readonly string[];
  readonly details: readonly string[];
}): string {
  const body = `${report.questions.map((question) => `**${question}**\n\n\n`).join('')}${report.details.join('\n')}`;
  const title = report.title ? `title=${encodeURIComponent(report.title)}&` : '';
  return `${REPO}/issues/new?${title}body=${encodeURIComponent(body)}`;
}
