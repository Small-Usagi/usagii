import type { EngineTransport, PayloadOf } from './transport';

/** How to read a page of a thread: backwards, as a reopening, with its message parts. */
type ThreadPageOptions = Pick<PayloadOf<'thread.open'>, 'beforeSeq' | 'resume' | 'withParts'>;

/** Reading a thread's rows, one page at a time. */
export interface ThreadOpenIpc {
  /** `peek` reads rows only: it never resumes the thread's queued follow-ups. */
  openThread(
    threadId: string,
    afterSeq?: string | null,
    limit?: number,
    peek?: boolean,
    page?: ThreadPageOptions,
  ): Promise<PayloadOf<'thread.snapshot'>>;
}

export function createThreadOpenIpc({ request }: EngineTransport): ThreadOpenIpc {
  return {
    openThread(threadId, afterSeq = null, limit = 16, peek = false, page = {}) {
      return request(
        'thread.open',
        { threadId, afterSeq, limit, ...(peek ? { peek: true } : {}), ...page },
        'thread.snapshot',
      );
    },
  };
}
