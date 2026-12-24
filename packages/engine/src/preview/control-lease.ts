import type { BrowserControlLeaseState, BrowserControlMode } from '@usagii/shared';

export type BrowserControlErrorCode =
  | 'USER_TAKEN_OVER'
  | 'CREDENTIAL_FILL_ACTIVE'
  | 'REOBSERVE_REQUIRED'
  | 'CONTROL_STOPPED'
  | 'TAB_BUSY'
  | 'TAB_NOT_FOUND'
  | 'TAB_PINNED'
  | 'STALE_REF'
  | 'ELEMENT_OCCLUDED'
  | 'ELEMENT_NOT_ACTIONABLE'
  | 'NAVIGATION_BLOCKED'
  | 'SCREENSHOT_BLOCKED'
  | 'FALLBACK_UNAVAILABLE'
  | 'FALLBACK_NOT_ALLOWED'
  | 'FALLBACK_FAILED'
  | 'READ_ONLY'
  | 'SUBAGENT_FORBIDDEN'
  | 'INVALID_ARGUMENTS'
  | 'CREDENTIAL_TARGET_REJECTED'
  | 'CREDENTIAL_BINDING_MISMATCH'
  | 'CREDENTIAL_CANCELED'
  | 'CREDENTIAL_FILL_REJECTED'
  | 'CONTROL_OFF'
  | 'PASSWORD_REQUESTS_OFF'
  | 'RESIZE_OFF'
  | 'BROWSER_UNAVAILABLE';

/** Typed refusal returned to the agent. Messages never carry page data or secret material. */
export class BrowserControlError extends Error {
  readonly code: BrowserControlErrorCode;

  constructor(code: BrowserControlErrorCode, message: string) {
    super(message);
    this.name = 'BrowserControlError';
    this.code = code;
  }
}

export interface BrowserControlLease {
  readonly tabId: string;
  readonly mode: BrowserControlMode;
  readonly leaseEpoch: number;
  readonly ownerSessionId: string | null;
  readonly ownerLabel: string | null;
  readonly dirtySinceSnapshot: boolean;
  readonly activeActionAbort: AbortController | null;
}

/**
 * `observe` clears the dirty flag; `mutate` needs a clean one; `navigate` and `viewport` need
 * neither and leave the tab dirty.
 */
export type BrowserActionKind = 'observe' | 'mutate' | 'navigate' | 'viewport';

/** Lease state captured when a tool call enters; every later step is checked against it. */
export interface BrowserActionTicket {
  readonly tabId: string;
  readonly sessionId: string;
  readonly expectedEpoch: number;
  readonly mode: 'agent' | 'credential_fill';
}

type MutableLease = { -readonly [K in keyof BrowserControlLease]: BrowserControlLease[K] };

const TAKEN_OVER = 'The user has control of this tab. Wait until they hand it back.';

/**
 * @primitive BrowserControlLeaseManager
 * @invariants
 * - One lease per tab, one pinned tab per session. `leaseEpoch` only ever grows.
 * - `takeOver` is synchronous: epoch, mode, dirty flag, abort and broadcast all happen before it
 *   returns, so no agent step can start after it.
 * - An action runs only while its ticket's epoch and mode still match; reads are gated exactly like
 *   writes, so nothing is observed during `human_takeover` or by other calls in `credential_fill`.
 * - `handBack` keeps `dirtySinceSnapshot`; mutating actions fail with `REOBSERVE_REQUIRED` until an
 *   observation completes.
 * - `pause` (turn end) returns an agent-held tab to `idle` but keeps the pin; a user takeover
 *   survives it. Re-acquiring after a pause is dirty, because the user may have changed the page.
 * @consumers `BrowserAgentService`, `packages/engine/test/browser-control-lease.test.ts`
 */
export class BrowserControlLeaseManager {
  private readonly leases = new Map<string, MutableLease>();
  private readonly pins = new Map<string, string>();

  constructor(private readonly onChange: (lease: BrowserControlLease) => void = () => undefined) {}

  get(tabId: string): BrowserControlLease | undefined {
    return this.leases.get(tabId);
  }

  pinnedTab(sessionId: string): string | undefined {
    return this.pins.get(sessionId);
  }

  snapshot(): BrowserControlLeaseState[] {
    return [...this.leases.values()].map(({ tabId, mode, leaseEpoch, ownerLabel }) => ({
      tabId,
      mode,
      leaseEpoch,
      ownerLabel,
    }));
  }

  /** Pins `tabId` to the session and puts the agent in control. Idempotent while it already is. */
  acquire(tabId: string, sessionId: string, ownerLabel: string): BrowserControlLease {
    const pinned = this.pins.get(sessionId);
    if (pinned !== undefined && pinned !== tabId) {
      throw new BrowserControlError('TAB_PINNED', `This session is pinned to tab ${pinned}.`);
    }
    const lease = this.leases.get(tabId) ?? {
      tabId,
      mode: 'idle' as const,
      leaseEpoch: 0,
      ownerSessionId: null,
      ownerLabel: null,
      dirtySinceSnapshot: true,
      activeActionAbort: null,
    };
    if (lease.ownerSessionId !== null && lease.ownerSessionId !== sessionId) {
      throw new BrowserControlError('TAB_BUSY', 'Another session is using this tab.');
    }
    this.leases.set(tabId, lease);
    this.pins.set(sessionId, tabId);
    if (lease.mode !== 'idle') return lease;
    lease.ownerSessionId = sessionId;
    lease.ownerLabel = ownerLabel;
    lease.mode = 'agent';
    lease.leaseEpoch += 1;
    lease.dirtySinceSnapshot = true;
    this.onChange(lease);
    return lease;
  }

  /** Captures the epoch a tool call must still see at every later step. */
  enter(tabId: string, sessionId: string, kind?: BrowserActionKind): BrowserActionTicket {
    const lease = this.leases.get(tabId);
    if (!lease || lease.ownerSessionId !== sessionId) {
      throw new BrowserControlError('CONTROL_STOPPED', 'This session no longer controls the tab.');
    }
    if (kind === 'viewport' && lease.mode === 'credential_fill') {
      throw new BrowserControlError(
        'CREDENTIAL_FILL_ACTIVE',
        'The user is filling in a credential. Change the viewport after that.',
      );
    }
    if (lease.mode !== 'agent') throw new BrowserControlError('USER_TAKEN_OVER', TAKEN_OVER);
    return { tabId, sessionId, expectedEpoch: lease.leaseEpoch, mode: 'agent' };
  }

  /** Throws unless the ticket still describes the live lease. */
  assertCurrent(ticket: BrowserActionTicket): void {
    const lease = this.leases.get(ticket.tabId);
    if (!lease || lease.ownerSessionId !== ticket.sessionId || lease.mode === 'idle') {
      throw new BrowserControlError('CONTROL_STOPPED', 'This session no longer controls the tab.');
    }
    if (lease.mode !== ticket.mode || lease.leaseEpoch !== ticket.expectedEpoch) {
      throw new BrowserControlError('USER_TAKEN_OVER', TAKEN_OVER);
    }
  }

  /** Runs one action under the ticket; its signal aborts on takeover, stop or tab close. */
  async run<T>(
    ticket: BrowserActionTicket,
    kind: BrowserActionKind,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.assertCurrent(ticket);
    const lease = this.leases.get(ticket.tabId) as MutableLease;
    if (kind === 'mutate' && lease.dirtySinceSnapshot) {
      throw new BrowserControlError(
        'REOBSERVE_REQUIRED',
        'The page may have changed. Call browser_snapshot before acting on it.',
      );
    }
    const controller = new AbortController();
    lease.activeActionAbort = controller;
    if (kind === 'navigate' || kind === 'viewport') lease.dirtySinceSnapshot = true;
    try {
      const result = await fn(controller.signal);
      // The user may have intervened while the last step ran: never hand its result over.
      this.assertCurrent(ticket);
      if (kind === 'observe') lease.dirtySinceSnapshot = false;
      return result;
    } catch (error) {
      this.assertCurrent(ticket);
      throw error;
    } finally {
      if (lease.activeActionAbort === controller) lease.activeActionAbort = null;
    }
  }

  /** The layout changed under the agent: mutating actions need a fresh observation. */
  markDirty(tabId: string): void {
    const lease = this.leases.get(tabId);
    if (lease) lease.dirtySinceSnapshot = true;
  }

  takeOver(tabId: string, _reason: 'user_input' | 'button'): boolean {
    const lease = this.leases.get(tabId);
    if (!lease || (lease.mode !== 'agent' && lease.mode !== 'credential_fill')) return false;
    lease.leaseEpoch += 1;
    lease.mode = 'human_takeover';
    lease.dirtySinceSnapshot = true;
    lease.activeActionAbort?.abort('USER_TAKEN_OVER');
    this.onChange(lease);
    return true;
  }

  handBack(tabId: string): boolean {
    const lease = this.leases.get(tabId);
    if (lease?.mode !== 'human_takeover') return false;
    lease.leaseEpoch += 1;
    lease.mode = 'agent';
    lease.dirtySinceSnapshot = true;
    this.onChange(lease);
    return true;
  }

  stopControl(tabId: string): boolean {
    const lease = this.leases.get(tabId);
    if (!lease || lease.ownerSessionId === null) return false;
    this.pins.delete(lease.ownerSessionId);
    lease.leaseEpoch += 1;
    lease.mode = 'idle';
    lease.ownerSessionId = null;
    lease.ownerLabel = null;
    lease.dirtySinceSnapshot = true;
    lease.activeActionAbort?.abort('CONTROL_STOPPED');
    this.onChange(lease);
    return true;
  }

  /** Turn end: drops to `idle` without losing the pin. */
  pause(sessionId: string): void {
    const tabId = this.pins.get(sessionId);
    const lease = tabId === undefined ? undefined : this.leases.get(tabId);
    if (!lease || (lease.mode !== 'agent' && lease.mode !== 'credential_fill')) return;
    lease.leaseEpoch += 1;
    lease.mode = 'idle';
    lease.dirtySinceSnapshot = true;
    lease.activeActionAbort?.abort('CONTROL_STOPPED');
    this.onChange(lease);
  }

  /** Blocks every other call on the tab while the user is prompted for a secret. */
  beginCredentialFill(ticket: BrowserActionTicket): BrowserActionTicket {
    this.assertCurrent(ticket);
    const lease = this.leases.get(ticket.tabId) as MutableLease;
    lease.leaseEpoch += 1;
    lease.mode = 'credential_fill';
    this.onChange(lease);
    return { ...ticket, expectedEpoch: lease.leaseEpoch, mode: 'credential_fill' };
  }

  /** Returns control to the agent, unless the user took over or stopped it meanwhile. */
  endCredentialFill(ticket: BrowserActionTicket): void {
    const lease = this.leases.get(ticket.tabId);
    if (lease?.mode !== 'credential_fill' || lease.leaseEpoch !== ticket.expectedEpoch) return;
    lease.leaseEpoch += 1;
    lease.mode = 'agent';
    this.onChange(lease);
  }

  /** Forgets a closed tab after aborting whatever ran on it. */
  dropTab(tabId: string): void {
    this.stopControl(tabId);
    this.leases.delete(tabId);
  }
}
