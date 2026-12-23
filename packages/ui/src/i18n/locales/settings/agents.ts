/** Agents and their per-project choices: text in every language. Keys start with `agents.`; all four must have the same keys. */
export const agentsText = {
  en: {
    'agents.title': 'Agents',
    'agents.description': 'Who you work with. Pick one under the message box.',
  },
  ja: {
    'agents.title': 'エージェント',
    'agents.description': '一緒に作業する相手です。メッセージ欄の下で選びます。',
  },
  'zh-Hans': {
    'agents.title': '智能体',
    'agents.description': '与你协作的对象。在消息框下方选择。',
  },
  'zh-Hant': {
    'agents.title': '代理程式',
    'agents.description': '與你協作的對象。在訊息框下方選擇。',
  },
} as const;
