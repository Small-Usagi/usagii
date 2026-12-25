import { type ClipboardSafeReadResult, ClipboardSafeReadResultSchema } from '@usagii/shared';
import type { EngineTransport, PayloadOf } from './transport';

/** Clipboard error chip and session recap (`clipboard.*`, `recap.*`). */
export interface DailyDriverIpc {
  /** The host's privacy-checked clipboard read; `lastSequence` makes an unchanged clipboard free. */
  readClipboardSafe(lastSequence: number): Promise<ClipboardSafeReadResult>;
  inspectClipboardError(
    input: PayloadOf<'clipboard.inspectError'>,
  ): Promise<PayloadOf<'clipboard.inspectError.result'>>;
  dismissClipboardError(hash: string): Promise<PayloadOf<'clipboard.inspectError.result'>>;
  getSessionRecap(threadId: string): Promise<PayloadOf<'recap.result'>>;
  dismissSessionRecap(threadId: string, fingerprint: string): Promise<PayloadOf<'recap.result'>>;
}

export function createDailyDriverIpc(transport: EngineTransport): DailyDriverIpc {
  const { invoke, request } = transport;

  return {
    async readClipboardSafe(lastSequence) {
      return ClipboardSafeReadResultSchema.parse(
        await invoke('clipboard_read_safe', { lastSequence }),
      );
    },

    inspectClipboardError(input) {
      return request('clipboard.inspectError', input, 'clipboard.inspectError.result');
    },

    dismissClipboardError(hash) {
      return request('clipboard.dismissError', { hash }, 'clipboard.inspectError.result');
    },

    getSessionRecap(threadId) {
      return request('recap.get', { threadId }, 'recap.result');
    },

    dismissSessionRecap(threadId, fingerprint) {
      return request('recap.dismiss', { threadId, fingerprint }, 'recap.result');
    },
  };
}
