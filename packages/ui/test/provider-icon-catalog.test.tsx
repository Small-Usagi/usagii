import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILTIN_HARNESS_MANIFESTS, BUILTIN_PROVIDERS } from '@usagii/shared';
import { PROVIDERS_WITHOUT_MARK, SAME_VENDOR } from '../src/assets/provider-icons/models-dev-icons';
import {
  getHarnessCliCommands,
  getHarnessIconSpec,
  getWslHarnessCommands,
  HARNESS_ICON_CATALOG,
  wslCommand,
} from '../src/lib/harness-icon-catalog';
import {
  getProviderIcon,
  PROVIDER_ICON_CATALOG,
  providerIconId,
} from '../src/lib/provider-icon-catalog';

const ASSET_DIR = fileURLToPath(new URL('../src/assets/provider-icons/', import.meta.url));
const PROVENANCE_PATH = `${ASSET_DIR}PROVENANCE.md`;

const UNSAFE_PATTERNS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: 'script element', pattern: /<script/i },
  { name: 'event-handler attribute', pattern: /\son[a-z]+\s*=/i },
  {
    name: 'external reference',
    pattern: /(?:href|src)\s*=\s*["']?\s*(?:https?:|\/\/)|url\(\s*["']?(?:https?:|\/\/)/i,
  },
  { name: 'entity declaration', pattern: /<!ENTITY/i },
];

describe('provider icon catalog', () => {
  test('covers every built-in provider from the shared catalog', () => {
    const ids = BUILTIN_PROVIDERS.map((p) => p.providerId).filter(
      (id) => !PROVIDERS_WITHOUT_MARK.has(id),
    );
    expect(Object.keys(PROVIDER_ICON_CATALOG).sort()).toEqual(ids.sort());
  });

  test('maps Google, Vertex and subscription built-ins to their vendor marks, other ids by name', () => {
    expect(PROVIDER_ICON_CATALOG.google?.assetPath).toBe('gemini.svg');
    expect(PROVIDER_ICON_CATALOG.vertex?.assetPath).toBe('vertexai.svg');
    expect(PROVIDER_ICON_CATALOG['claude-subscription']?.assetPath).toBe('claude.svg');
    expect(PROVIDER_ICON_CATALOG['chatgpt-subscription']?.assetPath).toBe('openai.svg');
    expect(PROVIDER_ICON_CATALOG['gemini-subscription']?.assetPath).toBe('gemini.svg');
    expect(PROVIDER_ICON_CATALOG['grok-subscription']?.assetPath).toBe('grok.svg');
    expect(PROVIDER_ICON_CATALOG.muse?.assetPath).toBe('muse-code.svg');
    expect(PROVIDER_ICON_CATALOG['muse-subscription']?.assetPath).toBe('muse-code.svg');
    expect(PROVIDER_ICON_CATALOG['github-copilot']?.assetPath).toBe('githubcopilot.svg');
    expect(PROVIDER_ICON_CATALOG['opencode-go']?.assetPath).toBe('opencode.svg');
    const mapped = new Set([
      'google',
      'vertex',
      'claude-subscription',
      'chatgpt-subscription',
      'gemini-subscription',
      'grok-subscription',
      'muse',
      'muse-subscription',
      'github-copilot',
      'opencode-go',
      // These share the mark of the vendor's own harness.
      'zai',
      'zai-coding',
      'minimax',
      'gitlab',
      'moonshot',
      'kimi-coding',
      'alibaba',
      'shisa',
      'kilo',
      'cline-pass',
      'opencode-zen',
      'xiaomi',
      'workbuddy-cn',
      'factory',
      'augment',
      'vercel-token-pass',
      'xiaomi-token-plan-cn',
      'xiaomi-token-plan-sgp',
      'tencent-coding-plan',
      'tencent-token-plan',
      'alibaba-cn',
      'alibaba-us',
      'alibaba-hk',
      'alibaba-coding-plan',
      'alibaba-coding-plan-cn',
      'ollama-cloud',
      'stepfun-cn',
      'stepfun-step-plan',
      'stepfun-step-plan-cn',
      'baidu-cn',
      ...Object.keys(SAME_VENDOR),
      ...PROVIDERS_WITHOUT_MARK,
    ]);
    expect(PROVIDER_ICON_CATALOG.shisa?.assetPath).toBe('jouzu.svg');
    expect(PROVIDER_ICON_CATALOG['vercel-token-pass']?.assetPath).toBe('vercel.svg');
    expect(PROVIDER_ICON_CATALOG['xiaomi-token-plan-cn']?.assetPath).toBe('xiaomimimo.svg');
    expect(PROVIDER_ICON_CATALOG['xiaomi-token-plan-sgp']?.assetPath).toBe('xiaomimimo.svg');
    expect(PROVIDER_ICON_CATALOG['tencent-coding-plan']?.assetPath).toBe('tencentcloud.svg');
    expect(PROVIDER_ICON_CATALOG['tencent-token-plan']?.assetPath).toBe('tencent-tokenhub.svg');
    expect(PROVIDER_ICON_CATALOG['alibaba-coding-plan-cn']?.assetPath).toBe('qwen.svg');
    expect(PROVIDER_ICON_CATALOG['ollama-cloud']?.assetPath).toBe('ollama.svg');
    expect(PROVIDER_ICON_CATALOG['stepfun-step-plan']?.assetPath).toBe('stepfun.svg');
    expect(PROVIDER_ICON_CATALOG['baidu-cn']?.assetPath).toBe('baidu.svg');
    expect(PROVIDER_ICON_CATALOG['moonshotai-cn']?.assetPath).toBe('kimi.svg');
    for (const { providerId } of BUILTIN_PROVIDERS) {
      if (mapped.has(providerId)) continue;
      expect(PROVIDER_ICON_CATALOG[providerId]?.assetPath).toBe(`${providerId}.svg`);
    }
  });

  test('a custom endpoint shows the mark of a service it is at, and only that one', () => {
    const at = (baseUrl: string, providerId = 'custom:mine') =>
      providerIconId({ providerId, baseUrl });
    expect(at('https://agent-router.net/aggregate/openai/v1')).toBe('agent-router.net');
    expect(at('https://api.agent-router.net/v1')).toBe('agent-router.net');
    expect(getProviderIcon('agent-router.net')?.assetPath).toBe('agent-router-net.svg');
    for (const other of [
      'https://not-agent-router.net/v1',
      'https://agentrouter.org/v1',
      'nonsense',
    ]) {
      expect(at(other)).toBe('custom:mine');
    }
    expect(at('https://agent-router.net/v1', 'openai')).toBe('openai');
    expect(getProviderIcon('custom:mine')).toBeNull();
  });

  test('every entry names an asset file that exists, has a provenance row and a tint', () => {
    const provenance = readFileSync(PROVENANCE_PATH, 'utf8');
    for (const [id, entry] of Object.entries(PROVIDER_ICON_CATALOG)) {
      expect(existsSync(`${ASSET_DIR}${entry.assetPath}`)).toBe(true);
      expect(provenance).toContain(entry.assetPath);
      expect(entry.tint, `${id} tint`).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  test('getProviderIcon returns the catalog entry for a built-in id', () => {
    expect(getProviderIcon('anthropic')).toEqual(PROVIDER_ICON_CATALOG.anthropic ?? null);
  });

  test('getProviderIcon returns null for an unknown id, never another vendor mark', () => {
    expect(getProviderIcon('unknown-vendor')).toBeNull();
    expect(getProviderIcon('')).toBeNull();
    expect(getProviderIcon('constructor')).toBeNull();
    expect(getProviderIcon('toString')).toBeNull();
  });

  test('no asset contains a script, an event-handler attribute or an external reference', () => {
    for (const entry of Object.values(PROVIDER_ICON_CATALOG)) {
      const svg = readFileSync(`${ASSET_DIR}${entry.assetPath}`, 'utf8');
      for (const { name, pattern } of UNSAFE_PATTERNS) {
        expect(pattern.test(svg), `${entry.assetPath} contains ${name}`).toBe(false);
      }
    }
  });
});

describe('harness icon & CLI login catalog', () => {
  test('every built-in harness manifest resolves to its own verified vendor SVG file and provenance row', () => {
    const provenance = readFileSync(PROVENANCE_PATH, 'utf8');
    const manifestIds = BUILTIN_HARNESS_MANIFESTS.map((m) => m.harnessId);
    expect(Object.keys(HARNESS_ICON_CATALOG).sort()).toEqual([...manifestIds].sort());

    for (const { harnessId } of BUILTIN_HARNESS_MANIFESTS) {
      const spec = getHarnessIconSpec(harnessId);
      expect(spec.assetPath, `${harnessId} missing assetPath`).toBeDefined();
      const assetPath = spec.assetPath ?? '';
      expect(existsSync(`${ASSET_DIR}${assetPath}`), `${assetPath} missing`).toBe(true);
      expect(provenance).toContain(assetPath);
      expect(spec.tint, `${harnessId} tint`).toMatch(/^#[0-9a-f]{6}$/i);

      const svg = readFileSync(`${ASSET_DIR}${assetPath}`, 'utf8');
      for (const { name, pattern } of UNSAFE_PATTERNS) {
        expect(pattern.test(svg), `${assetPath} contains ${name}`).toBe(false);
      }
    }
  });

  test('short composer aliases and OpenRouter resolve to real vendor SVGs and official CLI login commands', () => {
    expect(getHarnessIconSpec('claude').assetPath).toBe('claudecode.svg');
    expect(getHarnessIconSpec('gemini').assetPath).toBe('geminicli.svg');
    expect(getHarnessIconSpec('cursor').assetPath).toBe('cursor.svg');
    expect(getHarnessIconSpec('copilot').assetPath).toBe('githubcopilot.svg');
    expect(getHarnessIconSpec('omp').assetPath).toBe('oh-my-pi.svg');
    expect(getHarnessIconSpec('opencode').assetPath).toBe('opencode.svg');
    expect(getHarnessIconSpec('pi').assetPath).toBe('pi.svg');
    expect(getHarnessIconSpec('openrouter').assetPath).toBe('openrouter.svg');

    expect(getHarnessCliCommands('claude-code').connect).toBe('claude auth login');
    expect(getHarnessCliCommands('codex').connect).toBe('codex login');
    expect(getHarnessCliCommands('opencode').connect).toBe('opencode auth login');
    expect(getHarnessCliCommands('copilot-cli').connect).toBe('copilot login');
    expect(getHarnessCliCommands('pi').connect).toBe('pi');
    expect(getHarnessCliCommands('autohand').connect).toBe('autohand --login');
    // Set up with a provider's key, so there is nothing to sign in to.
    expect(getHarnessCliCommands('crow-cli').connect).toBeUndefined();
    // Bare, these two start an ACP server that waits forever.
    expect(getHarnessCliCommands('glm-acp-agent').connect).toBeUndefined();
    expect(getHarnessCliCommands('deepagents').connect).toBeUndefined();

    // Typed into whatever shell the user has, so nothing in it may mean something to one of them.
    for (const command of Object.values(getHarnessCliCommands('kiro-cli'))) {
      expect(command).toMatch(/^powershell -NoProfile -Command "[^"$`]+"$/);
    }
    expect(getWslHarnessCommands('kiro-cli')).toEqual({
      install: 'curl -fsSL https://cli.kiro.dev/install | bash',
      connect: 'kiro-cli login',
      disconnect: 'kiro-cli logout',
    });
    // Adapter installs also install the vendor CLI their Connect command runs.
    expect(getHarnessCliCommands('claude-code').install?.split(' ')).toContain(
      '@anthropic-ai/claude-code',
    );
    expect(getHarnessCliCommands('codex').install?.split(' ')).toContain('@openai/codex');
    expect(getHarnessCliCommands('pi').install?.split(' ')).toContain(
      '@earendil-works/pi-coding-agent',
    );
  });

  test('wslCommand safely quotes commandDir, exports PATH across pipelines, and falls back when SHELL is unset', () => {
    expect(wslCommand('fx login')).toBe(`"\${SHELL:-/bin/sh}" -lic 'fx login'`);
    expect(wslCommand('curl -fsSL https://fx.sh/setup.sh | bash', '/home/a"b$(id)/.bin')).toBe(
      `"\${SHELL:-/bin/sh}" -lic 'export PATH='\\''/home/a"b$(id)/.bin'\\'':"$PATH"; curl -fsSL https://fx.sh/setup.sh | bash'`,
    );
  });
});
