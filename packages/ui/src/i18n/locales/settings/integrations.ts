/** Services connected with one sign-in: text in every language. Keys start with `integrations.`; all four must have the same keys. */
export const integrationsText = {
  en: {
    'integrations.title': 'Integrations',
    'integrations.description': 'Sign in to services you use, so your agents can work with them.',
  },
  ja: {
    'integrations.title': '連携',
    'integrations.description':
      'お使いのサービスにサインインすると、エージェントが利用できるようになります。',
  },
  'zh-Hans': {
    'integrations.title': '集成',
    'integrations.description': '登录你使用的服务，让智能体可以使用它们。',
  },
  'zh-Hant': {
    'integrations.title': '整合',
    'integrations.description': '登入你使用的服務，讓代理程式可以使用它們。',
  },
} as const;
