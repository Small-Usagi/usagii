import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import {
  AGENT_SETTINGS_AREAS,
  type AgentSettingsArea,
  APP_SETTINGS,
  agentSchema,
  appearanceSettingsSchema,
  type SettingsChange,
} from '@usagii/shared';
import { settingsFieldKey, settingsValueKey } from '../src/components/chat/SettingsChangeView';
import { ApprovalGateBlock } from '../src/features/chat/ChatInlineBlocks';
import { CATALOGS } from '../src/i18n/catalog';

afterEach(cleanup);

const CHANGE: SettingsChange = {
  area: 'agents',
  action: 'set',
  item: 'Reviewer',
  project: false,
  rows: [
    { field: 'readOnly', before: true, after: false, access: true },
    {
      field: 'instructions',
      before: 'Review for defects.\nBe kind.',
      after: 'Review for defects.\nCheck the tests.\nBe kind.',
      access: false,
    },
  ],
};

function mount(change?: SettingsChange, asksEveryTime = false) {
  const answers: string[] = [];
  const view = render(() => (
    <ApprovalGateBlock
      id="approval"
      kind="approval-gate"
      payload={{
        items: [
          {
            requestId: 'req',
            turnId: 'turn',
            toolCallId: 'call',
            toolKey: 'mcp__usagii-settings__change',
            title: 'Change Usagii settings: Reviewer',
            toolKind: 'other',
            ...(change ? { change } : {}),
          },
        ],
        asksEveryTime,
        onRespond: (_id, decision) => answers.push(decision),
      }}
    />
  ));
  return { view, answers };
}

test('a card offers to remember the answer, unless every call asks', () => {
  const names = ({ view }: ReturnType<typeof mount>) =>
    view.getAllByRole('button').map((button) => button.textContent);
  expect(names(mount())).toContain('Allow in session');
  cleanup();
  expect(names(mount(undefined, true))).toEqual(['Reject', 'Allow once']);
});

describe('settings change card', () => {
  test('shows every value before and after, and one click allows it', () => {
    const { view, answers } = mount(CHANGE);
    const text = view.container.textContent ?? '';
    expect(text).toContain('Change Reviewer');
    expect(text).not.toContain('mcp__');
    expect(text).toContain('Read-onlyBefore: On→After: Off');
    expect(text).toContain('This decides what agents may do.');
    expect(
      [...view.container.querySelectorAll('.ura-change-line')].map((line) => [
        line.getAttribute('data-kind'),
        line.textContent?.replace('After: ', ''),
      ]),
    ).toEqual([
      ['same', 'Review for defects.'],
      ['add', 'Check the tests.'],
      ['same', 'Be kind.'],
    ]);
    expect(view.queryByRole('button', { name: 'Allow in session' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Allow once' }));
    expect(answers).toEqual(['allow_once']);
  });

  test('choices are named like in Settings, and free text is never translated', () => {
    expect(settingsValueKey('project', 'permission', 'full')).toBe('chat.composer.permission.full');
    expect(settingsValueKey('project', 'permission', 'read_only')).toBe(
      'chat.composer.permission.readOnly',
    );
    expect(settingsValueKey('notifications', 'doneSound', 'none')).toBe('notifications.sound.none');
    expect(settingsValueKey('agents', 'name', 'label')).toBeUndefined();
    expect(settingsValueKey('agents', 'instructions', 'label')).toBeUndefined();
  });

  test('other approvals keep their card', () => {
    const { view } = mount();
    expect(view.getByRole('button', { name: 'Allow in session' })).toBeTruthy();
    expect(view.container.querySelector('.ura-change-list')).toBeNull();
  });

  test('every setting has a name in every language', () => {
    const fieldsOf = (area: AgentSettingsArea): string[] => {
      if (area === 'appearance') return Object.keys(appearanceSettingsSchema.shape);
      if (area === 'subagents') return ['enableSubagents', 'maxConcurrency', 'modelId', 'hooks'];
      // Switches show the name of what they switch.
      if (area === 'mcp' || area === 'plugins') return [];
      if (area === 'skills') return ['groups'];
      const own = Object.keys((APP_SETTINGS[area].schema as { shape: object }).shape);
      return area === 'agents'
        ? ['defaultId', ...Object.keys(agentSchema.shape).filter((field) => field !== 'id')]
        : own.filter((field) => area !== 'notifications' || field !== 'events');
    };
    const missing = AGENT_SETTINGS_AREAS.flatMap((area) =>
      fieldsOf(area)
        .map((field) => settingsFieldKey(area, field))
        .filter((key) => Object.values(CATALOGS).some((catalog) => !catalog[key])),
    );
    expect(missing).toEqual([]);
  });
});
