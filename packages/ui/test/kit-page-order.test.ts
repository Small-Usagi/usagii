import { describe, expect, test } from 'bun:test';
import { KIT_PAGE_ORDER, sortKitPages } from '../src/dev/kit/order';
import { type ComponentDocEntry, DOC_SECTIONS } from '../src/dev/kit/types';

const page = (id: string, section: ComponentDocEntry['section']): ComponentDocEntry =>
  ({ id, name: id, section, status: 'canonical', summary: '' }) as unknown as ComponentDocEntry;

describe('kit page order', () => {
  test('lists each page id once', () => {
    expect(new Set(KIT_PAGE_ORDER).size).toBe(KIT_PAGE_ORDER.length);
  });

  test('sorts by section, then by the reading order, and keeps unlisted pages in file order', () => {
    const sections = DOC_SECTIONS.map((section) => section.id);
    const sorted = sortKitPages(
      [
        page('genui-style-scope', 'genui'),
        page('timeline-compaction-divider', 'timeline'),
        page('zz-unlisted-a', 'timeline'),
        page('work-group-block', 'timeline'),
        page('zz-unlisted-b', 'timeline'),
        page('composer', 'chat'),
        page('genui-choice', 'genui'),
      ],
      sections,
    );
    expect(sorted.map((entry) => entry.id)).toEqual([
      'composer',
      'work-group-block',
      'timeline-compaction-divider',
      'zz-unlisted-a',
      'zz-unlisted-b',
      'genui-choice',
      'genui-style-scope',
    ]);
  });

  test('the sections read from the basics to the app panes and GenUI', () => {
    expect(DOC_SECTIONS.map((section) => section.label)).toEqual([
      'Getting Started',
      'Foundations',
      'Motion',
      'Buttons & Actions',
      'Form Controls',
      'Overlays & Feedback',
      'Cards & Display',
      'Navigation & Tabs',
      'Composer',
      'Chat Timeline',
      'Side Chat',
      'Workspace Panes',
      'Usage Meters',
      'GenUI',
      'Guidelines & Audit',
    ]);
  });
});
