import { AcpAuthRequiredError, AcpConnectionClosedError } from '../acp/transport/errors';

/** Maps adapter/ACP exceptions to stable user-facing error codes and messages. */
export function classifyTurnError(err: unknown): { errorCode: string; errorMessage: string } {
  const msg = err instanceof Error ? err.message : '';
  if (
    err instanceof AcpAuthRequiredError ||
    /\b(api[_ -]?key|invalid[_ -]?key|expired[_ -]?(api[_ -]?key|token|credential)|unauthorized|authentication[_ -]?(failed|required)|(?:http|status)\s*(?:401|403))\b/i.test(
      msg,
    )
  ) {
    return {
      errorCode: 'auth_expired',
      errorMessage:
        'API key expired or invalid. Update your credentials in Settings → Providers or re-authenticate this harness.',
    };
  }
  // A plan's own limit, such as "You've hit your 5-hour limit · resets 6am".
  if (/\b(?:hit|reached|exceeded) your\b.{0,40}\blimit\b|\busage limit\b/i.test(msg)) {
    const resets = /\bresets\s+([\w:,()/ ]{1,60})/i.exec(msg)?.[1]?.trim();
    return {
      errorCode: 'rate_limited',
      errorMessage: `You reached your plan's usage limit.${resets ? ` It resets ${resets}.` : ''} You can go on with another harness or model.`,
    };
  }
  if (/\b(rate[_ -]?limit|429)\b/i.test(msg)) {
    return {
      errorCode: 'rate_limited',
      errorMessage: 'Provider rate limit reached. Wait a moment or switch to another model.',
    };
  }
  if (/\b(timeout|timed out)\b/i.test(msg)) {
    return {
      errorCode: 'timeout',
      errorMessage: 'The request timed out before the model finished responding.',
    };
  }
  if (err instanceof AcpConnectionClosedError) {
    return {
      errorCode: 'connection_closed',
      errorMessage: 'The harness process exited unexpectedly before completing the turn.',
    };
  }
  return {
    errorCode: 'adapter_failed',
    errorMessage:
      'The model request failed before completing. Check your provider credentials or try again.',
  };
}
