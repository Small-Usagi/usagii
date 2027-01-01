import type { AdapterEvent } from '../adapters/contract';

type ToolEvent = Extract<AdapterEvent, { kind: 'tool_call' | 'tool_call_update' }>;

/** What a saved `tool.call` or `tool.update` says about the call's input; only what the harness sent. */
export function toolInputPayload(ev: ToolEvent) {
  return {
    ...(ev.urls?.length ? { urls: ev.urls } : {}),
    ...(ev.query ? { query: ev.query } : {}),
    ...(ev.command ? { command: ev.command } : {}),
    ...(ev.description ? { description: ev.description } : {}),
    ...(ev.agent ? { agent: ev.agent } : {}),
    ...(ev.model ? { model: ev.model } : {}),
  };
}
