import type { EngineTransport, PayloadOf } from './transport';

/** Rewinding a session's files (and messages) and taking a rewind back. Optional for test doubles. */
export interface RewindIpc {
  rewindTurn?(input: PayloadOf<'turn.rewind'>): Promise<PayloadOf<'turn.rewind.result'>>;
  /** Takes the thread's newest rewind back. */
  undoRewind?(threadId: string): Promise<PayloadOf<'turn.rewind.undo.result'>>;
  rewindSymbol?(
    input: PayloadOf<'turn.rewind.symbol'>,
  ): Promise<PayloadOf<'turn.rewind.symbol.result'>>;
  /** Turn ids with captured pre-edit files (the only turns a rewind can restore). */
  listCheckpoints?(threadId: string): Promise<PayloadOf<'checkpoint.list.result'>>;
}

export function createRewindIpc({ request }: Pick<EngineTransport, 'request'>) {
  return {
    rewindTurn: (input) => request('turn.rewind', input, 'turn.rewind.result'),
    undoRewind: (threadId) => request('turn.rewind.undo', { threadId }, 'turn.rewind.undo.result'),
    rewindSymbol: (input) => request('turn.rewind.symbol', input, 'turn.rewind.symbol.result'),
    listCheckpoints: (threadId) =>
      request('checkpoint.list', { threadId }, 'checkpoint.list.result'),
  } satisfies RewindIpc;
}
