import { randomUUID } from 'node:crypto';
import {
  type AutomationBridgeToolName,
  PROTOCOL_VERSION,
  type RecallBridgeToolName,
} from '@usagii/shared';
import { requestEnginePipe } from './engine-pipe-request';
import { isRecallBridgeTool } from './recall-tool-schemas';

/** A bridge tool whose answer is plain text: the automation tools and the chat lookup. */
export type TextBridgeToolName = AutomationBridgeToolName | RecallBridgeToolName;

export interface TextToolRequest {
  readonly tool: TextBridgeToolName;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface TextToolReply {
  readonly ok: boolean;
  readonly text: string;
}

export type TextToolTransport = (request: TextToolRequest) => Promise<TextToolReply>;

/** Accepts `undefined` or a plain object; rejects arrays, null, and primitives. */
export function parseTextToolArgs(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined) return {};
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

/** Sends one authenticated call of a text tool over the engine pipe. */
export function callEngineTextTool(input: {
  readonly pipeName: string;
  readonly token: string;
  readonly request: TextToolRequest;
}): Promise<TextToolReply> {
  const { tool, arguments: args } = input.request;
  const frame = { v: PROTOCOL_VERSION as 1, id: `tt-${randomUUID().slice(0, 24)}` };
  const call = { token: input.token, arguments: { ...args } };
  return requestEnginePipe<TextToolReply>({
    pipeName: input.pipeName,
    message: isRecallBridgeTool(tool)
      ? { ...frame, type: 'context.recall.call', payload: { ...call, tool } }
      : { ...frame, type: 'automations.bridge.call', payload: { ...call, tool } },
    timeoutMs: 30_000,
    timeoutMessage: `${tool} timed out`,
    closedMessage: `engine pipe closed before ${tool} answered`,
    accept: (msg) => {
      if (msg.type === 'automations.bridge.result' || msg.type === 'context.recall.result') {
        return msg.payload;
      }
      return msg.type === 'error' ? { ok: false, text: msg.payload.message } : undefined;
    },
  });
}
