import { z } from 'zod';

/**
 * How a partner harness signs in with a plan and how Usagii asks whether it is signed in.
 * `integrationId` is the harness's own id for the plan; `modelPrefix` is the provider part of the
 * model ids that run on that sign-in.
 */
export interface PlanPartnerSignIn {
  readonly integrationId: string;
  readonly modelPrefix: string;
  /** Official sign-in command, run by the user in the terminal. */
  readonly command: string;
  /** Official sign-out command for this one connection, run by the user in the terminal too. */
  readonly signOutCommand?: string;
  /** Any saved connection counts, also a key: a cloud provider is billed by use, not through a plan. */
  readonly anyConnection?: true;
}

export interface PlanHarnessEntry {
  readonly harnessId: string;
  /** `own`: the vendor's CLI. `partner`: another harness the vendor names. */
  readonly relation: 'own' | 'partner';
  /** Vendor page that allows this pair; null only for a vendor's own CLI. */
  readonly sourceUrl: string | null;
  /** Date the vendor page was last read (YYYY-MM-DD). */
  readonly checkedOn: string | null;
  /**
   * Present only when Usagii can start the sign-in, check it without touching tokens, and pick the
   * plan's models. A partner without it stays locked, even though the vendor allows it.
   */
  readonly signIn?: PlanPartnerSignIn;
}

const own = (harnessId: string): PlanHarnessEntry => ({
  harnessId,
  relation: 'own',
  sourceUrl: null,
  checkedOn: null,
});

const OPENAI_SOURCE = 'https://learn.chatgpt.com/docs/sign-in-with-chatgpt';
const COPILOT_SOURCE =
  'https://github.blog/changelog/2026-01-16-github-copilot-now-supports-opencode/';
const CHECKED_ON = '2026-12-23';

const chatGptPartner = (harnessId: string, signIn?: PlanPartnerSignIn): PlanHarnessEntry => ({
  harnessId,
  relation: 'partner',
  sourceUrl: OPENAI_SOURCE,
  checkedOn: CHECKED_ON,
  ...(signIn ? { signIn } : {}),
});

/** OpenCode connects to these itself: it asks for the key, resource, region or project and keeps them. */
const throughOpenCode = (integrationId: string): readonly PlanHarnessEntry[] => [
  {
    harnessId: 'opencode',
    relation: 'partner',
    sourceUrl: 'https://opencode.ai/docs/cli/providers/',
    checkedOn: '2026-12-28',
    signIn: {
      integrationId,
      modelPrefix: integrationId,
      command: `opencode auth login ${integrationId}`,
      signOutCommand: `opencode auth logout ${integrationId}`,
      anyConnection: true,
    },
  },
];

/**
 * @primitive SUBSCRIPTION_HARNESS_ENTRIES
 * @invariants
 * - Only harnesses the vendor officially allows, each partner with its vendor source; anything
 *   absent is refused. The plan's own harness comes first.
 * - A cloud provider has no own harness, only the one that connects to it (`cloudHarness`).
 * - A partner without `signIn` is listed for the UI but is not launchable.
 * - Pure data: no tokens, no paths to credential files.
 * @consumers `allowedHarnessesForSubscription`, PlanAccessService, DurableChatService, ProvidersPanel
 */
export const SUBSCRIPTION_HARNESS_ENTRIES: Readonly<Record<string, readonly PlanHarnessEntry[]>> =
  Object.freeze({
    // Anthropic limits plan sign-in to its own apps: https://code.claude.com/docs/en/legal-and-compliance
    'claude-subscription': [own('claude-code')],
    'chatgpt-subscription': [
      own('codex'),
      chatGptPartner('opencode', {
        integrationId: 'openai',
        modelPrefix: 'openai',
        command: 'opencode auth login openai',
      }),
      chatGptPartner('pi', {
        integrationId: 'openai',
        modelPrefix: 'openai',
        command: 'pi auth login openai',
      }),
      chatGptPartner('hermes'),
      chatGptPartner('amp'),
      chatGptPartner('devin'),
      chatGptPartner('kilo'),
    ],
    'gemini-subscription': [own('antigravity')],
    'grok-subscription': [
      own('grok-build'),
      {
        harnessId: 'opencode',
        relation: 'partner',
        sourceUrl: 'https://grok.com/news/grok-opencode',
        checkedOn: '2027-01-02',
        signIn: {
          integrationId: 'xai',
          modelPrefix: 'xai',
          command: 'opencode auth login xai',
        },
      },
    ],
    'muse-subscription': [own('muse-code')],
    'github-copilot': [
      own('copilot-cli'),
      {
        harnessId: 'opencode',
        relation: 'partner',
        sourceUrl: COPILOT_SOURCE,
        checkedOn: CHECKED_ON,
        signIn: {
          integrationId: 'github-copilot',
          modelPrefix: 'github-copilot',
          command: 'opencode auth login github-copilot',
        },
      },
    ],
    'opencode-go': [own('opencode')],
    kiro: [own('kiro-cli')],
    devin: [own('devin')],
    augment: [own('auggie')],
    perch: [own('perch')],
    'cloudflare-ai-gateway': throughOpenCode('cloudflare-ai-gateway'),
    azure: throughOpenCode('azure'),
    databricks: throughOpenCode('databricks'),
    bedrock: throughOpenCode('amazon-bedrock'),
    vertex: throughOpenCode('google-vertex'),
  });

function entriesOf(providerId: string): readonly PlanHarnessEntry[] {
  return Object.hasOwn(SUBSCRIPTION_HARNESS_ENTRIES, providerId)
    ? (SUBSCRIPTION_HARNESS_ENTRIES[providerId] ?? [])
    : [];
}

/** Every vendor-allowed harness of a plan, including partners Usagii can't run yet. */
export function planHarnessEntries(providerId: string): readonly PlanHarnessEntry[] {
  return entriesOf(providerId);
}

/** The plan's own vendor CLI, or null for an unknown plan. */
export function ownHarnessForSubscription(providerId: string): string | null {
  return entriesOf(providerId).find((entry) => entry.relation === 'own')?.harnessId ?? null;
}

/** The harness that connects to a cloud provider and keeps its credentials, or null for a real plan. */
export function cloudHarness(
  providerId: string,
): { readonly harnessId: string; readonly signIn: PlanPartnerSignIn } | null {
  const entry = entriesOf(providerId)[0];
  return entry?.signIn?.anyConnection ? { harnessId: entry.harnessId, signIn: entry.signIn } : null;
}

/** The launchable partner entry of a plan and harness pair, or null (fails closed). */
export function planPartner(
  providerId: string | null | undefined,
  harnessId: string | null | undefined,
): (PlanHarnessEntry & { readonly signIn: PlanPartnerSignIn }) | null {
  if (!providerId || !harnessId) return null;
  const entry = entriesOf(providerId).find(
    (candidate) => candidate.harnessId === harnessId && candidate.relation === 'partner',
  );
  return entry?.signIn ? { ...entry, signIn: entry.signIn } : null;
}

/** True when `modelId` is one of the models that run on this partner sign-in. */
export function isPlanPartnerModel(signIn: PlanPartnerSignIn, modelId: string): boolean {
  const prefix = `${signIn.modelPrefix}/`;
  return modelId.startsWith(prefix) && modelId.length > prefix.length;
}

/** Launchable harnesses per plan: its own CLI plus the partners Usagii can check and run. */
export const SUBSCRIPTION_ALLOWED_HARNESSES: Readonly<Record<string, readonly string[]>> =
  Object.freeze(
    Object.fromEntries(
      Object.entries(SUBSCRIPTION_HARNESS_ENTRIES).map(([providerId, entries]) => [
        providerId,
        entries
          .filter((entry) => entry.relation === 'own' || entry.signIn !== undefined)
          .map((entry) => entry.harnessId),
      ]),
    ),
  );

/** Harness ids a consumer subscription may be given to; `[]` for an unknown plan. */
export function allowedHarnessesForSubscription(providerId: string): readonly string[] {
  return Object.hasOwn(SUBSCRIPTION_ALLOWED_HARNESSES, providerId)
    ? (SUBSCRIPTION_ALLOWED_HARNESSES[providerId] ?? [])
    : [];
}

/**
 * The plan whose OWN harness this is, or null. Partner pairs are left out on purpose: an ordinary
 * OpenCode or Pi turn doesn't use the plan and must not depend on it.
 */
export function subscriptionProviderForHarness(harnessId: string): string | null {
  for (const providerId of Object.keys(SUBSCRIPTION_HARNESS_ENTRIES)) {
    if (ownHarnessForSubscription(providerId) === harnessId) return providerId;
  }
  return null;
}

export const planSignInStateSchema = z.enum(['signed_in', 'signed_out', 'signing_in', 'unknown']);
export type PlanSignInState = z.infer<typeof planSignInStateSchema>;

const boundedId = z.string().min(1).max(64);

export const planModelSchema = z.strictObject({
  modelId: z.string().min(1).max(128),
  displayName: z.string().min(1).max(128),
});
export type PlanModel = z.infer<typeof planModelSchema>;

export const planHarnessAccessSchema = z.strictObject({
  harnessId: boundedId,
  relation: z.enum(['own', 'partner']),
  /** The user gave the plan to this harness. */
  chosen: z.boolean(),
  installed: z.boolean(),
  signIn: planSignInStateSchema,
  /** `not_supported_yet`: the vendor allows it, but Usagii can't check or run it. */
  locked: z.enum(['not_supported_yet']).nullable(),
  sourceUrl: z.string().url().max(256).nullable(),
  checkedOn: z.string().max(10).nullable(),
  signInCommand: z.string().max(128).nullable(),
  /** Models the harness lists for this plan; empty unless chosen and signed in. */
  models: z.array(planModelSchema).max(256),
  /** The same harness inside each WSL distro that was checked; the fields above are about Windows. */
  wsl: z
    .array(
      z.strictObject({
        distro: z.string().min(1).max(128),
        installed: z.boolean(),
        signIn: planSignInStateSchema,
        models: z.array(planModelSchema).max(256),
        /** Outside the Default profile: the folder with the commands that sign in this profile. */
        commandDir: z.string().min(1).max(4096).optional(),
      }),
    )
    .max(16)
    .optional(),
});
export type PlanHarnessAccess = z.infer<typeof planHarnessAccessSchema>;

/**
 * @primitive planAccessSchema
 * @invariants One plan's harnesses with a separate sign-in state each. Carries states only: never a
 * token, account name or credential path. `locked` is set when the plan has a single harness.
 * @consumers `provider.plan.access` frames, ProvidersPanel, model-catalog
 */
export const planAccessSchema = z.strictObject({
  providerId: boundedId,
  locked: z.enum(['vendor_own_apps_only', 'single_harness']).nullable(),
  harnesses: z.array(planHarnessAccessSchema).min(1).max(16),
});
export type PlanAccess = z.infer<typeof planAccessSchema>;

/** Why a plan can't be given to another harness, or null when it has partners. */
export function planLockReason(providerId: string): PlanAccess['locked'] {
  const entries = entriesOf(providerId);
  if (entries.length > 1 && entries.some((entry) => entry.relation === 'partner')) return null;
  return providerId === 'claude-subscription' ? 'vendor_own_apps_only' : 'single_harness';
}
