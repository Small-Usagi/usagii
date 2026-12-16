import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  GenUiOpenUiHostContext,
  type GenUiOpenUiHostContextValue,
  usagiiOpenUiLibrary,
} from '../src/features/genui';
import { createI18n } from '../src/i18n/catalog';
import { type OpenUiActionPayload, OpenUiRenderer } from '../src/primitives/genui/openui-solid';

afterEach(() => cleanup());

const HOST: GenUiOpenUiHostContextValue = {
  status: () => 'ready',
  submittedValue: () => undefined,
  rejectionCode: () => undefined,
  turnActive: () => true,
  blockState: () => ({}),
};

const LEGACY_PROGRAM = [
  'root = MockCanvas("Billing", "light", "#2563eb", "#ffffff", "#f8fafc", "md", "sans", "comfortable", "desktop", [screen])',
  'screen = MockScreen("stack", "md", "md", [nav, section, form])',
  'nav = MockNav("Acme", ["Home", "Invoices"], "Home", "New")',
  'section = MockSection("Overview", "This month", "md", "md", [stats, table])',
  'stats = MockGrid(2, "md", [stat1, stat2])',
  'stat1 = MockStat("Revenue", "$12,400", "+8%", "success")',
  'stat2 = MockStat("Churn", "2.1%", "-0.3%", "warning")',
  'table = MockTable(["Plan", "Seats"], [["Pro", "12"]], true, true)',
  'form = MockForm("Invite", "Send", [input, select, toggle, button, action])',
  'input = MockInput("Email", "you@example.com", "", "email")',
  'select = MockSelect("Role", ["Admin", "Member"], "Member")',
  'toggle = MockToggle("Alerts", "Email me", true)',
  'button = MockButton("Save", "primary", "sm", "semibold", false)',
  'action = ActionButton("Ask", Action([@ToAssistant("hi")]), "primary")',
].join('\n');

describe('legacy MockCanvas saved-source compatibility', () => {
  test('renders a saved MockCanvas(...) program with its retired Mock* children', () => {
    const actions: OpenUiActionPayload[] = [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <GenUiOpenUiHostContext value={HOST}>
          <OpenUiRenderer
            library={usagiiOpenUiLibrary}
            streamText={LEGACY_PROGRAM}
            isStreaming={false}
            onAction={(payload) => actions.push(payload)}
          />
        </GenUiOpenUiHostContext>
      </PrimitiveI18nProvider>
    ));

    expect(view.getByText('Billing')).toBeTruthy();
    expect(view.getByText('Acme')).toBeTruthy();
    expect(view.getByText('Invoices')).toBeTruthy();
    expect(view.getByText('Overview')).toBeTruthy();
    expect(view.getByText('Revenue')).toBeTruthy();
    expect(view.getByText('$12,400')).toBeTruthy();
    expect(view.getByText('Pro')).toBeTruthy();
    expect(view.getByText('Email')).toBeTruthy();
    expect(view.getByText('Role')).toBeTruthy();
    expect(view.getByText('Alerts')).toBeTruthy();
    expect(view.container.querySelector('.mock-canvas-scope')).toBeTruthy();

    // Legacy MockButton keeps its local click feedback.
    fireEvent.click(view.getByRole('button', { name: /Save/ }));
    expect(view.getByText('(1)')).toBeTruthy();

    // Children stay inside the previous local-action isolation: an ActionButton cannot reach chat.
    fireEvent.click(view.getByRole('button', { name: 'Ask' }));
    expect(actions).toEqual([]);
  });
});
