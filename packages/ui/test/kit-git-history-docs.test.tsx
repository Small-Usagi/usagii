import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { gitHistoryDocs } from '../src/dev/kit/docs/gitHistory';

afterEach(cleanup);

describe('kit git history pages', () => {
  for (const doc of gitHistoryDocs) {
    test(`${doc.name} has guidelines and a working playground`, () => {
      expect(doc.guidelines?.doUse.length ?? 0).toBeGreaterThan(0);
      expect(doc.props?.length ?? 0).toBeGreaterThan(0);
      const view = render(() => doc.playground());
      expect(view.container.childElementCount).toBeGreaterThan(0);
    });
  }

  test('a commit row opens onto its details', async () => {
    const page = gitHistoryDocs.find((doc) => doc.id === 'commit-row');
    const view = render(() => page?.playground());
    fireEvent.click(view.getByRole('button', { name: /docs: explain the greeting/ }));
    await waitFor(() => expect(view.getByText('Details appear under the commit.')).toBeTruthy());
  });
});
