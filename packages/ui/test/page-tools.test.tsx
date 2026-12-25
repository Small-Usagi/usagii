import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { ExpandingSearch } from '../src/primitives/controls';
import { IndexPageTool, IndexTabsHost, SectionTabs, useIndexSubpage } from '../src/primitives/tabs';

afterEach(cleanup);

test('the search opens on click, stays open while it filters, and Escape only closes it', () => {
  const [query, setQuery] = createSignal('');
  let outside = 0;
  const view = render(() => (
    // biome-ignore lint/a11y/noStaticElementInteractions: stands in for the dialog around the page
    <div onKeyDown={() => (outside += 1)}>
      <ExpandingSearch label="Search things" value={query()} onInput={setQuery} />
    </div>
  ));
  const button = view.getByRole('button', { name: 'Search things' });
  const field = view.container.querySelector('input') as HTMLInputElement;
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(field.getAttribute('tabindex')).toBe('-1');
  fireEvent.click(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(document.activeElement).toBe(field);
  fireEvent.input(field, { target: { value: 'split' } });
  expect(query()).toBe('split');
  field.blur();
  flush();
  expect(button.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(field, { key: 'Escape' });
  expect(query()).toBe('');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(button);
  expect(outside).toBe(0);
});

test('the page tool ends the tab row and goes away on a sub-page', () => {
  let announce: ReturnType<typeof useIndexSubpage> = () => {};
  const Page = () => {
    announce = useIndexSubpage();
    return <SectionTabs ariaLabel="Sections" tabs={[{ id: 'one', label: 'One' }]} />;
  };
  const view = render(() => (
    <IndexTabsHost
      title="Settings"
      ariaLabel="Settings"
      tabs={[{ id: 'a', label: 'A' }]}
      value="a"
      onChange={() => {}}
      pageTool={() => <span>For everyone</span>}
    >
      <Page />
    </IndexTabsHost>
  ));
  const tools = view.container.querySelector('.ura-section-tabs-tools');
  expect(tools?.textContent).toBe('For everyone');
  announce({ title: 'Inside', onBack: () => {} });
  flush();
  expect(view.container.textContent).not.toContain('For everyone');
});

test('the page tool draws nothing outside a host', () => {
  const view = render(() => <IndexPageTool />);
  expect(view.container.textContent).toBe('');
});
