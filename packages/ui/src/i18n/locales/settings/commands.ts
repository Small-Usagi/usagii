/** The user's own slash commands: text in every language. Keys start with `commands.`; all four must have the same keys. */
export const commandsText = {
  en: {
    'commands.title': 'Commands',
    'commands.description': 'Prompts you use often, sent with a slash.',
  },
  ja: {
    'commands.title': 'コマンド',
    'commands.description': 'よく使うプロンプトを、スラッシュで送信します。',
  },
  'zh-Hans': {
    'commands.title': '命令',
    'commands.description': '用斜杠发送你常用的提示。',
  },
  'zh-Hant': {
    'commands.title': '指令',
    'commands.description': '用斜線傳送你常用的提示。',
  },
} as const;
