import type { SemanticUiTool } from '../genui/catalog-compiler';

/** Capabilities reported by probing an adapter before dispatch (blueprint §5). */
export interface AdapterCapabilities {
  readonly routeKind: 'officialBinary' | 'directKey' | 'local';
  readonly observableTurnEnd: boolean;
  readonly toolIntents: boolean;
  readonly enforceableReadOnly: boolean;
  readonly modelSelection: boolean;
  readonly systemPrefixControl: boolean;
  readonly images: boolean;
  readonly usage: boolean;
  readonly nativeApprovals: boolean;
}

export interface TurnInput {
  readonly turnId: string;
  readonly prompt: string;
  readonly seed?: number;
  /** Pictures the user attached, in message order; the prompt marks each one with `[image: <label>]`. */
  readonly images?: readonly TurnImage[];
}

export interface TurnImage {
  readonly mediaType: string;
  readonly dataBase64: string;
  readonly label: string;
}

/** Prior whole-turn messages used for bounded conversation context (direct-key adapters). */
export interface ContextMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly pinned?: boolean;
}

export interface TurnPolicy {
  readonly mode: 'ask' | 'plan' | 'build' | 'review';
  readonly maxTokens?: number;
  /** Optional fixed instruction override; adapters without system-prefix control ignore it. */
  readonly instructions?: string;
  /** Optional prior turns; bounded by the adapter to the newest whole turns within 32 KiB. */
  readonly context?: readonly ContextMessage[];
  /** Newly submitted UI answers, sent even when the harness retains its own history. */
  readonly uiAnswerDelta?: readonly string[];
  /** Optional one-shot full-fidelity handoff replay prefix injected on first turn after switch. */
  readonly handoffPrefix?: string;
  /** Optional gated MCP server definitions passed on session creation. */
  readonly mcpServers?: ReadonlyArray<
    | {
        readonly type?: 'stdio';
        readonly name: string;
        readonly command: string;
        readonly args: readonly string[];
        readonly env?: Readonly<Record<string, string>>;
      }
    | {
        readonly type: 'http';
        readonly name: string;
        readonly url: string;
        readonly headers?: Readonly<Record<string, string>>;
        readonly command?: undefined;
        readonly args?: undefined;
        readonly env?: undefined;
      }
  >;
  readonly isCrossProviderSwitch?: boolean;
  /** Optional frozen Tier 2 semantic UI tool schemas injected for guided-tools turns. */
  readonly genUiTools?: readonly SemanticUiTool[];
  /** Optional single-model semantic tool executor wired to GenUiToolBridge. */
  readonly executeSemanticTool?: (input: {
    readonly callId: string;
    readonly toolName: string;
    readonly rawArguments: string;
    readonly signal: AbortSignal;
  }) => Promise<Record<string, unknown>>;
  /** Optional tool-boundary hook draining mid-stream steering notes without aborting the stream. */
  readonly drainSteerNotes?: () => string | null;
}

export type AdapterEvent =
  | { readonly kind: 'text'; readonly text: string; readonly tokenIndex: number }
  | { readonly kind: 'thought'; readonly text: string; readonly ordinal: number }
  | {
      readonly kind: 'tool_call';
      readonly sessionId: string;
      readonly toolCallId: string;
      readonly ordinal: number;
      readonly title: string;
      readonly toolKind: string;
      readonly status: 'pending' | 'in_progress' | 'completed' | 'failed';
      readonly summary?: string;
      readonly paths?: readonly string[];
      readonly urls?: readonly string[];
      readonly query?: string;
      readonly command?: string;
      readonly description?: string;
      /** The subagent a call starts, and the model it runs on. */
      readonly agent?: string;
      readonly model?: string;
    }
  | {
      readonly kind: 'tool_call_update';
      readonly sessionId: string;
      readonly toolCallId: string;
      readonly ordinal: number;
      readonly status: 'pending' | 'in_progress' | 'completed' | 'failed';
      readonly title?: string;
      /** Compact, trimmed display summary (at most 4 KiB). */
      readonly summary?: string;
      /**
       * Full tool output (path-redacted, at most `MAX_TOOL_OUTPUT_BYTES` = 256 KiB, head + tail kept
       * around a truncation marker beyond that). Present only when it differs from `summary`.
       */
      readonly output?: string;
      readonly exitCode?: number;
      readonly paths?: readonly string[];
      readonly urls?: readonly string[];
      readonly query?: string;
      readonly command?: string;
      readonly description?: string;
      /** The subagent a call starts, and the model it runs on. */
      readonly agent?: string;
      readonly model?: string;
    }
  | {
      readonly kind: 'plan';
      readonly sessionId: string;
      readonly ordinal: number;
      readonly entries: readonly {
        readonly content: string;
        readonly status: 'pending' | 'in_progress' | 'completed';
        readonly priority: 'high' | 'medium' | 'low';
      }[];
    }
  | {
      readonly kind: 'approval_requested';
      readonly requestId: string;
      readonly sessionId: string;
      readonly toolCallId: string;
      readonly toolKey: string;
      readonly title: string;
      readonly toolKind: string;
    }
  | {
      readonly kind: 'approval_resolved';
      readonly requestId: string;
      readonly decision: 'reject_once' | 'allow_once' | 'allow_tool_in_thread';
      readonly reason: string;
    }
  | {
      /** The agent named its own session (ACP `session_info_update` with a title). */
      readonly kind: 'session_info';
      readonly sessionId: string;
      readonly title: string;
    }
  | {
      readonly kind: 'unknown_update';
      readonly sessionId: string;
      readonly ordinal: number;
      readonly variant: string;
    }
  | {
      readonly kind: 'done';
      readonly reason: 'completed' | 'stopped';
      readonly usage?: UsageReport;
    };

export interface StopStatus {
  readonly stopped: boolean;
  readonly reason: 'requested' | 'already_done';
}

export interface UsageReport {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  /** Input of the last prompt, when the turn had several and `inputTokens` is their sum. */
  readonly contextTokens?: number;
  readonly provenance: 'reported' | 'estimated' | 'unavailable';
}

export interface SettleResult {
  readonly outcome: 'completed' | 'stopped';
  readonly observedEffects: readonly string[];
  readonly usage: UsageReport;
}

/** Adapter lifecycle boundary (blueprint §5). */
export interface AdapterContract {
  probe(): Promise<AdapterCapabilities>;
  start(turnInput: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent>;
  requestStop(): Promise<StopStatus>;
  settle(): Promise<SettleResult>;
  /**
   * Forwards a person's rename to the agent's session. Resolves `false` (nothing sent) unless the
   * agent advertised the capability. Absent on adapters without agent-side sessions.
   */
  setSessionTitle?(title: string): Promise<boolean>;
  /**
   * Interrupts the running agent for a message from the user, in the same turn. `false` when it
   * can't now. `take` is called once the agent is ready for the message, or never when the turn ends
   * first; a message that isn't taken stays queued and starts the next turn.
   */
  steer?(take: () => string | null): boolean;
  /**
   * Whether the latest `start()` got as far as sending its prompt. `false` after a stop while the
   * session was still opening: that session holds neither the prompt nor a handoff.
   */
  readonly promptSent?: boolean;
}
