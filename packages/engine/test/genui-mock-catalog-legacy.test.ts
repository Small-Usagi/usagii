import { describe, expect, test } from 'bun:test';
import {
  compileMockCatalogTail,
  MOCK_OPENUI_JSON_SCHEMA,
  OPENUI_EXTENDED_JSON_SCHEMA,
} from '../src/genui';

const LEGACY_MOCK_NAMES = [
  'MockCanvas',
  'MockScreen',
  'MockNav',
  'MockSidebar',
  'MockSection',
  'MockGrid',
  'MockCard',
  'MockTabs',
  'MockStat',
  'MockTable',
  'MockList',
  'MockBadge',
  'MockForm',
  'MockInput',
  'MockSelect',
  'MockToggle',
  'MockButton',
] as const;

describe('two-tier mock generation catalog', () => {
  test('advertises MockHtmlView and keeps the retired Mock* vocabulary out of the prompt', () => {
    const tail = compileMockCatalogTail();
    expect(tail).toContain('MockHtmlView');
    for (const name of LEGACY_MOCK_NAMES) {
      expect(tail).not.toContain(name);
      expect(MOCK_OPENUI_JSON_SCHEMA.$defs?.[name]).toBeUndefined();
      expect(OPENUI_EXTENDED_JSON_SCHEMA.$defs?.[name]).toBeUndefined();
    }
    expect(MOCK_OPENUI_JSON_SCHEMA.$defs?.MockHtmlView).toBeDefined();
    expect(OPENUI_EXTENDED_JSON_SCHEMA.$defs?.MockHtmlView).toBeDefined();
  });
});
