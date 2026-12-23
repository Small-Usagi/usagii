/** Passwords page: text in every language. Keys start with `passwords.`; all four must have the same keys. */
export const passwordsText = {
  en: {
    'passwords.title': 'Passwords',
    'passwords.description': 'Let agents ask for a password without Usagii storing it.',
    'passwordsPage.section.title': 'Passwords',
    'passwordsPage.ask.label': 'Let agents ask for a password',
    'passwordsPage.ask.info':
      'When an agent needs to sign in, it can ask. You type the password in a Windows prompt, and the agent never sees it.',
    'passwordsPage.note': 'Usagii never saves passwords. The same switch is on the Browser page.',
  },
  ja: {
    'passwords.title': 'パスワード',
    'passwords.description':
      'Usagii に保存させずに、エージェントからパスワードを求められるようにします。',
    'passwordsPage.section.title': 'パスワード',
    'passwordsPage.ask.label': 'エージェントがパスワードを求められるようにする',
    'passwordsPage.ask.info':
      'エージェントがサインインを必要とするときに求められます。パスワードは Windows のプロンプトで入力し、エージェントには見えません。',
    'passwordsPage.note':
      'Usagii はパスワードを保存しません。同じ切り替えはブラウザーのページにもあります。',
  },
  'zh-Hans': {
    'passwords.title': '密码',
    'passwords.description': '让智能体请求密码，而 Usagii 不保存它。',
    'passwordsPage.section.title': '密码',
    'passwordsPage.ask.label': '允许智能体请求密码',
    'passwordsPage.ask.info':
      '当智能体需要登录时，它可以请求。你在 Windows 提示框中输入密码，智能体永远看不到。',
    'passwordsPage.note': 'Usagii 从不保存密码。同一个开关也在浏览器页面上。',
  },
  'zh-Hant': {
    'passwords.title': '密碼',
    'passwords.description': '讓代理程式請求密碼，而 Usagii 不儲存它。',
    'passwordsPage.section.title': '密碼',
    'passwordsPage.ask.label': '允許代理程式請求密碼',
    'passwordsPage.ask.info':
      '當代理程式需要登入時，它可以請求。你在 Windows 提示字元中輸入密碼，代理程式永遠看不到。',
    'passwordsPage.note': 'Usagii 從不儲存密碼。同一個開關也在瀏覽器頁面上。',
  },
} as const;
