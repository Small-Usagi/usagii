import type { IconManifestEntry } from './entry';
import { type IconUpstream, JOUZU } from './upstreams';

/** A vendor's own mark, redrawn as one-color SVG from the page that shows it. */
const site = (name: string, repo: string, path = 'home page mark'): IconUpstream => ({
  kind: 'vendor',
  name,
  shortName: name,
  repo,
  commit: null,
  fetchedAt: '2026-12-26',
  path,
  license: null,
});

const MODELS_DEV: IconUpstream = {
  kind: 'vendor',
  name: 'models.dev',
  shortName: 'models.dev',
  repo: 'https://github.com/sst/models.dev',
  commit: '33d60d7edc22ef911372bd635676007921c02a4b',
  path: 'providers/<name>/logo.svg',
  license: 'MIT',
  copyright: '(c) 2025 models.dev',
};

const mark = (
  id: string,
  label: string,
  tint: string,
  upstream: IconUpstream,
  owner = label,
): IconManifestEntry => ({ id, kind: 'provider', file: `${id}.svg`, label, tint, owner, upstream });

/** Marks of the gateway presets that come before the vendors with a harness of their own in `BUILTIN_PROVIDERS`. */
export const GATEWAY_PRESET_ICONS: readonly IconManifestEntry[] = [
  mark('tokenharbor', 'Token Harbor', '#e6e6e6', site('Token Harbor', 'https://tokenharbor.ai/')),
  mark(
    'openkodo',
    'OpenKodo',
    '#ffffff',
    site('OpenKodo', 'https://openkodo.ai/brand', 'openkodo-mark-dark.svg'),
  ),
  mark(
    'experiential-labs',
    'Experiential Labs',
    '#ffffff',
    site('Experiential Labs', 'https://www.experientiallabs.ai/'),
  ),
];

/** Marks of `GATEWAY_PROVIDERS`, in that order; `ICON_MANIFEST` spreads them in. */
export const GATEWAY_ICONS: readonly IconManifestEntry[] = [
  // Shisa AI's own logo is a hairline wordmark that its brand rules keep above 160 px, so its key shows Jouzu's mark.
  { ...mark('shisa', 'Shisa AI', '#22d3ee', JOUZU), file: 'jouzu.svg' },
  mark('bynara', 'NaraRouter', '#2f80ff', site('NaraRouter', 'https://router.bynara.id/')),
  mark('ccode', 'CCode', '#7c6cf5', site('CCode', 'https://ccode.si/')),
  mark('apmix', 'APMix', '#e6e6e6', site('APMix', 'https://apmix.ai/'), 'Nomvel'),
  mark('deeprelay', 'Deeprelay', '#4cc6f4', site('Deeprelay', 'https://deeprelay.ai/')),
  mark('unorouter', 'UnoRouter', '#e6e6e6', MODELS_DEV),
  mark(
    'anyrouter',
    'AnyRouter',
    '#e6e6e6',
    site('AnyRouter', 'https://anyrouter.dev/brand', 'logo mark'),
  ),
  mark('deploy', 'Deploy', '#2459ff', site('Deploy', 'https://deploy.com/'), 'Hive'),
  mark('entrim', 'Entrim', '#e6e6e6', MODELS_DEV),
];
