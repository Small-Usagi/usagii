/** Terms of a single provider. */
const OWN_TERMS: Readonly<Record<string, readonly string[]>> = {
  anthropic: ['claude', 'claude api', 'claude subscription', 'claude code'],
  'claude-subscription': ['anthropic', 'anthropic subscription', 'claude code'],
  openai: ['chatgpt', 'chatgpt subscription', 'gpt', 'codex'],
  'chatgpt-subscription': ['openai', 'openai subscription', 'codex', 'gpt'],
  google: ['gemini', 'gemini api', 'gemini ai plan', 'antigravity'],
  'gemini-subscription': ['google', 'google subscription', 'gemini subscription', 'antigravity'],
  xai: ['grok', 'grok api', 'grok subscription', 'grok build'],
  'grok-subscription': ['xai', 'xai subscription', 'grok build'],
  muse: [
    'meta',
    'meta model api',
    'muse api',
    'muse spark',
    'muse wonder',
    'muse ember',
    'muse code',
  ],
  'muse-subscription': ['meta', 'meta subscription', 'muse', 'muse code', 'muse spark'],
  'github-copilot': ['copilot', 'copilot subscription', 'github'],
  'opencode-go': ['opencode', 'opencode subscription'],
  tokenharbor: ['token harbor'],
  openkodo: ['open kodo'],
  'experiential-labs': ['experiential', 'experiential labs', 'explabs', 'xplabs'],
  zai: ['z.ai', 'glm', 'zhipu', 'glm agent'],
  'zai-coding': ['z.ai', 'glm', 'zhipu', 'glm agent', 'coding plan'],
  minimax: ['minimax code', 'mcode'],
  poolside: ['pool'],
  gitlab: ['duo', 'gitlab duo'],
  bob: ['ibm', 'ibm bob', 'bob shell'],
  autohand: ['autohand code', 'fantail'],
  moonshot: ['kimi', 'kimi api', 'moonshot'],
  'kimi-coding': ['moonshot', 'kimi code', 'coding plan'],
  alibaba: ['qwen', 'dashscope', 'model studio', 'bailian', 'qwen code'],
  shisa: ['jouzu', 'shisa.ai'],
  bynara: ['bynara', 'nara router'],
  ccode: ['ccode.si'],
  deeprelay: ['deep relay'],
  unorouter: ['uno router'],
  anyrouter: ['any router'],
  deploy: ['deploy.com', 'hive', 'thehive'],
  'zdr-router': ['hello', 'hello.ai', 'hellocloud', 'hello cloud', 'zdr'],
  orcarouter: ['orca router'],
  fireworks: ['fireworks ai'],
  zhipu: ['glm', 'bigmodel', 'zhipuai', 'z.ai'],
  vercel: ['ai gateway'],
  'vercel-token-pass': ['ai gateway', 'token pass'],
  inferx: ['interx', 'infer x'],
  'xiaomi-token-plan-cn': ['mimo', 'xiaomi mimo'],
  'xiaomi-token-plan-sgp': ['mimo', 'xiaomi mimo'],
  nanogpt: ['nano gpt', 'nano-gpt'],
  zerogpu: ['zero gpu', 'hero gpu'],
  'tencent-tokenhub': ['hunyuan', 'token hub'],
  'tencent-coding-plan': ['hunyuan'],
  'tencent-token-plan': ['hunyuan', 'tokenhub'],
  fastrouter: ['fast router'],
  perplexity: ['pplx', 'sonar', 'orchestrator'],
  subq: ['subquadratic', 'sub q'],
  wafer: ['wafer.ai'],
  hyper: ['charm', 'crush', 'charmbracelet'],
  nvidia: ['nim', 'nemotron'],
  agnes: ['sapiens'],
  agentrouter: ['agent router'],
  'alibaba-cn': ['qwen', 'dashscope', 'bailian', 'model studio', 'beijing'],
  'alibaba-us': ['qwen', 'dashscope', 'model studio', 'virginia', 'united states'],
  'alibaba-hk': ['qwen', 'dashscope', 'model studio'],
  'alibaba-coding-plan': ['qwen', 'dashscope', 'model studio'],
  'alibaba-coding-plan-cn': ['qwen', 'dashscope', 'bailian'],
  coralbricks: ['coral bricks'],
  digitalocean: ['digital ocean', 'gradient'],
  longcat: ['meituan', 'long cat'],
  modal: ['modal labs'],
  neuralwatt: ['neural watt'],
  'ollama-cloud': ['ollama'],
  stepfun: ['step', 'step fun'],
  'stepfun-cn': ['step', 'step fun'],
  'stepfun-step-plan': ['step fun', 'coding plan'],
  'stepfun-step-plan-cn': ['step fun', 'coding plan'],
  huggingface: ['hugging face', 'hf', 'inference providers'],
  runware: ['run ware'],
  deepinfra: ['deep infra'],
  martllm: ['mart llm', 'cyxoio', 'uberllm'],
  jatevo: ['jtvo', 'deepseek'],
  baidu: ['qianfan', 'ernie', 'wenxin'],
  'baidu-cn': ['qianfan', 'ernie', 'wenxin'],
  routerplus: ['router plus', 'router+'],
  'open-design': ['open design', 'opendesign router', 'corouter'],
  synthetic: ['synthetic.new'],
  kilo: ['kilo code', 'kilo pass'],
  'cline-pass': ['cline', 'cline pass'],
  commandcode: ['commandcode'],
  'opencode-zen': ['opencode', 'zen'],
  xiaomi: ['mimo code', 'xiaomi mimo'],
  nous: ['nous research', 'hermes'],
  workbuddy: ['codebuddy', 'tencent', 'work buddy'],
  'workbuddy-cn': ['codebuddy', 'tencent', 'work buddy'],
  kiro: ['aws', 'amazon q'],
  devin: ['cognition', 'windsurf'],
  augment: ['auggie'],
  perch: ['perchai'],
  factory: ['droid'],
  amp: ['ampcode', 'sourcegraph'],
  qoder: ['qodercli'],
  junie: ['jetbrains'],
  'cloudflare-ai-gateway': ['cf', 'workers ai'],
  azure: ['microsoft', 'azure openai', 'foundry'],
  databricks: ['mosaic', 'dbrx'],
  bedrock: ['aws', 'amazon'],
  vertex: ['gcp', 'google cloud'],
};

/** What else people call a vendor, in the languages its users write in. Every entry of that vendor is found by them. */
const VENDOR_TERMS: readonly (readonly [ids: readonly string[], terms: readonly string[]])[] = [
  [
    ['anthropic', 'claude-subscription'],
    [
      'opus',
      'sonnet',
      'haiku',
      '克劳德',
      '克勞德',
      'クロード',
      'アンソロピック',
      '클로드',
      '앤트로픽',
      'клод',
    ],
  ],
  [
    ['openai', 'chatgpt-subscription'],
    ['sora', 'チャットgpt', 'オープンai', '챗gpt', '챗지피티', '오픈ai', 'чатгпт'],
  ],
  [
    ['google', 'gemini-subscription'],
    ['ai studio', 'gemma', '谷歌', '双子座', '雙子座', 'グーグル', 'ジェミニ', '구글', '제미나이'],
  ],
  [
    ['xai', 'grok-subscription'],
    ['x.ai', 'グロック', '그록', '马斯克', '馬斯克'],
  ],
  [
    ['muse', 'muse-subscription'],
    ['llama', 'facebook', '脸书', '臉書', 'メタ', '메타'],
  ],
  [['deepseek'], ['深度求索', '深度搜索', 'ディープシーク', '딥시크', 'дипсик']],
  [['mistral'], ['le chat', 'codestral', 'devstral', 'ミストラル', '미스트랄']],
  [['groq'], ['groqcloud', 'グロック', '그로크']],
  [['openrouter'], ['オープンルーター', '오픈라우터']],
  [
    ['ollama', 'ollama-cloud'],
    ['オラマ', '올라마'],
  ],
  [['github-copilot'], ['microsoft', '微软', '微軟', 'コパイロット', '코파일럿']],
  [
    ['zai', 'zai-coding', 'zhipu', 'zhipuai-coding-plan'],
    ['zhipu', 'glm', 'chatglm', 'z.ai', 'bigmodel', '智谱', '智譜', '清言'],
  ],
  [
    ['minimax', 'minimax-cn'],
    ['hailuo', 'xiyu', '稀宇', '海螺', 'ミニマックス', '미니맥스'],
  ],
  [
    ['moonshot', 'moonshotai-cn', 'kimi-coding', 'kimi-code-plan-cn'],
    ['kimi', 'moonshot', '月之暗面', 'ムーンショット', '문샷'],
  ],
  [
    [
      'alibaba',
      'alibaba-cn',
      'alibaba-us',
      'alibaba-hk',
      'alibaba-coding-plan',
      'alibaba-coding-plan-cn',
      'alibaba-token-plan',
      'alibaba-token-plan-cn',
    ],
    [
      'qwen',
      'tongyi',
      'aliyun',
      'bailian',
      'dashscope',
      'model studio',
      '阿里巴巴',
      '阿里云',
      '阿里雲',
      '通义千问',
      '通義千問',
      '百炼',
      '百煉',
      '灵积',
      'アリババ',
      '알리바바',
      '큐원',
    ],
  ],
  [
    [
      'tencent-tokenhub',
      'tencent-coding-plan',
      'tencent-token-plan',
      'tencent-token-plan-intl',
      'workbuddy',
      'workbuddy-cn',
    ],
    ['hunyuan', '腾讯云', '騰訊雲', '混元', 'テンセント', '텐센트'],
  ],
  [
    ['baidu', 'baidu-cn'],
    ['百度', '千帆', '文心一言', 'バイドゥ', '바이두'],
  ],
  [
    ['xiaomi', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp', 'xiaomi-token-plan-ams'],
    ['mimo', '小米', 'シャオミ', '샤오미'],
  ],
  [
    ['stepfun', 'stepfun-cn', 'stepfun-step-plan', 'stepfun-step-plan-cn'],
    ['jieyue', '阶跃星辰', '階躍星辰'],
  ],
  [['longcat'], ['meituan', '美团', '美團', '龙猫', '龍貓']],
  [
    ['volcengine', 'volcengine-coding-plan', 'byteplus'],
    [
      'doubao',
      'seed',
      'bytedance',
      'huoshan',
      '火山引擎',
      '火山方舟',
      '豆包',
      '字节跳动',
      '字節跳動',
      'バイトダンス',
      '바이트댄스',
    ],
  ],
  [
    ['siliconflow', 'siliconflow-cn'],
    ['guiji', '硅基流动', '矽基流動'],
  ],
  [['modelscope'], ['alibaba', 'moda', '魔搭', '阿里巴巴']],
  [['moark'], ['gitee', '模力方舟', '码云', '碼雲']],
  [['huawei-maas'], ['pangu', 'modelarts', '华为云', '華為雲', '盘古', 'ファーウェイ', '화웨이']],
  [['qiniu-ai'], ['qiniu cloud', '七牛云', '七牛雲']],
  [['qihang-ai'], ['启航', '啟航']],
  [['sensenova'], ['sensetime', 'shangtang', '商汤', '商湯', '日日新', 'センスタイム']],
  [['bailing'], ['ant group', 'ant ling', '百灵', '百靈', '蚂蚁集团', '螞蟻集團']],
  [['jiekou'], ['接口']],
  [['scnet-token-plan'], ['超算互联网', '超算互聯網', '国家超算', '國家超算']],
  [['kuae-cloud-coding-plan'], ['moore threads', 'mthreads', '摩尔线程', '摩爾線程', '夸娥']],
  [['ebcloud'], ['yingbo', '英博']],
  [['drun'], ['daocloud', '道客']],
  [
    ['amd', 'amd-tokenlab'],
    ['radeon', '超威'],
  ],
  [['nvidia'], ['英伟达', '英偉達', '辉达', '輝達', 'エヌビディア', '엔비디아']],
  [['azure'], ['微软', '微軟', 'マイクロソフト', '마이크로소프트', '애저']],
  [
    ['bedrock', 'kiro', 'nova'],
    ['amazon', 'aws', '亚马逊', '亞馬遜', 'アマゾン', '아마존'],
  ],
  [['vertex'], ['gemini', '谷歌', 'グーグル', '구글']],
  [['oci'], ['oracle', '甲骨文', 'オラクル', '오라클']],
  [['cloudflare-ai-gateway'], ['クラウドフレア', '클라우드플레어']],
  [['huggingface'], ['抱抱脸', '抱抱臉', 'ハギングフェイス', '허깅페이스']],
  [['perplexity'], ['パープレキシティ', '퍼플렉시티']],
  [['cerebras'], ['セレブラス', '세레브라스']],
  [['cohere'], ['command r', '코히어']],
  [['sakana'], ['サカナ', 'さかな']],
  [['upstage'], ['solar', '업스테이지']],
  [['sarvam'], ['सर्वम']],
  [['humain'], ['allam', 'هيوماين']],
  [['wandb'], ['weights & biases', 'weights and biases']],
  [['thinkingmachines'], ['tinker']],
  [['inception'], ['mercury']],
  [['verda'], ['datacrunch']],
  [['poe'], ['quora']],
  [['aiand'], ['ai and']],
];

/** Where an entry's key comes from, for the entries that are told apart by it. */
const REGION_TERMS: readonly (readonly [name: RegExp, terms: readonly string[]])[] = [
  [/\(China\)|\.cn\)|\(kimi\.com\)|^Zhipu/, ['china', '中国', '中國', '国内', '國內', '大陆']],
  [/\(Hong Kong\)/, ['香港']],
  [/\(Singapore\)/, ['新加坡']],
  [/\(US\)/, ['美国', '美國']],
  [/\(Europe\)|\(EU\)/, ['europe', '欧洲', '歐洲']],
  [/\(International\)|\(Global\)/, ['国际', '國際', '海外']],
];

const SEPARATORS = /[\s._/·-]+/g;
/** "Chat GPT", "chat-gpt" and "ＣｈａｔＧＰＴ" are all "chatgpt". */
const plain = (text: string): string =>
  text.normalize('NFKC').toLowerCase().replace(SEPARATORS, '');

const VENDOR_TERMS_BY_ID = new Map<string, string[]>();
for (const [ids, terms] of VENDOR_TERMS) {
  for (const id of ids) {
    VENDOR_TERMS_BY_ID.set(id, [...(VENDOR_TERMS_BY_ID.get(id) ?? []), ...terms.map(plain)]);
  }
}

/**
 * @primitive matchesProviderSearch
 * @invariants Finds a provider by its name, its id and what else people call it, in any of the languages above. Spaces,
 * hyphens, dots and capitals don't matter, and the words of a longer search may match different names ("qwen 国内").
 * The hidden names are never shown.
 * @consumers `ProvidersPage`, `BrowseProviders`, `ProvidersPanel`
 */
export function matchesProviderSearch(
  provider: { readonly providerId: string; readonly displayName: string },
  rawQuery: string,
): boolean {
  const { providerId, displayName } = provider;
  const terms = [
    displayName,
    providerId,
    ...(OWN_TERMS[providerId] ?? []),
    ...REGION_TERMS.flatMap(([name, words]) => (name.test(displayName) ? words : [])),
  ].map(plain);
  terms.push(...(VENDOR_TERMS_BY_ID.get(providerId) ?? []));
  const found = (query: string): boolean => terms.some((term) => term.includes(query));
  const words = rawQuery.trim().split(/\s+/).map(plain).filter(Boolean);
  if (words.length === 0) return rawQuery.trim() === '';
  // "qwen-国内" is two words as well, but the "z" of "z.ai" alone would find nearly everything.
  const parts = rawQuery.normalize('NFKC').split(SEPARATORS).filter(Boolean).map(plain);
  return (
    found(words.join('')) ||
    words.every(found) ||
    (parts.every((part) => part.length > 1) && parts.every(found))
  );
}

/** Every id the terms above are for, so a test can tell when a provider is renamed. */
export const PROVIDER_SEARCH_IDS: ReadonlySet<string> = new Set([
  ...Object.keys(OWN_TERMS),
  ...VENDOR_TERMS_BY_ID.keys(),
]);
