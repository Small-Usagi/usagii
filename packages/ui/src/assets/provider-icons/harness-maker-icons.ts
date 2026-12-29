import type { IconManifestEntry } from './entry';
import { LOBE_DEC_28, mark, sharedMark, site } from './gateway-icons';
import { ACP_REGISTRY, LOBE_ICONS } from './upstreams';

/** Marks of the last providers of `GATEWAY_PROVIDERS`, in its order: three gateways, then `HARNESS_MAKER_PROVIDERS`. */
export const HARNESS_MAKER_ICONS: readonly IconManifestEntry[] = [
  mark(
    'routerplus',
    'RouterPlus',
    '#5b7ff0',
    site('RouterPlus', 'https://routerplus.com/', 'the mark in the page header', '2026-12-29'),
  ),
  mark('open-design', 'OpenDesign', '#e6e6e6', {
    kind: 'vendor',
    name: 'OpenDesign',
    shortName: 'OpenDesign',
    repo: 'https://github.com/nexu-io/open-design',
    commit: null,
    fetchedAt: '2026-12-29',
    path: 'apps/web/public/logo.svg',
    license: 'Apache-2.0',
  }),
  mark('synthetic', 'Synthetic', '#e6e6e6', {
    kind: 'vendor',
    name: 'models.dev',
    shortName: 'models.dev',
    repo: 'https://github.com/sst/models.dev',
    commit: 'ec593eac14bb46d0c364e95b0178398b7ec53fa8',
    fetchedAt: '2026-12-29',
    path: 'providers/<name>/logo.svg',
    license: 'MIT',
    copyright: '(c) 2025 models.dev',
  }),
  sharedMark(
    'kilo',
    'Kilo Gateway (Kilo Pass)',
    '#e6e6e6',
    LOBE_ICONS,
    'Kilo Code',
    'kilocode.svg',
  ),
  sharedMark('cline-pass', 'ClinePass', '#e6e6e6', LOBE_ICONS, 'Cline', 'cline.svg'),
  sharedMark(
    'commandcode',
    'Command Code',
    '#e6e6e6',
    LOBE_ICONS,
    'CommandCode',
    'commandcode.svg',
  ),
  sharedMark('opencode-zen', 'OpenCode Zen', '#e6e6e6', LOBE_ICONS, 'SST/OpenCode', 'opencode.svg'),
  sharedMark('xiaomi', 'Xiaomi MiMo', '#e6e6e6', LOBE_ICONS, 'Xiaomi', 'xiaomimimo.svg'),
  mark('nous', 'Nous Portal', '#f59e0b', LOBE_DEC_28, 'Nous Research'),
  mark('workbuddy', 'WorkBuddy', '#6c4dff', LOBE_DEC_28, 'Tencent'),
  sharedMark(
    'workbuddy-cn',
    'WorkBuddy (China)',
    '#6c4dff',
    LOBE_DEC_28,
    'Tencent',
    'workbuddy.svg',
  ),
  sharedMark('factory', 'Factory', '#e6e6e6', ACP_REGISTRY, 'Factory', 'factory-droid.svg'),
  sharedMark('amp', 'Amp', '#f34e3f', LOBE_ICONS, 'Amp', 'amp.svg'),
  sharedMark('qoder', 'Qoder', '#2adb5c', LOBE_ICONS, 'Qoder', 'qoder.svg'),
  sharedMark('junie', 'JetBrains Junie', '#47e054', LOBE_ICONS, 'JetBrains', 'junie.svg'),
];
