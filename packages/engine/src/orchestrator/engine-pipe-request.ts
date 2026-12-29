import net from 'node:net';
import { decodeMessage, encodeMessage, type Message } from '@usagii/shared';

/**
 * Sends one authenticated frame over a fresh engine pipe connection and resolves with the first
 * reply whose id matches (`accept` maps it; `undefined` keeps waiting), ignoring unsolicited
 * broadcasts (`subagent.update`, `ui_spec_patch`, `queue.updated`, ...). The connection is
 * destroyed on settle; `signal` destroys it early (the engine sees the close and cancels).
 */
export function requestEnginePipe<T>(input: {
  readonly pipeName: string;
  readonly message: Message;
  readonly accept: (msg: Message) => T | undefined;
  readonly timeoutMs?: number;
  readonly timeoutMessage?: string;
  readonly closedMessage: string;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => T;
}): Promise<T> {
  const wire = `${encodeMessage(input.message)}\n`;
  return new Promise<T>((resolveReply, rejectReply) => {
    let settled = false;
    const socket = net.createConnection(input.pipeName);
    const timer =
      input.timeoutMs !== undefined
        ? setTimeout(() => {
            finishError(new Error(input.timeoutMessage ?? 'engine pipe request timed out'));
          }, input.timeoutMs)
        : undefined;

    const onSignal = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (input.onAbort) resolveReply(input.onAbort());
      else rejectReply(new Error('engine pipe request aborted'));
    };

    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      input.signal?.removeEventListener('abort', onSignal);
      socket.removeAllListeners();
      socket.destroy();
    };

    const finishOk = (reply: T): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveReply(reply);
    };

    const finishError = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectReply(err);
    };

    if (input.signal?.aborted) {
      onSignal();
      return;
    }
    input.signal?.addEventListener('abort', onSignal, { once: true });

    socket.on('connect', () => {
      socket.write(wire);
    });

    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      chunks.push(bytes);
      if (!bytes.includes(0x0a)) return;
      let merged = chunks.length === 1 ? (chunks[0] as Buffer) : Buffer.concat(chunks);
      chunks.length = 0;
      let nl = merged.indexOf(0x0a);
      while (nl !== -1) {
        const line = merged.subarray(0, nl).toString('utf8').trim();
        merged = merged.subarray(nl + 1);
        if (line.length > 0) {
          let msg: Message | undefined;
          try {
            msg = decodeMessage(line);
          } catch {
            msg = undefined;
          }
          if (msg !== undefined && msg.id === input.message.id) {
            const mapped = input.accept(msg);
            if (mapped !== undefined) {
              finishOk(mapped);
              return;
            }
          }
        }
        nl = merged.indexOf(0x0a);
      }
      if (merged.length > 0) chunks.push(merged);
    });

    socket.on('error', (err) => finishError(err));
    socket.on('close', () => {
      if (!settled) finishError(new Error(input.closedMessage));
    });
  });
}
