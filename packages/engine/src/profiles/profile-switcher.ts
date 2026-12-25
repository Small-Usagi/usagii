import type { ProfileSwitchResult, ProfileSwitchWhen, ProfileWork } from '@usagii/shared';
import { AppError } from '../app/router';
import type { ProfileCatalog } from './profile-catalog';

const POLL_MS = 1_000;
/** Between two queued messages a chat is idle for a moment, so one quiet look isn't enough. */
const QUIET_LOOKS = 2;
/** The host stops this engine within seconds. Still running after this long means it could not. */
const RESTART_LIMIT_MS = 20_000;

export interface ProfileSwitcherDeps {
  readonly catalog: Pick<ProfileCatalog, 'openId' | 'dbPath' | 'setActive'>;
  /** What a switch would stop right now. */
  readonly work: () => ProfileWork;
  /** Asks the desktop host to restart the engine and reload the window. */
  readonly restart: () => Promise<unknown>;
  readonly onChange: () => void;
  readonly pollMs?: number;
  readonly restartLimitMs?: number;
}

/**
 * @primitive ProfileSwitcher
 * @invariants
 * - Only the user starts a switch. Nothing is stopped before the user chose it: `ask` reports the running work and
 *   changes nothing, `finished` waits for the chats, `now` stops everything.
 * - Waiting is for chats. An open terminal never finishes by itself, so it is closed when the switch happens.
 * - One switch at a time. A new choice replaces a waiting one; `cancel` ends it.
 * - The next start is pointed at the other profile only right before the restart, and back again when the restart
 *   doesn't happen.
 * @consumers `registerProfilesFeature`, `packages/engine/test/profile-switcher.test.ts`
 */
export class ProfileSwitcher {
  private target: string | undefined;
  private restarting = false;
  private poll: ReturnType<typeof setInterval> | undefined;
  private limit: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: ProfileSwitcherDeps) {}

  /** The profile that opens when the running chats are finished. */
  get waitingFor(): string | undefined {
    return this.target;
  }

  async switchTo(id: string, when: ProfileSwitchWhen): Promise<ProfileSwitchResult> {
    // Throws for a profile that doesn't exist.
    this.deps.catalog.dbPath(id);
    if (this.restarting) throw new AppError('already_switching');
    if (id === this.deps.catalog.openId) {
      this.cancel();
      return { status: 'open' };
    }
    const work = this.deps.work();
    if (when === 'ask' && (work.chats.length > 0 || work.terminals > 0)) {
      return { status: 'busy', work };
    }
    if (when === 'finished' && work.chats.length > 0) {
      this.wait(id);
      return { status: 'waiting' };
    }
    await this.go(id);
    return { status: 'switching' };
  }

  /** Stops waiting. A restart that has begun can't be called back. */
  cancel(): void {
    if (this.target === undefined) return;
    this.stopWaiting();
    this.deps.onChange();
  }

  dispose(): void {
    this.stopWaiting();
    clearTimeout(this.limit);
  }

  private wait(id: string): void {
    this.stopWaiting();
    this.target = id;
    let quiet = 0;
    this.poll = setInterval(() => {
      quiet = this.deps.work().chats.length > 0 ? 0 : quiet + 1;
      if (quiet < QUIET_LOOKS) return;
      this.go(id).catch(() => undefined);
    }, this.deps.pollMs ?? POLL_MS);
    this.deps.onChange();
  }

  private stopWaiting(): void {
    clearInterval(this.poll);
    this.poll = undefined;
    this.target = undefined;
  }

  private async go(id: string): Promise<void> {
    const waited = this.target !== undefined;
    this.stopWaiting();
    this.restarting = true;
    const undo = (): void => {
      clearTimeout(this.limit);
      this.restarting = false;
      this.deps.catalog.setActive(this.deps.catalog.openId);
    };
    try {
      this.deps.catalog.setActive(id);
      await this.deps.restart();
      this.limit = setTimeout(() => {
        try {
          undo();
        } catch (error) {
          console.error('usagii-engine: could not undo the profile switch', error);
        }
      }, this.deps.restartLimitMs ?? RESTART_LIMIT_MS);
    } catch {
      undo();
      throw new AppError('switch_failed');
    } finally {
      if (waited) this.deps.onChange();
    }
  }
}
