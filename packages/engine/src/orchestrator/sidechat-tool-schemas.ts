import { SIDECHAT_QUOTE_MAX_BYTES } from '@usagii/shared';
import type { SideChatBridgeToolName } from './mcp-spawn-bridge';

const SIDECHAT_MCP_TOOL_DESCRIPTORS = {
  open_side_chat: Object.freeze({
    name: 'open_side_chat' as const,
    description:
      'Opens a new Side chat tab beside Main Chat on its own engine thread, so Main keeps running. Optionally pin a quote (a passage the side chat is about) on top, and pass a first prompt to start it immediately.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: {
          type: 'string',
          minLength: 1,
          maxLength: 120,
          description: 'Optional title for the side chat thread.',
        },
        quote: {
          type: 'string',
          minLength: 1,
          maxLength: SIDECHAT_QUOTE_MAX_BYTES,
          description:
            'Optional passage to pin on top of the side chat; the first prompt carries it as a quote.',
        },
        prompt: {
          type: 'string',
          minLength: 1,
          maxLength: 16384,
          description: 'Optional first prompt to send in the side chat.',
        },
      },
    },
  }),
  send_side_chat: Object.freeze({
    name: 'send_side_chat' as const,
    description:
      'Sends a follow-up prompt to an existing side chat threadId (queuing if busy) and focuses its tab.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['threadId', 'prompt'],
      properties: {
        threadId: {
          type: 'string',
          minLength: 1,
          maxLength: 64,
          description: 'UUID of the existing side chat thread.',
        },
        prompt: {
          type: 'string',
          minLength: 1,
          maxLength: 16384,
          description: 'Message to send to the side chat thread.',
        },
      },
    },
  }),
  open_subagent_pane: Object.freeze({
    name: 'open_subagent_pane' as const,
    description:
      'Opens or focuses the Subagent Side Chat pane in the right split, optionally targeting a specific subagent runId.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
          description: 'Optional subagent runId to focus in the subagent pane.',
        },
      },
    },
  }),
} as const;

/** Returns frozen MCP tool descriptors for the requested side-chat/pane tools. */
export function buildSideChatMcpTools(names: readonly SideChatBridgeToolName[]) {
  return names.map((name) => SIDECHAT_MCP_TOOL_DESCRIPTORS[name]);
}

/**
 * Formats a pinned Side chat quote as the `> `-quoted block a first prompt starts with. Mirrors
 * `formatAnchoredPassageQuote` in `packages/ui/src/lib/passage-anchor.ts`, so the Side chat pane strips
 * the block from the first turn and shows only the prompt under the quote card.
 */
export function formatSideChatQuoteBlock(quote: string): string {
  const lines = quote
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return `${lines}\n\n`;
}
