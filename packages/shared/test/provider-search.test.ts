import { expect, test } from 'bun:test';
import { BUILTIN_PROVIDERS, matchesProviderSearch, PROVIDER_SEARCH_IDS } from '../src';

const find = (query: string): string[] =>
  BUILTIN_PROVIDERS.filter((provider) => matchesProviderSearch(provider, query)).map(
    (provider) => provider.providerId,
  );

test('a provider comes up under what people call it, in their language', () => {
  const expected: Readonly<Record<string, string>> = {
    claude: 'anthropic',
    克劳德: 'anthropic',
    クロード: 'anthropic',
    chatgpt: 'openai',
    'Chat GPT': 'openai',
    gpt: 'openai',
    ＣｈａｔＧＰＴ: 'openai',
    챗GPT: 'openai',
    gemini: 'google',
    谷歌: 'google',
    grok: 'xai',
    'x.ai': 'xai',
    'deep seek': 'deepseek',
    深度求索: 'deepseek',
    通义千问: 'alibaba',
    通義千問: 'alibaba',
    阿里: 'alibaba-cn',
    百炼: 'alibaba-token-plan-cn',
    智谱: 'zhipu',
    智譜: 'zai',
    'z ai': 'zai',
    月之暗面: 'moonshot',
    kimi: 'moonshotai-cn',
    腾讯: 'tencent-tokenhub',
    混元: 'tencent-token-plan-intl',
    百度: 'baidu',
    文心: 'baidu-cn',
    小米: 'xiaomi',
    阶跃: 'stepfun',
    豆包: 'volcengine',
    字节: 'byteplus',
    火山: 'volcengine-coding-plan',
    硅基流动: 'siliconflow',
    海螺: 'minimax',
    华为: 'huawei-maas',
    魔搭: 'modelscope',
    商汤: 'sensenova',
    美团: 'longcat',
    英伟达: 'nvidia',
    微软: 'azure',
  };
  for (const [query, id] of Object.entries(expected)) expect(find(query), query).toContain(id);
});

test('a search brings up that vendor and leaves the others out', () => {
  expect(find('月之暗面')).toEqual([
    'moonshot',
    'kimi-coding',
    'kimi-code-plan-cn',
    'moonshotai-cn',
  ]);
  for (const query of ['qwen 国内', 'qwen-国内', 'Qwen.国内']) {
    expect(find(query), query).toEqual([
      'alibaba-cn',
      'alibaba-coding-plan-cn',
      'alibaba-token-plan-cn',
    ]);
  }
  expect(find('z.ai').length).toBeLessThan(10);
  expect(find('没有这个')).toEqual([]);
  expect(find('-')).toEqual([]);
  expect(find('  ')).toHaveLength(BUILTIN_PROVIDERS.length);
});

test('every hidden name belongs to a provider that exists', () => {
  const ids = new Set(BUILTIN_PROVIDERS.map((provider) => provider.providerId));
  expect([...PROVIDER_SEARCH_IDS].filter((id) => !ids.has(id))).toEqual([]);
});
