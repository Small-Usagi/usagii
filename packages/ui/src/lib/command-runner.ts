import type {
  AppCommand,
  AppEventData,
  AppMethodResult,
  ChatPlace,
  SlashCommandDef,
} from '@usagii/shared';
import type { CatalogKey, CatalogParams } from '../i18n/types';
import { AppCallError, type AppRpc } from './app-rpc';
import type { PromptSender } from './prompt-sender';
import { createSyncedSignal } from './sync-signal';

/** Shell commands of a command file that wait for a yes. */
export interface CommandApproval {
  readonly name: string;
  readonly commands: readonly string[];
  /** Whose file they are from, and where it is. */
  readonly origin: AppCommand['origin'];
  readonly file?: string | undefined;
  readonly answer: (run: boolean) => void;
}

/**
 * @primitive commandApproval
 * @invariants `null` while nothing is asked. `AppShell` shows it through the modal registry; closing the window is a
 * no. A second question waits for nothing: it answers the first one with no.
 * @consumers `createCommandRunner`, `registerShellModals.tsx`
 */
const [commandApproval, setCommandApproval] = createSyncedSignal<CommandApproval | null>(null);

export { commandApproval };

export function answerCommandApproval(run: boolean): void {
  const asked = commandApproval();
  setCommandApproval(null);
  asked?.answer(run);
}

const askToRun = (asked: Omit<CommandApproval, 'answer'>): Promise<boolean> =>
  new Promise((answer) => {
    answerCommandApproval(false);
    setCommandApproval(() => ({ ...asked, answer }));
  });

export interface CommandRunnerOptions {
  readonly rpc: AppRpc;
  /** The open chat, and the project whose commands the `/` menu lists. */
  readonly chat: () => ChatPlace;
  readonly project: () => string | null;
  readonly sender: PromptSender;
  readonly notify: (tone: 'info' | 'error', message: string) => void;
  readonly t: (key: CatalogKey, params?: CatalogParams) => string;
}

export interface CommandCall {
  readonly args: string;
  /** The draft that called it, put back when nothing is sent. */
  readonly text: string;
  readonly values?: Readonly<Record<string, string>>;
  /** Shows the filled-in arguments bar again; false when that can't be. */
  readonly reopen?: () => boolean;
}

/** The engine gives a command's shell steps a minute each; a lost answer must not wait forever. */
const RENDER_TIMEOUT_MS = 20 * 60_000;

const ERRORS: Readonly<Record<string, CatalogKey>> = {
  command_denied: 'slash.run.denied',
  no_project: 'slash.run.noProject',
  prompt_too_long: 'slash.run.tooLong',
};

/**
 * @primitive createCommandRunner (a picked `/command` → the message it sends)
 * @invariants
 * - The engine fills in the file (`commands.render`), so it reads and runs what is on disk. Shell commands it wants
 *   a yes for are shown exactly as they will run; no answer, or closing the question, sends nothing.
 * - The message goes to the chat the command was typed in. When another chat is open by then, it waits there as a
 *   draft instead of being sent unseen.
 * - When nothing is sent, the typed command comes back into the draft, or its arguments bar as it was filled in.
 * @consumers `createShellLayout.ts`, `packages/ui/test/custom-slash-commands.test.ts`
 */
export function createCommandRunner(options: CommandRunnerOptions) {
  const { rpc, t, notify } = options;
  const waiting = new Map<string, (event: AppEventData<'commands.rendered'>) => void>();
  const stops = [
    rpc.on('commands.rendered', (event) => waiting.get(event.id)?.(event)),
    rpc.onReconnect(() => {
      for (const [id, settle] of waiting) settle({ id, error: 'failed' });
    }),
  ];

  const render = async (def: Pick<SlashCommandDef, 'name'>, call: CommandCall) => {
    const chat = options.chat();
    const project = options.project();
    const ask = async (
      approved?: readonly string[],
    ): Promise<[AppMethodResult<'commands.render'>, () => Promise<string>]> => {
      const id = crypto.randomUUID();
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Listening before the call: a quick command can finish before its answer is read.
      const later = new Promise<string>((resolve, reject) => {
        waiting.set(id, ({ prompt, error }) => {
          if (prompt === undefined) reject(new AppCallError(error ?? 'failed'));
          else resolve(prompt);
        });
      });
      later.catch(() => undefined);
      // Holds for the first answer too, not only for the message that follows it.
      const expired = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new AppCallError('timeout')), RENDER_TIMEOUT_MS);
      });
      expired.catch(() => undefined);
      const forget = (): void => {
        clearTimeout(timer);
        waiting.delete(id);
      };
      try {
        const answering = rpc.call('commands.render', {
          id,
          chat,
          ...(project ? { project } : {}),
          name: def.name,
          args: call.args,
          ...(call.values ? { values: { ...call.values } } : {}),
          ...(approved ? { approved: [...approved] } : {}),
        });
        const answer = await Promise.race([answering, expired]);
        if (answer.state !== 'running') forget();
        return [answer, () => Promise.race([later, expired]).finally(forget)];
      } catch (error) {
        forget();
        throw error;
      }
    };
    let [answer, later] = await ask();
    while (answer.state === 'ask') {
      const { commands, origin, file } = answer;
      if (!(await askToRun({ name: def.name, commands, origin, file }))) return null;
      [answer, later] = await ask(commands);
    }
    if (answer.state === 'done') return answer.prompt;
    notify('info', t('slash.run.running', { name: def.name }));
    return later();
  };

  return {
    run(def: Pick<SlashCommandDef, 'name'>, call: CommandCall): void {
      const target = options.sender.target();
      const putBack = (): void => {
        if (!call.reopen?.()) target.restore(call.text);
      };
      void render(def, call).then(
        (prompt) => {
          if (prompt === null) putBack();
          else if (!target.send(prompt)) notify('info', t('slash.run.waiting', { name: def.name }));
        },
        (error: unknown) => {
          putBack();
          const code = error instanceof AppCallError ? error.code : '';
          notify('error', t(ERRORS[code] ?? 'slash.run.failed', { name: def.name }));
        },
      );
    },
    dispose(): void {
      for (const stop of stops) stop();
      waiting.clear();
    },
  };
}

export type CommandRunner = ReturnType<typeof createCommandRunner>;
