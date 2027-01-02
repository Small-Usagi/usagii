import type { EngineTransport, PayloadOf } from './transport';

export interface ApprovalIpc {
  listApprovals(threadId: string): Promise<PayloadOf<'approval.list.result'>['pending']>;
  listPendingQuestions?(threadId: string): Promise<readonly string[] | undefined>;
  respondApproval(input: PayloadOf<'approval.respond'>): Promise<PayloadOf<'approval.resolved'>>;
  setThreadPermission?(
    input: PayloadOf<'thread.permission.set'>,
  ): Promise<PayloadOf<'thread.permission.result'>>;
}

export function createApprovalIpc(request: EngineTransport['request']): ApprovalIpc {
  return {
    listApprovals: async (threadId: string) =>
      (await request('approval.list', { threadId }, 'approval.list.result')).pending,
    listPendingQuestions: async (threadId: string) =>
      (await request('approval.list', { threadId }, 'approval.list.result')).pendingQuestionIds,
    respondApproval(input: PayloadOf<'approval.respond'>): Promise<PayloadOf<'approval.resolved'>> {
      return request('approval.respond', input, 'approval.resolved');
    },
    setThreadPermission(
      input: PayloadOf<'thread.permission.set'>,
    ): Promise<PayloadOf<'thread.permission.result'>> {
      return request('thread.permission.set', input, 'thread.permission.result');
    },
  };
}
