/**
 * State for the Model providers mock. The catalogue (names, addresses, which vendor pairs a subscription with an API
 * key, which harness may carry a subscription) is the real `BUILTIN_PROVIDERS` data; connections, models, installs and
 * checks are faked with timers. A key containing "bad" is rejected. Seed with `&providers=none`.
 */
import {
  allowedHarnessesForSubscription,
  BUILTIN_PROVIDERS,
  isDualAuthProvider,
  type ModelModality,
  type ProviderApiStyle,
  type ProviderRecord,
  unifiedApiPeerId,
  unifiedOAuthPeerId,
} from '@usagii/shared';
import { createStore, onCleanup } from 'solid-js';
import { MOCK_PARAMS } from './mock-state';

export type SubscriptionState =
  | 'not_installed'
  | 'installing'
  | 'signed_out'
  | 'signing_in'
  | 'signed_in';

export type CheckState = 'idle' | 'checking' | 'ok' | 'rejected';

export interface MockModel {
  modelId: string;
  name: string;
  on: boolean;
  contextWindow: number | null;
  maxOutput: number | null;
  reasoning: string[];
  reads: ModelModality[];
  creates: ModelModality[];
  tools: boolean;
  /** Made for creating images rather than chatting. */
  imageModel: boolean;
  /** Typed in by the user, so it can be removed and survives a refresh. */
  manual?: boolean;
}

export interface MockSubscription {
  /** The vendor's own harness; the first sign-in happens there. */
  harnessId: string;
  state: SubscriptionState;
  /** Every harness the vendor lets this plan run in, installed or not. */
  allowed: readonly string[];
  /** Installed ones the user gave it to. */
  harnesses: string[];
  /** Harnesses that have been signed in once, so picking them again is instant. */
  known: string[];
  /** Waiting for a sign-in in the terminal. */
  connecting: string[];
}

export interface MockProvider {
  id: string;
  /** The vendor behind it. Several accounts with one vendor share this and differ in `id`. */
  vendorId: string;
  /** Nickname; starts as the vendor's name. */
  name: string;
  kind: 'builtin' | 'custom' | 'local';
  /** In the user's list. Built-ins join it once they are connected. */
  added: boolean;
  /** A duplicate that was never connected; it turns on once it is. */
  fresh: boolean;
  on: boolean;
  subscription: MockSubscription | null;
  acceptsKey: boolean;
  hasKey: boolean;
  check: CheckState;
  baseUrl: string;
  apiStyle: ProviderApiStyle;
  modelsPath: string;
  /** Harnesses that may use the API key (or the endpoint). The subscription keeps its own list. */
  harnesses: string[];
  models: MockModel[];
  loadingModels: boolean;
}

export interface MockHarness {
  readonly id: string;
  readonly name: string;
  /** API formats it can send to; empty when it only runs its own subscription. */
  readonly styles: readonly ProviderApiStyle[];
}

export const HARNESSES: readonly MockHarness[] = [
  { id: 'claude-code', name: 'Claude Code', styles: ['anthropic'] },
  { id: 'codex', name: 'Codex', styles: ['openai'] },
  { id: 'opencode', name: 'OpenCode', styles: ['openai', 'anthropic'] },
  { id: 'antigravity', name: 'Antigravity', styles: [] },
  { id: 'hermes', name: 'Hermes', styles: [] },
];

/**
 * Where each vendor officially lets its plan run besides its own harness (checked December 2026). The app's
 * `SUBSCRIPTION_ALLOWED_HARNESSES` still ties every plan to one harness, so the engine has to learn this list too.
 * - ChatGPT: OpenAI's "Sign in with ChatGPT" partners, https://learn.chatgpt.com/docs/sign-in-with-chatgpt
 * - Gemini: Google AI Ultra pilot, announced to run until 9 January 2027,
 *   https://blog.google/innovation-and-ai/technology/developers-tools/google-ai-ultra-eligible-coding-agents/
 * - Copilot: https://github.blog/changelog/2026-01-16-github-copilot-now-supports-opencode/
 */
const PARTNER_HARNESSES: Readonly<Record<string, readonly string[]>> = {
  'chatgpt-subscription': ['opencode', 'hermes', 'pi', 'amp', 'devin', 'kilo'],
  'gemini-subscription': ['opencode', 'hermes', 'pi', 'amp', 'oh-my-pi'],
  'github-copilot': ['opencode'],
};

const MISSING_HARNESS_NAMES: Readonly<Record<string, string>> = {
  'grok-build': 'Grok Build',
  'copilot-cli': 'Copilot CLI',
  pi: 'Pi',
  amp: 'Amp',
  devin: 'Devin',
  kilo: 'Kilo',
  'oh-my-pi': 'Oh My Pi',
};

export const harnessName = (id: string): string =>
  HARNESSES.find((harness) => harness.id === id)?.name ?? MISSING_HARNESS_NAMES[id] ?? id;

export const model = (
  modelId: string,
  name: string,
  contextWindow: number | null,
  extra: Partial<MockModel> = {},
): MockModel => ({
  modelId,
  name,
  on: true,
  contextWindow,
  maxOutput: null,
  reasoning: [],
  reads: ['text', 'image'],
  creates: ['text'],
  tools: true,
  imageModel: false,
  ...extra,
});

/** Stand-in lists; the real page asks the provider or its harness. */
const MODELS: Readonly<Record<string, () => MockModel[]>> = {
  anthropic: () => [
    model('claude-opus', 'Claude Opus', 1_000_000, { reasoning: ['low', 'medium', 'high'] }),
    model('claude-sonnet', 'Claude Sonnet', 1_000_000, { reasoning: ['low', 'medium', 'high'] }),
    model('claude-haiku', 'Claude Haiku', 200_000),
    model('claude-legacy', 'Claude Legacy', 200_000, { on: false }),
  ],
  openai: () => [
    model('gpt-large', 'GPT Large', 400_000, { reasoning: ['low', 'medium', 'high'] }),
    model('gpt-codex', 'GPT Codex', 400_000, { reasoning: ['low', 'medium', 'high'] }),
    model('gpt-mini', 'GPT Mini', 128_000),
    model('gpt-image', 'GPT Image', null, {
      on: false,
      creates: ['image'],
      tools: false,
      imageModel: true,
    }),
  ],
  google: () => [
    model('gemini-pro', 'Gemini Pro', 1_000_000),
    model('gemini-flash', 'Gemini Flash', 1_000_000),
  ],
  openrouter: () =>
    [
      ['anthropic/claude-sonnet', 'Claude Sonnet', 1_000_000],
      ['openai/gpt-large', 'GPT Large', 400_000],
      ['google/gemini-pro', 'Gemini Pro', 1_000_000],
      ['deepseek/deepseek-chat', 'DeepSeek Chat', 128_000],
      ['deepseek/deepseek-reasoner', 'DeepSeek Reasoner', 128_000],
      ['qwen/qwen-coder', 'Qwen Coder', 256_000],
      ['qwen/qwen-max', 'Qwen Max', 256_000],
      ['moonshotai/kimi', 'Kimi', 256_000],
      ['z-ai/glm', 'GLM', 200_000],
      ['mistralai/mistral-large', 'Mistral Large', 128_000],
      ['mistralai/codestral', 'Codestral', 256_000],
      ['meta-llama/llama', 'Llama', 128_000],
      ['x-ai/grok', 'Grok', 256_000],
      ['minimax/minimax', 'MiniMax', 200_000],
    ].map(([id, name, context], index) =>
      model(id as string, name as string, context as number, { on: index < 6 }),
    ),
  ollama: () => [
    model('qwen-coder:30b', 'Qwen Coder 30B', 256_000, { reads: ['text'] }),
    model('gemma:12b', 'Gemma 12B', 128_000),
  ],
};

const fallbackModels = (id: string): MockModel[] => [
  model(`${id}-large`, 'Large', 200_000),
  model(`${id}-small`, 'Small', 128_000),
];

const cleanName = (record: ProviderRecord): string =>
  record.displayName.replace(/( API| \(Local\))$/, '');

export const vendorName = (vendorId: string): string => {
  const record = BUILTIN_PROVIDERS.find((entry) => entry.providerId === vendorId);
  return record ? cleanName(record) : vendorId;
};

function fromCatalogue(record: ProviderRecord): MockProvider {
  const peer = unifiedOAuthPeerId(record.providerId);
  const subscriptionId =
    peer ?? (record.accessMode === 'subscription' ? record.providerId : undefined);
  const harnessId = subscriptionId ? allowedHarnessesForSubscription(subscriptionId)[0] : undefined;
  const local = record.accessMode === 'local';
  return {
    id: record.providerId,
    vendorId: record.providerId,
    name: cleanName(record),
    kind: local ? 'local' : 'builtin',
    added: false,
    fresh: false,
    on: false,
    subscription: harnessId
      ? {
          harnessId,
          state: HARNESSES.some((harness) => harness.id === harnessId)
            ? 'signed_out'
            : 'not_installed',
          allowed: [harnessId, ...(PARTNER_HARNESSES[subscriptionId ?? ''] ?? [])],
          harnesses: [harnessId],
          known: [harnessId],
          connecting: [],
        }
      : null,
    acceptsKey: record.accessMode === 'api_key' || isDualAuthProvider(record.providerId),
    hasKey: false,
    check: 'idle',
    baseUrl: record.baseUrl,
    apiStyle: record.apiStyle,
    modelsPath: '',
    harnesses: ['opencode'],
    models: [],
    loadingModels: false,
  };
}

/** Back to signed out. Every harness that had the plan has to sign in again. */
const forgetPlan = (plan: MockSubscription) => {
  if (plan.state !== 'not_installed' && plan.state !== 'installing') plan.state = 'signed_out';
  plan.harnesses = [plan.harnessId];
  plan.known = [plan.harnessId];
  plan.connecting = [];
};

function seedProviders(): MockProvider[] {
  // A vendor's subscription and API records are one entry here; cloud IAM providers cannot be connected at all.
  const all = BUILTIN_PROVIDERS.filter(
    (record) => record.available && unifiedApiPeerId(record.providerId) === null,
  ).map(fromCatalogue);
  if (MOCK_PARAMS.get('providers') === 'none') return all;
  const connect = (id: string, patch: Partial<MockProvider>, state?: SubscriptionState) => {
    const entry = all.find((provider) => provider.id === id);
    if (!entry) return;
    Object.assign(entry, { added: true, on: true, models: MODELS[id]?.() ?? [] }, patch);
    if (state && entry.subscription) entry.subscription.state = state;
  };
  connect('anthropic', {}, 'signed_in');
  connect('openai', { hasKey: true, harnesses: ['opencode'] }, 'signed_in');
  connect('google', { on: true }, 'signed_out');
  connect('openrouter', { hasKey: true, harnesses: ['opencode', 'codex'] });
  connect('ollama', { on: false });
  all.push({
    id: 'custom:work-gateway',
    vendorId: 'custom',
    name: 'Work gateway',
    kind: 'custom',
    added: true,
    fresh: false,
    on: true,
    subscription: null,
    acceptsKey: true,
    hasKey: true,
    check: 'rejected',
    baseUrl: 'https://llm.example.com/v1',
    apiStyle: 'openai',
    modelsPath: '',
    harnesses: ['opencode'],
    models: [model('company-coder', 'Company Coder', 128_000, { manual: true })],
    loadingModels: false,
  });
  return all;
}

export interface NewEndpoint {
  readonly name: string;
  readonly baseUrl: string;
  readonly apiStyle: ProviderApiStyle;
  readonly modelsPath: string;
  readonly key: string;
  readonly models?: readonly MockModel[];
}

export const isRejectedKey = (key: string): boolean => key.toLowerCase().includes('bad');

/** Lives in the mock root, so values survive switching sections and the Project page can read them. */
export function createProviderMock() {
  const [providers, setProviders] = createStore<MockProvider[]>(seedProviders());
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
  });
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const edit = (id: string, change: (provider: MockProvider) => void) =>
    setProviders((draft) => {
      const provider = draft.find((entry) => entry.id === id);
      if (provider) change(provider);
    });

  const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  /** The name itself, or with "(2)", "(3)" and so on when the user already has it. */
  const freeName = (name: string): string => {
    const taken = (candidate: string) =>
      providers.some((provider) => provider.added && sameName(provider.name, candidate));
    if (!taken(name)) return name;
    let count = 2;
    while (taken(`${name} (${count})`)) count += 1;
    return `${name} (${count})`;
  };

  /** Reads the provider's list again: new models appear, typed-in ones and on/off choices stay. */
  const refreshModels = (id: string) => {
    edit(id, (provider) => {
      provider.loadingModels = true;
    });
    later(900, () =>
      edit(id, (provider) => {
        provider.loadingModels = false;
        const known = new Set(provider.models.map((entry) => entry.modelId));
        const found =
          provider.kind === 'custom'
            ? [model('gateway-large', 'Gateway Large', 200_000)]
            : (MODELS[provider.vendorId]?.() ?? fallbackModels(provider.vendorId));
        for (const entry of found) if (!known.has(entry.modelId)) provider.models.push(entry);
      }),
    );
  };

  const join = (id: string) => {
    edit(id, (provider) => {
      // A new entry, or a duplicate that had nothing to connect with until now.
      if (!provider.added || provider.fresh) provider.on = true;
      provider.added = true;
      provider.fresh = false;
    });
    refreshModels(id);
  };

  const check = (id: string, rejected: boolean, then?: () => void) => {
    edit(id, (provider) => {
      provider.check = 'checking';
    });
    later(900, () => {
      edit(id, (provider) => {
        provider.check = rejected ? 'rejected' : 'ok';
      });
      if (!rejected) then?.();
    });
  };

  return {
    providers,
    byId: (id: string): MockProvider | undefined => providers.find((entry) => entry.id === id),
    mine: () => providers.filter((provider) => provider.added),
    catalogue: () => providers.filter((provider) => provider.id === provider.vendorId),
    /**
     * The other entry that is signed in to this one's harness. A harness has one login per profile, so a second
     * account belongs in another profile.
     */
    loginHolder: (id: string): MockProvider | undefined => {
      const harnessId = providers.find((provider) => provider.id === id)?.subscription?.harnessId;
      return providers.find(
        (other) =>
          other.id !== id &&
          other.added &&
          other.subscription?.harnessId === harnessId &&
          (other.subscription?.state === 'signed_in' || other.subscription?.state === 'signing_in'),
      );
    },
    /** How many entries the user has with this vendor. */
    accounts: (vendorId: string) =>
      providers.filter((provider) => provider.added && provider.vendorId === vendorId).length,
    isNameTaken: (name: string, exceptId: string) =>
      providers.some(
        (provider) => provider.added && provider.id !== exceptId && sameName(provider.name, name),
      ),
    freeName,
    /**
     * The entry to connect when the user picks a vendor to add: the plain one, or a new account next to those they
     * have, named "OpenAI (2)". An account that was opened but never connected is used again.
     */
    startAccount: (vendorId: string): string => {
      const original = providers.find((provider) => provider.id === vendorId);
      const record = BUILTIN_PROVIDERS.find((entry) => entry.providerId === vendorId);
      // With no key to add, a second entry could never connect: open the one they have.
      if (!original || !record || (original.added && !original.acceptsKey)) return vendorId;
      const name = freeName(cleanName(record));
      const waiting = providers.find(
        (provider) => provider.vendorId === vendorId && !provider.added,
      );
      if (waiting) {
        edit(waiting.id, (provider) => {
          provider.name = name;
        });
        return waiting.id;
      }
      const id = `${vendorId}:${Date.now().toString(36)}`;
      setProviders((draft) => {
        const last = draft.findLastIndex((provider) => provider.vendorId === vendorId);
        draft.splice(last + 1, 0, { ...fromCatalogue(record), id, name });
      });
      return id;
    },
    /** A copy right after the original: same models and harness choices for a key, but no key and no sign-in. */
    duplicate: (id: string): string => {
      const source = providers.find((provider) => provider.id === id);
      if (!source) return id;
      const copyId = `${source.vendorId}:${Date.now().toString(36)}`;
      const copy: MockProvider = {
        ...source,
        id: copyId,
        // "OpenAI (2)" duplicates to "OpenAI (3)", not "OpenAI (2) (2)".
        name: freeName(source.name.replace(/ \(\d+\)$/, '')),
        on: false,
        fresh: true,
        hasKey: false,
        check: 'idle',
        harnesses: [...source.harnesses],
        models: source.models.map((entry) => ({
          ...entry,
          reasoning: [...entry.reasoning],
          reads: [...entry.reads],
          creates: [...entry.creates],
        })),
        loadingModels: false,
        subscription: source.subscription && { ...source.subscription },
      };
      if (copy.subscription) forgetPlan(copy.subscription);
      setProviders((draft) => {
        draft.splice(draft.findIndex((provider) => provider.id === id) + 1, 0, copy);
      });
      return copyId;
    },
    edit,
    refreshModels,
    join,
    /** Tests what is saved; a key that was rejected stays rejected until it is replaced. */
    test: (id: string) =>
      check(id, providers.find((entry) => entry.id === id)?.check === 'rejected'),
    saveKey: (id: string, key: string) => {
      edit(id, (provider) => {
        provider.hasKey = true;
      });
      check(id, isRejectedKey(key), () => join(id));
    },
    removeKey: (id: string) =>
      edit(id, (provider) => {
        provider.hasKey = false;
        provider.check = 'idle';
      }),
    installHarness: (id: string) => {
      const move = (state: SubscriptionState) =>
        edit(id, (provider) => {
          if (provider.subscription) provider.subscription.state = state;
        });
      move('installing');
      later(1500, () => move('signed_out'));
    },
    signIn: (id: string) => {
      const move = (state: SubscriptionState) =>
        edit(id, (provider) => {
          if (provider.subscription) provider.subscription.state = state;
        });
      move('signing_in');
      later(1500, () => {
        move('signed_in');
        join(id);
      });
    },
    signOut: (id: string) =>
      edit(id, (provider) => {
        if (provider.subscription) forgetPlan(provider.subscription);
      }),
    /** Gives the plan to a harness or takes it away. The first time, that harness needs its own sign-in. */
    togglePlanHarness: (id: string, harnessId: string) => {
      const plan = providers.find((entry) => entry.id === id)?.subscription;
      if (!plan || plan.connecting.includes(harnessId)) return;
      const change = (apply: (draft: MockSubscription) => void) =>
        edit(id, (provider) => {
          if (provider.subscription) apply(provider.subscription);
        });
      if (plan.harnesses.includes(harnessId)) {
        change((draft) => {
          draft.harnesses = draft.harnesses.filter((other) => other !== harnessId);
        });
      } else if (plan.known.includes(harnessId)) {
        change((draft) => {
          draft.harnesses.push(harnessId);
        });
      } else {
        change((draft) => {
          draft.connecting.push(harnessId);
        });
        later(1800, () =>
          change((draft) => {
            // Signed out in the meantime.
            if (!draft.connecting.includes(harnessId)) return;
            draft.connecting = draft.connecting.filter((other) => other !== harnessId);
            draft.known.push(harnessId);
            draft.harnesses.push(harnessId);
          }),
        );
      }
    },
    addEndpoint: (input: NewEndpoint): string => {
      const id = `custom:${Date.now().toString(36)}`;
      setProviders((draft) => {
        draft.push({
          id,
          vendorId: 'custom',
          name: freeName(input.name),
          kind: 'custom',
          added: true,
          fresh: false,
          on: true,
          subscription: null,
          acceptsKey: true,
          hasKey: input.key !== '',
          check: 'idle',
          baseUrl: input.baseUrl,
          apiStyle: input.apiStyle,
          modelsPath: input.modelsPath,
          harnesses: ['opencode'],
          models: (input.models ?? []).map((entry) => ({ ...entry })),
          loadingModels: false,
        });
      });
      check(id, isRejectedKey(input.key), () => refreshModels(id));
      return id;
    },
    /** A vendor's plain entry goes back to the catalogue; an extra account or custom endpoint is gone. Its sign-in and key go with it. */
    remove: (id: string) =>
      setProviders((draft) => {
        const index = draft.findIndex((entry) => entry.id === id);
        const provider = draft[index];
        if (!provider) return;
        if (provider.id !== provider.vendorId) {
          draft.splice(index, 1);
          return;
        }
        provider.added = false;
        provider.on = false;
        provider.hasKey = false;
        provider.check = 'idle';
        provider.fresh = false;
        provider.models = [];
        if (provider.subscription) forgetPlan(provider.subscription);
      }),
  };
}

export type ProviderMockApi = ReturnType<typeof createProviderMock>;

/** What stops a listed provider from working, in words, or null. */
export function providerProblem(provider: MockProvider): string | null {
  if (provider.check === 'rejected') return 'The API key was rejected.';
  const subscription = provider.subscription;
  if (!subscription || provider.hasKey) return null;
  if (provider.id !== provider.vendorId && subscription.state === 'signed_out')
    return 'Not connected.';
  const harness = harnessName(subscription.harnessId);
  if (subscription.state === 'not_installed') return `${harness} isn't installed.`;
  if (subscription.state === 'signed_out') return `Signed out of ${harness}.`;
  return null;
}

/** The ways in that are set up now, e.g. "Subscription and API key". */
export function connectionLabel(provider: MockProvider): string {
  if (provider.kind === 'custom') return 'Custom endpoint';
  if (provider.kind === 'local') return 'On this computer';
  const ways = [
    provider.subscription?.state === 'signed_in' ? 'Subscription' : null,
    provider.hasKey ? 'API key' : null,
  ].filter((way): way is string => way !== null);
  if (ways.length === 2) return 'Subscription and API key';
  return ways[0] ?? 'Not connected';
}

/** The ways in it offers, for the catalogue. */
export function offerLabel(provider: MockProvider): string {
  if (provider.kind === 'local') return 'Runs on this computer';
  if (provider.subscription && provider.acceptsKey) return 'Subscription or API key';
  return provider.subscription ? 'Subscription' : 'API key';
}
