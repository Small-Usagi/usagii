import { render } from '@solidjs/web';
import { Channel, invoke } from '@tauri-apps/api/core';
import 'allo-font/allo.css';
import '@fontsource/jetbrains-mono/400.css';
import { createI18n, loadCatalog } from './i18n/catalog';
import { startLocale } from './i18n/saved-locale';
import { createControlPillPort } from './lib/control-pill';
import { ControlPillWindow } from './pages/ControlPillWindow';
import { installSpringTokens } from './primitives/motion/springs';
import { PrimitiveI18nProvider } from './primitives/shared';
import './styles/index.css';

/** The mode the app's own window saved last, also when it changes while this window is open. */
const MODE_KEY = 'usagii.theme.mode.v1';

function applyMode(): void {
  let mode: string | null = null;
  try {
    mode = localStorage.getItem(MODE_KEY);
  } catch {
    // Without storage it follows Windows.
  }
  if (mode !== 'light' && mode !== 'dark' && mode !== 'hc') {
    mode = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  document.documentElement.setAttribute('data-mode', mode);
}

applyMode();
window.addEventListener('storage', applyMode);
window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyMode);
window.addEventListener('contextmenu', (event) => event.preventDefault());
installSpringTokens(document.documentElement);

const root = document.getElementById('root');
if (root === null) {
  throw new Error('missing #root element');
}
const locale = startLocale();
const port = createControlPillPort(
  (cmd, args) => invoke(cmd, args),
  (onMessage) => {
    const channel = new Channel<unknown>();
    channel.onmessage = onMessage;
    return channel;
  },
);
void loadCatalog(locale).then(() => {
  const i18n = createI18n(locale);
  render(
    () => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ControlPillWindow port={port} />
      </PrimitiveI18nProvider>
    ),
    root,
  );
});
