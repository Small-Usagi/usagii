import { MODELS_DEV_PROVIDERS } from '@usagii/shared';
import type { IconManifestEntry } from './entry';
import { MODELS_DEV, mark, sharedMark } from './gateway-icons';
import { ACP_REGISTRY, type IconUpstream, LOBE_ICONS } from './upstreams';

const MODELS_DEV_DEC_30: IconUpstream = {
  ...MODELS_DEV,
  repo: 'https://github.com/anomalyco/models.dev',
  commit: 'eaed7940909758be5791208156b1dfc5e9040255',
  fetchedAt: '2026-12-30',
};
const PLAIN = '#e6e6e6';

type SharedMark = readonly [tint: string, upstream: IconUpstream, owner: string, file: string];

/** Another address or plan of a vendor whose mark is there already. */
export const SAME_VENDOR: Readonly<Record<string, SharedMark>> = {
  'alibaba-token-plan': ['#615ced', LOBE_ICONS, 'Alibaba Qwen', 'qwen.svg'],
  'alibaba-token-plan-cn': ['#615ced', LOBE_ICONS, 'Alibaba Qwen', 'qwen.svg'],
  'amd-tokenlab': [PLAIN, MODELS_DEV_DEC_30, 'AMD', 'amd.svg'],
  'kimi-code-plan-cn': [PLAIN, LOBE_ICONS, 'Moonshot AI', 'kimi.svg'],
  'minimax-cn': ['#f23f5d', ACP_REGISTRY, 'MiniMax', 'minimax-code.svg'],
  'moonshotai-cn': [PLAIN, LOBE_ICONS, 'Moonshot AI', 'kimi.svg'],
  'munito-eu': [PLAIN, MODELS_DEV_DEC_30, 'Munito AI', 'munito.svg'],
  'siliconflow-cn': [PLAIN, MODELS_DEV_DEC_30, 'SiliconFlow', 'siliconflow.svg'],
  'tencent-token-plan-intl': ['#0a84ff', MODELS_DEV, 'Tencent', 'tencent-tokenhub.svg'],
  'volcengine-coding-plan': [PLAIN, MODELS_DEV_DEC_30, 'Volcengine Ark', 'volcengine.svg'],
  'xiaomi-token-plan-ams': ['#ff6900', LOBE_ICONS, 'Xiaomi', 'xiaomimimo.svg'],
  'zhipuai-coding-plan': ['#3859ff', LOBE_ICONS, 'Zhipu AI', 'zhipu.svg'],
};

/** models.dev has only a picture made of pixels for the first, and another vendor's mark for the second. */
export const PROVIDERS_WITHOUT_MARK: ReadonlySet<string> = new Set([
  'hpc-ai',
  'kuae-cloud-coding-plan',
]);

/** Marks of `MODELS_DEV_PROVIDERS`, in that order. */
export const MODELS_DEV_ICONS: readonly IconManifestEntry[] = MODELS_DEV_PROVIDERS.filter(
  ([id]) => !PROVIDERS_WITHOUT_MARK.has(id),
).map(([id, name]) => {
  const same = SAME_VENDOR[id];
  if (!same) return mark(id, name, PLAIN, MODELS_DEV_DEC_30);
  const [tint, upstream, owner, file] = same;
  return sharedMark(id, name, tint, upstream, owner, file);
});
