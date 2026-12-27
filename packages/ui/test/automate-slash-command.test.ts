import { expect, test } from 'bun:test';
import { bindAutomateSlashCommand } from '../src/lib/automate-slash-command';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

test('/automate asks the agent, with the skill, and sends nothing else', () => {
  const registry = createSlashCommandRegistry();
  const sent: string[] = [];
  const stop = bindAutomateSlashCommand({
    registry,
    sendPrompt: (prompt) => sent.push(prompt),
    t: (key) => key,
  });
  for (const text of ['/automate review my commits every morning', '/automate']) {
    const found = registry.resolve(text);
    void found?.entry.run?.({ args: found.args, text });
  }
  expect(sent).toEqual([
    'Use the uraura-automations skill: review my commits every morning',
    'Use the uraura-automations skill: Ask me what I want to automate.',
  ]);
  stop();
  expect(registry.resolve('/automate x')).toBeNull();
});
