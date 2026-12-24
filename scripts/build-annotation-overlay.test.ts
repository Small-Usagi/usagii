import { expect, test } from 'bun:test';
import { annotationSourceHash, GENERATED_FILE } from './build-annotation-overlay';

test('the committed annotation bundle matches its sources', async () => {
  // Fails after a change to the page overlay: run `bun scripts/build-annotation-overlay.ts`.
  expect(await Bun.file(GENERATED_FILE).text()).toContain(await annotationSourceHash());
});
