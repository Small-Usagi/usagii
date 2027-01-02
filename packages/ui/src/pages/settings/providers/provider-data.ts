/** What the Model providers page derives from the provider session: names, connections, harnesses and models. */
import {
  cloudHarness,
  type EndpointModel,
  HARNESS_ONLY_PROVIDER_IDS,
  type HarnessModel,
  type HarnessRosterEntry,
  isDualAuthProvider,
  type ModelModality,
  type ModelRouteRecord,
  ownHarnessForSubscription,
  type PlanHarnessAccess,
  type ProviderRecord,
  planHarnessEntries,
  providerBindingsOf,
  unifiedOAuthPeerId,
} from '@usagii/shared';
import {
  getHarnessCliCommands,
  type HarnessCliCommands,
  ownCopyCommand,
} from '../../../lib/harness-icon-catalog';
import type { KeyProvider, ProviderSession } from '../../../lib/provider-session';
import type { usePrimitiveTranslate } from '../../../primitives';
import { validateBaseUrl } from '../../CustomEndpoints';

export type Translate = ReturnType<typeof usePrimitiveTranslate>;

/** One entry on the page: a vendor's API record together with its subscription record, when it has both. */
export interface Account {
  readonly id: string;
  /** The record whose name, address, key and models the page edits. */
  readonly record: ProviderRecord;
  /** The record that carries the plan; the same one for vendors with a plan only. */
  readonly plan: ProviderRecord | undefined;
  readonly acceptsKey: boolean;
  readonly kind: 'builtin' | 'custom' | 'local';
}

export function toAccount(record: ProviderRecord, all: readonly ProviderRecord[]): Account {
  const peerId = unifiedOAuthPeerId(record.providerId);
  const peer = peerId ? all.find((entry) => entry.providerId === peerId) : undefined;
  return {
    id: record.providerId,
    record,
    plan: peer ?? (record.accessMode === 'subscription' ? record : undefined),
    acceptsKey:
      record.kind === 'custom' ||
      record.accessMode === 'api_key' ||
      isDualAuthProvider(record.providerId),
    kind: record.kind === 'custom' ? 'custom' : record.accessMode === 'local' ? 'local' : 'builtin',
  };
}

/** The nickname, without the " API" and " (Local)" the catalogue adds to some names. */
export const accountName = (record: Pick<ProviderRecord, 'displayName' | 'kind'>): string =>
  record.kind === 'custom'
    ? record.displayName
    : record.displayName.replace(/( API| \(Local\))$/, '');

/* ---------- Harnesses ---------- */

export function harnessInstalled(entry: HarnessRosterEntry | undefined): boolean {
  if (!entry || entry.manifest.certification.blocker === 'binary_not_found') return false;
  const { state, blocker, verifiedVersion } = entry.manifest.certification;
  // Broken or too old: a working copy has to be installed first.
  if (blocker === 'uncertified_build' || blocker === 'version_unsupported') return false;
  return state === 'available' || Boolean(entry.binaryPath) || Boolean(verifiedVersion);
}

export const harnessEntry = (
  session: ProviderSession,
  id: string,
): HarnessRosterEntry | undefined =>
  session.harnesses().find((entry) => entry.manifest.harnessId === id);

export const harnessName = (session: ProviderSession, id: string): string =>
  harnessEntry(session, id)?.manifest.displayName ?? id;

export interface HarnessOption {
  readonly id: string;
  readonly name: string;
}

/** Installed harnesses that can use this provider's key. */
export const keyHarnesses = (
  session: ProviderSession,
  provider: KeyProvider,
): readonly HarnessOption[] =>
  session
    .bindingTargets(provider)
    .filter((target) => target.unavailable !== 'notInstalled')
    .map((target) => ({ id: target.id, name: target.label }));

/* ---------- Subscription ---------- */

/** `unknown`: the harness is installed but can't say whether it is signed in. */
export type PlanState = 'not_installed' | 'signed_out' | 'unknown' | 'signed_in';

export const planOwner = (plan: ProviderRecord): string =>
  ownHarnessForSubscription(plan.providerId) ?? providerBindingsOf(plan)[0] ?? '';

export const planAccessOf = (
  session: ProviderSession,
  plan: ProviderRecord,
  harnessId: string,
): PlanHarnessAccess | undefined =>
  session
    .planAccess()
    .find((entry) => entry.providerId === plan.providerId)
    ?.harnesses.find((harness) => harness.harnessId === harnessId);

/** The state of the vendor's own harness, where the first sign-in happens. */
export function planState(session: ProviderSession, plan: ProviderRecord): PlanState {
  const own = planOwner(plan);
  const entry = harnessEntry(session, own);
  if (!harnessInstalled(entry)) return 'not_installed';
  const signIn = planAccessOf(session, plan, own)?.signIn;
  if (signIn === 'signed_in' || signIn === 'signed_out') return signIn;
  return entry?.manifest.certification.blocker === 'auth_required' ? 'signed_out' : 'unknown';
}

/** Whether a harness is signed in with a plan on Windows or in any WSL distro. */
export const planSignedInAnywhere = (access: PlanHarnessAccess | undefined): boolean =>
  access?.signIn === 'signed_in' ||
  access?.wsl?.some((there) => there.signIn === 'signed_in') === true;

/** Harnesses the vendor lets the plan run in and Usagii can use: its own, and partners installed here or inside WSL. */
export const planHarnesses = (
  session: ProviderSession,
  plan: ProviderRecord,
): readonly HarnessOption[] =>
  planHarnessEntries(plan.providerId)
    .filter(
      (entry) =>
        entry.relation === 'own' ||
        (entry.signIn !== undefined &&
          (harnessInstalled(harnessEntry(session, entry.harnessId)) ||
            planAccessOf(session, plan, entry.harnessId)?.wsl?.some((there) => there.installed) ===
              true)),
    )
    .map((entry) => ({ id: entry.harnessId, name: harnessName(session, entry.harnessId) }));

/** A partner that is chosen but signed out can't use the plan, so it doesn't count. */
export const planPicked = (session: ProviderSession, plan: ProviderRecord): readonly string[] =>
  providerBindingsOf(plan).filter(
    (id) =>
      id === planOwner(plan) ||
      planSignedInAnywhere(planAccessOf(session, plan, id)) ||
      (planAccessOf(session, plan, id)?.signIn ?? 'unknown') === 'unknown',
  );

/** True when at least one vendor-allowed launchable partner harness is installed locally or in WSL. */
export const hasInstalledPartner = (session: ProviderSession, plan: ProviderRecord): boolean =>
  planHarnessEntries(plan.providerId).some(
    (entry) =>
      entry.relation === 'partner' &&
      entry.signIn !== undefined &&
      (harnessInstalled(harnessEntry(session, entry.harnessId)) ||
        planAccessOf(session, plan, entry.harnessId)?.wsl?.some((there) => there.installed) ===
          true),
  );

const partnerReady = (session: ProviderSession, plan: ProviderRecord): boolean =>
  planPicked(session, plan).some(
    (id) =>
      id !== ownHarnessForSubscription(plan.providerId) &&
      planSignedInAnywhere(planAccessOf(session, plan, id)),
  );

/** What a sign-in is called: the vendor's subscription, or the harness that connects to a cloud provider. */
export const planWay = (t: Translate, session: ProviderSession, plan: ProviderRecord): string => {
  const cloud = cloudHarness(plan.providerId);
  return cloud
    ? t('providersPage.way.cloud', { name: harnessName(session, cloud.harnessId) })
    : t('providersPage.way.subscription');
};

/** How a provider in the catalogue connects. */
export function offerLabel(t: Translate, session: ProviderSession, account: Account): string {
  if (account.kind === 'local') return t('providersPage.offer.local');
  if (account.plan && account.acceptsKey) return t('providersPage.offer.both');
  return account.plan ? planWay(t, session, account.plan) : t('providersPage.way.key');
}

/** A real subscription, not a cloud provider that a harness connects to. */
export const hasSubscription = (account: Account): boolean =>
  account.plan !== undefined && cloudHarness(account.plan.providerId) === null;

/** The sign-in and sign-out of a plan's own harness; a harness that connects to a cloud provider is told which one. */
export function planCommands(plan: ProviderRecord, ownCopy: boolean): HarnessCliCommands {
  const cloud = cloudHarness(plan.providerId);
  const commands = getHarnessCliCommands(planOwner(plan), ownCopy);
  if (!cloud) return commands;
  const { command, signOutCommand } = cloud.signIn;
  return ownCopy
    ? { ...commands, connect: ownCopyCommand(command), disconnect: ownCopyCommand(signOutCommand) }
    : { ...commands, connect: command, disconnect: signOutCommand };
}

/** The plan works somewhere, as far as the harnesses can tell. */
export function planConnected(session: ProviderSession, account: Account): boolean {
  const plan = account.plan;
  if (!plan) return false;
  return planState(session, plan) === 'signed_in' || partnerReady(session, plan);
}

/**
 * Plans that are off although their vendor is on and they are signed in. The page has one switch for both ways in,
 * so nobody chose that: the plan was signed in after the switch went on, or outside the page.
 */
export function plansLeftOff(session: ProviderSession): readonly string[] {
  const all = session.providers();
  return all.flatMap((record) => {
    if (record.accessMode === 'subscription' || !record.enabled) return [];
    const account = toAccount(record, all);
    return account.plan && !account.plan.enabled && planConnected(session, account)
      ? [account.plan.providerId]
      : [];
  });
}

/* ---------- Connection ---------- */

export const accountOn = (account: Account): boolean =>
  account.record.enabled || account.plan?.enabled === true;

export const rejected = (session: ProviderSession, account: Account): boolean =>
  session.testResults()[account.id]?.errorCode === 'unauthorized';

/** What stops a listed provider from working, in words, or null. */
export function accountProblem(
  t: Translate,
  session: ProviderSession,
  account: Account,
): string | null {
  if (rejected(session, account)) return t('providersPage.problem.rejected');
  const plan = account.plan;
  if (!plan || account.record.hasKey || partnerReady(session, plan)) return null;
  // Before the first answer there is nothing to complain about.
  if (session.harnesses().length === 0) return null;
  const state = planState(session, plan);
  const name = harnessName(session, planOwner(plan));
  if (state === 'not_installed') {
    return hasInstalledPartner(session, plan)
      ? null
      : t('providersPage.problem.notInstalled', { name });
  }
  if (state !== 'signed_out') return null;
  return cloudHarness(plan.providerId)
    ? t('providersPage.way.none')
    : t('providersPage.problem.signedOut', { name });
}

function ways(t: Translate, session: ProviderSession, account: Account): string[] {
  if (account.kind === 'custom') return [t('providersPage.way.custom')];
  if (account.kind === 'local') return [t('providersPage.way.local')];
  return [
    ...(account.plan && planConnected(session, account) ? [planWay(t, session, account.plan)] : []),
    ...(account.record.hasKey ? [t('providersPage.way.key')] : []),
  ];
}

export const connectionLabel = (t: Translate, session: ProviderSession, account: Account): string =>
  ways(t, session, account).join(' + ') || t('providersPage.way.none');

/** How it is connected and what that gives you, or what is wrong. */
export function statusLine(t: Translate, session: ProviderSession, account: Account): string {
  const problem = accountOn(account) ? accountProblem(t, session, account) : null;
  if (problem) return problem;
  const label = ways(t, session, account);
  if (label.length === 0) return t('providersPage.way.none');
  const count = accountModels(session, account).length;
  if (count === 0) return label.join(' + ');
  return `${label.join(' + ')} \u00B7 ${
    count === 1 ? t('providersPage.count.one') : t('providersPage.count.many', { count })
  }`;
}

/** Harnesses its models show up in: those its plan and its key were given to. */
export function usedIn(session: ProviderSession, account: Account): readonly string[] {
  const viaPlan =
    account.plan && planConnected(session, account) ? planPicked(session, account.plan) : [];
  const viaKey =
    account.kind !== 'builtin' || account.record.hasKey
      ? providerBindingsOf(account.record).filter((id) =>
          keyHarnesses(session, account.record).some((option) => option.id === id),
        )
      : [];
  return [...new Set([...viaPlan, ...viaKey])];
}

/** Whether a second account can be added: it becomes an endpoint of its own, so the API has to be a standard one. */
export const canDuplicate = (account: Account): boolean =>
  account.kind === 'custom' ||
  (account.kind === 'builtin' &&
    account.record.accessMode === 'api_key' &&
    !HARNESS_ONLY_PROVIDER_IDS.has(account.id) &&
    account.record.compatibility !== 'google');

/* ---------- Address ---------- */

export function addressError(t: Translate, value: string): string | undefined {
  const code = validateBaseUrl(value);
  if (code === undefined) return undefined;
  return code === 'https_required'
    ? t('providersPage.address.https')
    : t('providersPage.address.invalid');
}

export const pathError = (t: Translate, value: string): string | undefined =>
  value === '' || /^\/[^\s?#]{0,127}$/.test(value) ? undefined : t('providersPage.path.error');

/** Where the engine looks for the model list when no path is given. */
export function defaultModelsPath(baseUrl: string): string {
  let path: string;
  try {
    path = new URL(baseUrl).pathname.replace(/\/+$/, '');
  } catch {
    return '/v1/models';
  }
  if (path.endsWith('/models')) return path;
  return path.endsWith('/v1') ? `${path}/models` : `${path}/v1/models`;
}

/** The path the user typed, or empty when it is the usual one. */
export const customModelsPath = (record: ProviderRecord): string =>
  record.modelsEndpoint === defaultModelsPath(record.baseUrl) ? '' : record.modelsEndpoint;

/* ---------- Models ---------- */

export interface AccountModel {
  readonly modelId: string;
  readonly name: string;
  readonly on: boolean;
  readonly contextWindow: number | null;
  readonly maxOutput: number | null;
  readonly reasoning: readonly string[];
  readonly reads: readonly ModelModality[];
  readonly creates: readonly ModelModality[];
  readonly tools: boolean;
  readonly imageModel: boolean;
  /** Comes with the plan: the harness decides, so there is nothing to edit. */
  readonly fromPlan: boolean;
}

const fromPlan = (
  model: Pick<HarnessModel, 'modelId' | 'displayName'> & Partial<HarnessModel>,
): AccountModel => ({
  modelId: model.modelId,
  name: model.displayName,
  on: true,
  contextWindow: parseTokens(model.contextWindow ?? '') ?? null,
  maxOutput: model.maxOutputTokens ?? null,
  reasoning: model.reasoningLevels ?? [],
  reads: model.inputModalities ?? ['text'],
  creates: model.outputModalities ?? ['text'],
  tools: model.toolCalls ?? false,
  imageModel: false,
  fromPlan: true,
});

function fromRecord(
  modelId: string,
  model: EndpointModel | undefined,
  route: ModelRouteRecord | undefined,
): AccountModel {
  const caps = route?.capabilities;
  return {
    modelId,
    name: model?.displayName ?? route?.displayName ?? modelId,
    on: route?.hidden !== true,
    contextWindow: model?.contextWindow ?? route?.contextWindow ?? null,
    maxOutput: model?.maxOutputTokens ?? caps?.maxOutputTokens ?? null,
    reasoning:
      model?.reasoningLevels ??
      caps?.reasoningLevels ??
      (caps?.reasoningEffort === 'supported' ? ['low', 'medium', 'high'] : []),
    reads:
      model?.inputModalities ??
      caps?.inputModalities ??
      (caps?.images === 'supported' ? ['text', 'image'] : ['text']),
    creates: model?.outputModalities ?? caps?.outputModalities ?? ['text'],
    tools: model?.toolCalls ?? caps?.tools === 'supported',
    imageModel: model?.imageGeneration ?? caps?.imageGeneration ?? false,
    fromPlan: false,
  };
}

/** Whether the API side has a list of its own that the user may edit. */
export const modelsEditable = (account: Account): boolean =>
  account.kind !== 'builtin' || account.record.hasKey;

/** The vendor's own harness is installed and not known to be signed out; without that its models are only defaults. */
const planUsable = (session: ProviderSession, plan: ProviderRecord): boolean =>
  ['signed_in', 'unknown'].includes(planState(session, plan));

/** There is a way in, so its models are really the user's. */
export const modelsKnown = (session: ProviderSession, account: Account): boolean =>
  modelsEditable(account) ||
  (account.plan !== undefined &&
    (planUsable(session, account.plan) || partnerReady(session, account.plan)));

/** Every model the account gives, the API's first; one the plan offers too is listed once. */
export function accountModels(session: ProviderSession, account: Account): readonly AccountModel[] {
  const list = new Map<string, AccountModel>();
  if (modelsEditable(account)) {
    const routes = new Map(
      session
        .models()
        .filter((route) => route.providerId === account.id && !route.retired)
        .map((route) => [route.modelId, route]),
    );
    for (const model of account.record.models) {
      list.set(model.modelId, fromRecord(model.modelId, model, routes.get(model.modelId)));
    }
    for (const route of routes.values()) {
      if (!list.has(route.modelId))
        list.set(route.modelId, fromRecord(route.modelId, undefined, route));
    }
  }
  const plan = account.plan;
  if (plan) {
    const own = ownHarnessForSubscription(plan.providerId);
    if (own && planUsable(session, plan) && planPicked(session, plan).includes(own)) {
      for (const model of harnessEntry(session, own)?.manifest.models ?? []) {
        if (!list.has(model.modelId)) list.set(model.modelId, fromPlan(model));
      }
    }
    // Partners list the same model as "openai/name"; its display name is the plain id.
    for (const harness of session.planAccess().find((entry) => entry.providerId === plan.providerId)
      ?.harnesses ?? []) {
      if (harness.signIn !== 'signed_in') continue;
      for (const model of harness.models) {
        if (!list.has(model.modelId) && !list.has(model.displayName))
          list.set(model.modelId, fromPlan(model));
      }
    }
  }
  return [...list.values()];
}

/** The model as the engine stores it. */
export const toEndpointModel = (model: AccountModel): EndpointModel => ({
  modelId: model.modelId,
  ...(model.name !== model.modelId ? { displayName: model.name } : {}),
  contextWindow: model.contextWindow,
  maxOutputTokens: model.maxOutput,
  reasoningLevels: [...model.reasoning],
  inputModalities: [...model.reads],
  outputModalities: [...model.creates],
  toolCalls: model.tools,
  imageGeneration: model.imageModel,
});

/** 400000 reads "400K"; a count that would lose digits stays whole. */
export function tokenText(count: number | null): string {
  if (count === null) return '';
  if (count % 1_000_000 === 0) return `${count / 1_000_000}M`;
  return count % 1_000 === 0 ? `${count / 1_000}K` : String(count);
}

/** Accepts "400K", "1.5M", "65536" and "65,536". Empty is null; anything else is undefined. */
export function parseTokens(text: string): number | null | undefined {
  const clean = text.replace(/[\s,]/g, '');
  if (clean === '') return null;
  const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(clean);
  if (!match) return undefined;
  const unit = { k: 1_000, m: 1_000_000 }[match[2]?.toLowerCase() ?? ''] ?? 1;
  const count = Math.round(Number(match[1]) * unit);
  return count > 0 ? count : undefined;
}
