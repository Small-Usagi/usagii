import type { IconManifestEntry } from './entry';
import { ENDPOINT_ICONS, LOBE_DEC_28 } from './gateway-icons';
import { HARNESS_MAKER_ICONS } from './harness-maker-icons';
import { CRUSH, JOUZU } from './upstreams';

/** Marks of harnesses that have no entry in the ACP registry; the last entries in `ICON_MANIFEST`. */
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
  {
    id: 'step-code',
    kind: 'harness',
    file: 'stepfun.svg',
    label: 'Step Code',
    tint: '#3d7bff',
    owner: 'StepFun',
    upstream: LOBE_DEC_28,
    aliases: ['stepcode'],
  },
  ...HARNESS_MAKER_ICONS,
  ...ENDPOINT_ICONS,
];
