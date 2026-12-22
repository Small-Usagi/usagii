import { randomBytes } from 'node:crypto';
import type { BrowserCredentialFieldKind } from '@usagii/shared';
import { BrowserControlError } from './control-lease';
import type { BrowserCdp, IsolatedWorld, NodeAddress } from './isolated-world';
import {
  clearField,
  fieldHolds,
  fillAtomically,
  focusTarget,
  inspectCredentialTarget,
  revealTarget,
  type TargetInspection,
} from './page-functions';

/** The exact place a staged secret may be written. */
export interface CredentialBinding extends NodeAddress {
  readonly sessionId: string;
  readonly tabId: string;
  readonly expectedOrigin: string;
}

export interface CredentialFillReceipt {
  readonly status: 'filled';
  readonly fieldKind: BrowserCredentialFieldKind;
  readonly origin: string;
}

interface EphemeralCredentialEntry {
  readonly binding: CredentialBinding;
  secret: Uint8Array | null;
  expiresAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

export const CREDENTIAL_TTL_MS = 60_000;
export const MAX_CREDENTIAL_BYTES = 512;

const mismatch = (): BrowserControlError =>
  new BrowserControlError(
    'CREDENTIAL_BINDING_MISMATCH',
    'The field changed while the user was prompted. Nothing was filled.',
  );

function sameBinding(a: CredentialBinding, b: CredentialBinding): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.tabId === b.tabId &&
    a.frameId === b.frameId &&
    a.backendNodeId === b.backendNodeId &&
    a.expectedOrigin === b.expectedOrigin
  );
}

/**
 * @primitive EphemeralCredentialStore
 * @invariants
 * - Memory only. A handle accepts one secret, is bound to
 *   `(sessionId, tabId, frameId, backendNodeId, expectedOrigin)`, and is removed by its first
 *   `consume` whether or not the binding matches.
 * - A staged secret lives at most 60 s, and every removal path zero-fills its bytes. The one string
 *   decoded for CDP cannot be wiped (JavaScript strings are immutable); it is dropped after the fill.
 * @consumers `BrowserAgentService`, `main.ts` (private-pipe op 4),
 * `packages/engine/test/browser-credential-fill.test.ts`
 */
export class EphemeralCredentialStore {
  private readonly entries = new Map<string, EphemeralCredentialEntry>();

  constructor(private readonly now: () => number = Date.now) {}

  open(binding: CredentialBinding): string {
    const ref = `browser:${randomBytes(16).toString('hex')}`;
    this.entries.set(ref, { binding, secret: null, expiresAt: Number.POSITIVE_INFINITY });
    return ref;
  }

  /** Accepts the secret for an open handle once. The caller still owns and wipes `bytes`. */
  stage(ref: string, bytes: Uint8Array): boolean {
    const entry = this.entries.get(ref);
    if (!entry || entry.secret || bytes.length < 1 || bytes.length > MAX_CREDENTIAL_BYTES) {
      return false;
    }
    try {
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return false;
    }
    entry.secret = bytes.slice();
    entry.expiresAt = this.now() + CREDENTIAL_TTL_MS;
    entry.timer = setTimeout(() => this.burn(ref), CREDENTIAL_TTL_MS);
    entry.timer.unref?.();
    return true;
  }

  /** Removes the handle and returns its bytes, which the caller must zero-fill. */
  consume(ref: string, binding: CredentialBinding): Uint8Array {
    const entry = this.entries.get(ref);
    const secret = entry?.secret;
    if (
      !entry ||
      !secret ||
      this.now() >= entry.expiresAt ||
      !sameBinding(entry.binding, binding)
    ) {
      this.burn(ref);
      throw mismatch();
    }
    this.entries.delete(ref);
    clearTimeout(entry.timer);
    return secret;
  }

  burn(ref: string): void {
    const entry = this.entries.get(ref);
    if (!entry) return;
    this.entries.delete(ref);
    clearTimeout(entry.timer);
    entry.secret?.fill(0);
  }

  clear(): void {
    for (const ref of [...this.entries.keys()]) this.burn(ref);
  }
}

/** Inspects the target before the user is asked for anything; throws unless it is safe to fill. */
export async function verifyCredentialTarget(
  world: IsolatedWorld,
  cdp: BrowserCdp,
  node: NodeAddress,
): Promise<TargetInspection> {
  await world.callOn(cdp, node, revealTarget);
  const target = await world.callOn(cdp, node, inspectCredentialTarget);
  const frames = await world.frames(cdp);
  const topOrigin = frames.find((frame) => frame.parentId === undefined)?.origin;
  const refuse = (why: string): never => {
    throw new BrowserControlError(
      'CREDENTIAL_TARGET_REJECTED',
      `The field cannot be filled: ${why}.`,
    );
  };
  if (!target.ok) return refuse(target.why ?? 'not editable');
  if (!/^https?:\/\//.test(target.origin)) return refuse('the page has no verifiable origin');
  // The prompt names one origin; a frame from anywhere else must not borrow the page's identity.
  if (!target.topLevel && target.origin !== topOrigin)
    return refuse('it is in a cross-origin frame');
  return target;
}

/**
 * @primitive fillStagedCredential
 * @invariants
 * - Burns the handle first, then re-inspects the node: any change of origin, node, visibility or
 *   editability writes nothing and returns `CREDENTIAL_BINDING_MISMATCH`.
 * - The value is set atomically without key events. Only when the page rejects it does the engine
 *   select the field and issue one `Input.insertText`, after confirming that the field has focus.
 * - `beforeWrite` runs before the first byte is written, so redaction and tainting always precede
 *   exposure. After any failed or interrupted write the field is emptied.
 * - Secret bytes are zero-filled in `finally`. Errors never include page text.
 * @consumers `BrowserAgentService`, `packages/engine/test/browser-credential-fill.test.ts`
 */
export async function fillStagedCredential(input: {
  readonly world: IsolatedWorld;
  /** Lease-gated CDP: throws as soon as the user takes over. */
  readonly cdp: BrowserCdp;
  /** Ungated CDP, used only to empty the field after an interrupted write. */
  readonly cleanupCdp: BrowserCdp;
  readonly store: EphemeralCredentialStore;
  readonly ref: string;
  readonly binding: CredentialBinding;
  readonly beforeWrite: (secret: string) => void;
}): Promise<void> {
  const { world, cdp, binding } = input;
  const bytes = input.store.consume(input.ref, binding);
  let writing = false;
  let filled = false;
  try {
    const target = await world.callOn(cdp, binding, inspectCredentialTarget).catch((error) => {
      if (error instanceof BrowserControlError && error.code === 'STALE_REF') throw mismatch();
      throw error;
    });
    if (!target.ok || target.origin !== binding.expectedOrigin) throw mismatch();
    const secret = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    input.beforeWrite(secret);
    writing = true;
    const result = await world.callOn(cdp, binding, fillAtomically, secret, binding.expectedOrigin);
    if (result === 'binding_mismatch') {
      writing = false;
      throw mismatch();
    }
    if (result === 'not_accepted') await insertAsOneEdit(world, cdp, binding, secret);
    filled = true;
  } finally {
    bytes.fill(0);
    if (writing && !filled) {
      await world.callOn(input.cleanupCdp, binding, clearField).catch(() => undefined);
    }
  }
}

async function insertAsOneEdit(
  world: IsolatedWorld,
  cdp: BrowserCdp,
  binding: CredentialBinding,
  secret: string,
): Promise<void> {
  const target = await world.callOn(cdp, binding, inspectCredentialTarget).catch((error) => {
    if (error instanceof BrowserControlError && error.code === 'STALE_REF') throw mismatch();
    throw error;
  });
  if (!target.ok || target.origin !== binding.expectedOrigin) throw mismatch();
  if (await world.callOn(cdp, binding, focusTarget, true)) {
    await cdp.callCdp('Input.insertText', { text: secret });
    if (await world.callOn(cdp, binding, fieldHolds, secret)) return;
  }
  throw new BrowserControlError('CREDENTIAL_FILL_REJECTED', 'The page did not accept the value.');
}
