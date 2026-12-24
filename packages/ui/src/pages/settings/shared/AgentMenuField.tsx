/** An agent choice as a settings field: the composer's own agent menu, so it doubles as its preview. */
import type { JSX } from '@solidjs/web';
import type { Agent } from '@usagii/shared';
import { createMemo } from 'solid-js';
import { AGENT_TONES } from '../../../components/chat/composer/agent-tones';
import { IconPillMenu } from '../../../components/chat/composer/IconPillMenu';
import { usePrimitiveTranslate } from '../../../components/primitives';
import { RoleGlyph } from './RoleTile';

export function AgentMenuField(props: {
  readonly agents: readonly Agent[];
  readonly value: string;
  readonly onChange: (id: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const options = createMemo(() =>
    props.agents.map((agent) => ({
      value: agent.id,
      label: agent.name,
      tone: AGENT_TONES[agent.color],
      ...(agent.note ? { hint: agent.note } : {}),
    })),
  );
  return (
    <IconPillMenu<string>
      triggerMode="field"
      icon={(id) => (
        <RoleGlyph icon={props.agents.find((agent) => agent.id === id)?.icon ?? 'bot'} />
      )}
      label={t('chat.composer.mode.label')}
      sectionLabel={t('chat.composer.mode.label')}
      placement="down"
      align="end"
      value={props.value}
      options={options()}
      onChange={(id) => props.onChange(id)}
    />
  );
}
