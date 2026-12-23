import { describe, expect, test } from 'bun:test';
import { browserRuleRefusal } from '../src/preview/browser-agent-service';

const ALL = { control: true, passwords: true, resize: true };

describe('browserRuleRefusal', () => {
  test('lets every tool run when Settings allow everything', () => {
    for (const tool of [
      'browser_navigate',
      'browser_snapshot',
      'browser_set_viewport',
      'browser_request_credential_fill',
    ] as const) {
      expect(browserRuleRefusal(tool, ALL)).toBeUndefined();
    }
  });

  test('browser control off refuses every tool, snapshots included', () => {
    const rules = { ...ALL, control: false };
    expect(browserRuleRefusal('browser_snapshot', rules)?.code).toBe('CONTROL_OFF');
    expect(browserRuleRefusal('browser_navigate', rules)?.code).toBe('CONTROL_OFF');
  });

  test('password requests and screen size changes are refused on their own', () => {
    const rules = { ...ALL, passwords: false, resize: false };
    expect(browserRuleRefusal('browser_request_credential_fill', rules)?.code).toBe(
      'PASSWORD_REQUESTS_OFF',
    );
    expect(browserRuleRefusal('browser_set_viewport', rules)?.code).toBe('RESIZE_OFF');
    expect(browserRuleRefusal('browser_interact', rules)).toBeUndefined();
  });
});
