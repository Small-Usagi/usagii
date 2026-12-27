import type { JSX } from '@solidjs/web';
import { createMemo, Show, untrack, useContext } from 'solid-js';
import {
  type ApprovalGatePayload,
  ensureDefaultChatInlineBlocks,
} from '../../features/chat/ChatInlineBlocks';
import type { ChatSession } from '../../lib/chat-session';
import { InlineBlockHost } from '../../primitives/inline-block/InlineBlockHost';
import {
  type InlineBlockRegistry,
  inlineBlockRegistry,
} from '../../registries/inlineBlockRegistry';
import { InlineApprovalsContext } from './inline-approvals';

/** Requests the reader can't answer in the conversation right now, docked on the composer. Empty otherwise. */
export function ApprovalDock(props: {
  readonly session: ChatSession;
  readonly inlineBlocks?: InlineBlockRegistry;
}): JSX.Element {
  const inline = useContext(InlineApprovalsContext);
  const registry = (): InlineBlockRegistry => props.inlineBlocks ?? inlineBlockRegistry;
  ensureDefaultChatInlineBlocks(untrack(registry));
  const items = createMemo(() =>
    props.session.pendingApprovals().filter((item) => !inline?.onScreen(item.requestId)),
  );
  return (
    <Show when={items().length > 0}>
      <div class="ura-chat-column ura-chat-composer-dock">
        <InlineBlockHost<ApprovalGatePayload>
          id="pending-approvals"
          kind="approval-gate"
          registry={registry()}
          payload={{
            items: items(),
            asksEveryTime: props.session.permission() === 'always',
            onRespond: (requestId, decision) => {
              void props.session.respondToApproval(requestId, decision);
            },
          }}
        />
      </div>
    </Show>
  );
}
