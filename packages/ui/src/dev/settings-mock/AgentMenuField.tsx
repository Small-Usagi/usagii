/** An agent choice as a settings field: the composer's own agent menu, so it doubles as its preview. */
import type { SubagentColorId } from '@usagii/shared';
import { createMemo } from 'solid-js';
import { type ComposerTone, IconPillMenu } from '../../components/chat/composer/IconPillMenu';
import type { AgentMockApi, MockAgent } from './agent-mock';
import { RoleGlyph } from './RoleTile';

/** The menu has no coral, orange or rose yet; settings-mock.css defines those for now. */
const TONES: Record<SubagentColorId, string> = {
  honey: 'amber',
  sky: 'sky',
  emerald: 'emerald',
  violet: 'violet',
  coral: 'coral',
  amber: 'orange',
  rose: 'rose',
  slate: 'muted',
};

export function AgentMenuField(props: {
  readonly api: AgentMockApi;
  /** A project's own menu; the app's when left out. */
  readonly agents?: readonly MockAgent[];
  readonly value: string;
  readonly onChange: (id: string) => void;
}) {
  const options = createMemo(() =>
    (props.agents ?? props.api.active()).map((agent) => ({
      value: agent.id,
      label: agent.name,
      tone: TONES[agent.color] as ComposerTone,
      ...(agent.note ? { hint: agent.note } : {}),
    })),
  );
  return (
    <IconPillMenu<string>
      triggerMode="field"
      icon={(id) => (
        <RoleGlyph icon={props.api.state.agents.find((agent) => agent.id === id)?.icon ?? 'bot'} />
      )}
      label="Agent"
      sectionLabel="Agent"
      placement="down"
      align="end"
      value={props.value}
      options={options()}
      onChange={(id) => props.onChange(id)}
    />
  );
}
