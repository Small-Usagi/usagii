import type { IconManifestEntry } from './entry';
import { type IconUpstream, JOUZU, LOBE_ICONS } from './upstreams';

/** A vendor's own mark, redrawn as one-color SVG from the page that shows it. */
export const site = (
  name: string,
  repo: string,
  path = 'home page mark',
  fetchedAt = '2026-12-26',
): IconUpstream => ({
  kind: 'vendor',
  name,
  shortName: name,
  repo,
  commit: null,
  fetchedAt,
  path,
  license: null,
});

export const MODELS_DEV: IconUpstream = {
  kind: 'vendor',
  name: 'models.dev',
  shortName: 'models.dev',
  repo: 'https://github.com/sst/models.dev',
  commit: '33d60d7edc22ef911372bd635676007921c02a4b',
  path: 'providers/<name>/logo.svg',
  license: 'MIT',
  copyright: '(c) 2025 models.dev',
};

/** Later fetches of the same two repositories. */
const MODELS_DEV_DEC_28: IconUpstream = {
  ...MODELS_DEV,
  commit: 'ce0c0b67b5b24b4bcc6135172adbc001757dcafa',
  fetchedAt: '2026-12-28',
};
export const LOBE_DEC_28: IconUpstream = {
  ...LOBE_ICONS,
  commit: 'c71762f85b4eb965f369de91a1063cd5cebbd623',
  fetchedAt: '2026-12-28',
};

const HEROGPU: IconUpstream = {
  kind: 'vendor',
  name: 'Herogpu',
  shortName: 'Herogpu',
  repo: 'https://github.com/zerogpu/docs',
  commit: 'd64925a2b33346ccd003e3e061c83fcaeb5570f9',
  path: 'assets/favicon.svg',
  license: 'MIT',
  copyright: '(c) 2026 ZeroGPU',
};

export const mark = (
  id: string,
  label: string,
  tint: string,
  upstream: IconUpstream,
  owner = label,
): IconManifestEntry => ({ id, kind: 'provider', file: `${id}.svg`, label, tint, owner, upstream });

/** A provider that shows another entry's file. */
export const sharedMark = (
  id: string,
  label: string,
  tint: string,
  upstream: IconUpstream,
  owner: string,
  file: string,
): IconManifestEntry => ({ ...mark(id, label, tint, upstream, owner), file });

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
  mark(
    'zdr-router',
    'ZDR Router',
    '#e6e6e6',
    site('HelloCloud', 'https://router.hello.ai/', 'the H of the header logo', '2026-12-28'),
    'HelloCloud',
  ),
  mark(
    'orcarouter',
    'OrcaRouter',
    '#2f80ff',
    site('OrcaRouter', 'https://www.orcarouter.ai/', 'home page mark', '2026-12-28'),
  ),
  mark('fireworks', 'Fireworks AI', '#8b5cf6', LOBE_ICONS),
  mark('zhipu', 'Zhipu AI', '#3859ff', LOBE_ICONS),
  mark('vercel', 'Vercel AI Gateway', '#e6e6e6', LOBE_ICONS, 'Vercel'),
  {
    ...mark('vercel-token-pass', 'Vercel Token Pass', '#e6e6e6', LOBE_ICONS, 'Vercel'),
    file: 'vercel.svg',
  },
  mark('inferx', 'InferX', '#e6e6e6', MODELS_DEV),
  {
    ...mark('xiaomi-token-plan-cn', 'Xiaomi Token Plan (China)', '#ff6900', LOBE_ICONS, 'Xiaomi'),
    file: 'xiaomimimo.svg',
  },
  {
    ...mark(
      'xiaomi-token-plan-sgp',
      'Xiaomi Token Plan (Singapore)',
      '#ff6900',
      LOBE_ICONS,
      'Xiaomi',
    ),
    file: 'xiaomimimo.svg',
  },
  mark('nanogpt', 'NanoGPT', '#e6e6e6', MODELS_DEV),
  mark('zerogpu', 'Herogpu (ZeroGPU)', '#e34b2a', HEROGPU, 'Herogpu'),
  mark('tencent-tokenhub', 'Tencent TokenHub', '#0a84ff', MODELS_DEV, 'Tencent'),
  {
    ...mark('tencent-coding-plan', 'Tencent Coding Plan (China)', '#0a84ff', LOBE_ICONS, 'Tencent'),
    file: 'tencentcloud.svg',
  },
  {
    ...mark('tencent-token-plan', 'Tencent Token Plan', '#0a84ff', MODELS_DEV, 'Tencent'),
    file: 'tencent-tokenhub.svg',
  },
  mark('fastrouter', 'FastRouter', '#e6e6e6', MODELS_DEV),
  mark('perplexity', 'Perplexity', '#22b8cd', LOBE_ICONS),
  mark('subq', 'SubQ', '#e6e6e6', MODELS_DEV, 'Subquadratic'),
  mark('wafer', 'Wafer', '#e6e6e6', LOBE_ICONS),
  // The H of the word mark; the whole word can't be read at this size.
  mark('hyper', 'Charm Hyper', '#ff60ff', MODELS_DEV, 'Charm'),
  mark('nvidia', 'NVIDIA', '#76b900', LOBE_DEC_28),
  mark('agnes', 'Agnes AI', '#e6e6e6', LOBE_DEC_28),
  mark('agentrouter', 'AgentRouter', '#e6e6e6', MODELS_DEV_DEC_28),
  sharedMark(
    'alibaba-cn',
    'Alibaba Qwen (China)',
    '#615ced',
    LOBE_ICONS,
    'Alibaba Qwen',
    'qwen.svg',
  ),
  sharedMark('alibaba-us', 'Alibaba Qwen (US)', '#615ced', LOBE_ICONS, 'Alibaba Qwen', 'qwen.svg'),
  sharedMark(
    'alibaba-hk',
    'Alibaba Qwen (Hong Kong)',
    '#615ced',
    LOBE_ICONS,
    'Alibaba Qwen',
    'qwen.svg',
  ),
  sharedMark(
    'alibaba-coding-plan',
    'Alibaba Coding Plan',
    '#615ced',
    LOBE_ICONS,
    'Alibaba Qwen',
    'qwen.svg',
  ),
  sharedMark(
    'alibaba-coding-plan-cn',
    'Alibaba Coding Plan (China)',
    '#615ced',
    LOBE_ICONS,
    'Alibaba Qwen',
    'qwen.svg',
  ),
  mark('coralbricks', 'CoralBricks', '#ff7f6b', MODELS_DEV_DEC_28),
  mark('digitalocean', 'DigitalOcean', '#0080ff', LOBE_DEC_28),
  mark('longcat', 'LongCat', '#29e154', LOBE_DEC_28, 'Meituan'),
  mark('modal', 'Modal', '#7fee64', MODELS_DEV_DEC_28),
  mark('neuralwatt', 'Neuralwatt', '#e6e6e6', MODELS_DEV_DEC_28),
  sharedMark('ollama-cloud', 'Ollama Cloud', '#e6e6e6', LOBE_ICONS, 'Ollama', 'ollama.svg'),
  mark('stepfun', 'StepFun', '#3d7bff', LOBE_DEC_28, 'StepFun'),
  sharedMark('stepfun-cn', 'StepFun (China)', '#3d7bff', LOBE_DEC_28, 'StepFun', 'stepfun.svg'),
  sharedMark(
    'stepfun-step-plan',
    'StepFun Step Plan',
    '#3d7bff',
    LOBE_DEC_28,
    'StepFun',
    'stepfun.svg',
  ),
  sharedMark(
    'stepfun-step-plan-cn',
    'StepFun Step Plan (China)',
    '#3d7bff',
    LOBE_DEC_28,
    'StepFun',
    'stepfun.svg',
  ),
  mark('huggingface', 'Hugging Face', '#ffd21e', LOBE_DEC_28),
  mark(
    'runware',
    'Runware',
    '#b0ff9d',
    site('Runware', 'https://runware.ai/about', 'the mark in the page footer', '2026-12-28'),
  ),
  mark('deepinfra', 'DeepInfra', '#5b7cfa', LOBE_DEC_28),
  mark(
    'martllm',
    'MartLLM',
    '#e51d2e',
    site('MartLLM', 'https://cyxoio.com/', 'the mark in the page header', '2026-12-28'),
  ),
  mark(
    'jatevo',
    'Jatevo',
    '#e6e6e6',
    site('Jatevo', 'https://jatevo.ai/', 'the mark in the header of its guides', '2026-12-29'),
  ),
  mark('baidu', 'Baidu Qianfan', '#5468ff', LOBE_DEC_28, 'Baidu'),
  sharedMark('baidu-cn', 'Baidu Qianfan (China)', '#5468ff', LOBE_DEC_28, 'Baidu', 'baidu.svg'),
  // The first three `CLOUD_PROVIDERS`; Bedrock and Vertex come next in the manifest.
  mark('cloudflare-ai-gateway', 'Cloudflare AI Gateway', '#f38020', LOBE_DEC_28, 'Cloudflare'),
  mark('azure', 'Azure', '#0078d4', LOBE_ICONS, 'Microsoft'),
  mark('databricks', 'Databricks', '#ff3621', MODELS_DEV),
];

/** Services that Usagii doesn't list, for users who add them as a custom endpoint. The id is the address's host. */
export const ENDPOINT_ICONS: readonly IconManifestEntry[] = [
  {
    id: 'agent-router.net',
    kind: 'endpoint',
    file: 'agent-router-net.svg',
    label: 'Agent Router',
    tint: '#3b82f6',
    owner: 'Agent Router',
    upstream: site(
      'Agent Router',
      'https://agent-router.net/',
      'the mark in the page header',
      '2026-12-28',
    ),
  },
];
