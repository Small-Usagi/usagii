import type {
  ApprovalPolicyEngine,
  ApprovalRequestInput,
  ApprovalResolution,
  PendingApprovalRecord,
} from './approvals';

/**
 * Asks for an approval that signals can end as well as the card in the chat: `cancel` takes the question back, and
 * `yes` is the user's own yes from somewhere else, for this one time. Whatever comes first counts.
 */
export async function requestApprovalWithSignals(
  approvals: Pick<ApprovalPolicyEngine, 'requestApproval' | 'resolveRequest' | 'cancelRequest'>,
  request: ApprovalRequestInput & { readonly requestId: string },
  signals: { readonly cancel: AbortSignal; readonly yes?: AbortSignal | undefined },
  onRequested: (record: PendingApprovalRecord) => void,
): Promise<ApprovalResolution> {
  const { requestId, threadId } = request;
  const cancel = () => approvals.cancelRequest(requestId, 'stop');
  const allow = () => approvals.resolveRequest(requestId, 'allow_once', threadId);
  signals.cancel.addEventListener('abort', cancel, { once: true });
  signals.yes?.addEventListener('abort', allow, { once: true });
  try {
    return await approvals.requestApproval(request, {
      onRequested: (record) => {
        onRequested(record);
        if (signals.cancel.aborted) {
          cancel();
          return;
        }
        // The yes came before the card was there.
        if (signals.yes?.aborted) allow();
      },
    });
  } finally {
    signals.cancel.removeEventListener('abort', cancel);
    signals.yes?.removeEventListener('abort', allow);
  }
}
