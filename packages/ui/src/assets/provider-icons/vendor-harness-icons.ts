import type { IconManifestEntry } from './entry';
import { CRUSH, JOUZU } from './upstreams';

/** Marks of harnesses taken from the vendor's own repository; the last ones in `ICON_MANIFEST`. */
export const VENDOR_HARNESS_ICONS: readonly IconManifestEntry[] = [
  {
    id: 'jouzu',
    kind: 'harness',
    file: 'jouzu.svg',
    label: 'Jouzu',
    tint: '#22d3ee',
    owner: 'Shisa AI',
    upstream: JOUZU,
    aliases: ['jz'],
  },
  {
    id: 'crush',
    kind: 'harness',
    file: 'crush.svg',
    label: 'Crush',
    tint: '#ff6daa',
    owner: 'Charm',
    upstream: CRUSH,
  },
];
