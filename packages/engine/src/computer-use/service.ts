import { type McpRelayServer, mcpRelayEntry } from '../mcp/relay';
import type { McpTurn } from '../mcp/service';
import { COMPUTER_SERVER } from './tools';
import { ComputerTurn, type ComputerTurnInput, type ComputerUseDeps } from './turn';

export type { ComputerTurnInput } from './turn';

/**
 * @primitive ComputerUseService
 * @invariants
 * - The tools for other apps' windows, and the only thing that calls the host's `computer.*` requests. Settings are
 *   read again for every call, so switching computer use off, to "Only look", or an app to "Never" works at once.
 * - An app is its program file as the host reports it, with its folder, never a window title. An app without a rule,
 *   or on "Ask first", asks once per chat, and again when it may control what it could only look at. "Full access"
 *   doesn't skip that.
 * - Blocked apps are not even listed. Usagii itself never is: the host leaves it out and refuses it.
 * - One chat controls the computer at a time, until its turn ends.
 * - When the user steps in, control ends until they let the agent go on, and the agent has to look again
 *   (`ComputerTurn`, `ComputerControl`).
 * - Text from a window is handed over as content, marked as not being instructions, with secrets masked.
 * @consumers `DurableChatService`, `packages/engine/test/computer-use.test.ts`
 */
export class ComputerUseService {
  /** `<look|control>:<program path>` per chat. Kept in memory: after a restart, Usagii asks again. */
  private readonly allowed = new Map<string, Set<string>>();
  private controller: object | null = null;

  constructor(
    private readonly deps: ComputerUseDeps & {
      readonly relay: Pick<McpRelayServer, 'open' | 'listen' | 'pipeName'>;
    },
  ) {}

  /** Whether a turn that starts now gets the tools. */
  async isOn(root: string | null): Promise<boolean> {
    const { enabled } = await this.deps.settings(root);
    if (enabled) await this.deps.relay.listen();
    return enabled;
  }

  /** The user deleted the chat. */
  forget(threadId: string): void {
    this.allowed.delete(threadId);
  }

  openTurn(input: ComputerTurnInput): McpTurn {
    const allowed = () => this.allowed.get(input.threadId) ?? new Set<string>();
    const turn = new ComputerTurn(this.deps, input, {
      isAllowed: (key) => allowed().has(key),
      allow: (key) => {
        this.allowed.set(input.threadId, allowed().add(key));
      },
      knowsAnother: ({ app, path }) => {
        const suffix = `\\${app.toLowerCase()}.exe`;
        const own = `:${path.toLowerCase()}`;
        return [...allowed()].some((key) => {
          const lower = key.toLowerCase();
          return lower.endsWith(suffix) && !lower.endsWith(own);
        });
      },
      take: (who) => {
        this.controller ??= who;
        return this.controller === who;
      },
      release: (who) => {
        if (this.controller === who) this.controller = null;
      },
    });
    const { relay } = this.deps;
    const handle = relay.open(() => turn.session());
    return {
      entries: [
        mcpRelayEntry({ name: COMPUTER_SERVER, pipeName: relay.pipeName, token: handle.token }),
      ],
      asksItself: (title) =>
        new RegExp(`^(?:mcp__${COMPUTER_SERVER}__|${COMPUTER_SERVER}[_./:]+ ?)[\\w.-]+$`, 'i').test(
          title.trim(),
        ),
      close: () => {
        handle.close();
        turn.end();
      },
    };
  }
}
