const LOOPBACK_URL_RE =
  /\b(https?):\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?:\/[^\s"'<>)\]]*)?/gi;

export interface LoopbackMatch {
  readonly port: number;
  readonly url: string;
}

/**
 * The loopback addresses (`localhost`, `127.0.0.1`, `[::1]`) in terminal output, one for each port, all
 * written as `127.0.0.1`.
 *
 * @consumers `DevServerManager`
 */
export function extractLoopbackUrls(rawText: string): readonly LoopbackMatch[] {
  const byPort = new Map<number, LoopbackMatch>();
  for (const match of Bun.stripANSI(rawText).matchAll(LOOPBACK_URL_RE)) {
    const scheme = (match[1] ?? 'http').toLowerCase();
    const port = Number(match[2]);
    if (port < 1 || port > 65535 || byPort.has(port)) continue;
    byPort.set(port, { port, url: `${scheme}://127.0.0.1:${port}` });
  }
  return [...byPort.values()];
}
