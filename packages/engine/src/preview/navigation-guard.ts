/** Splits a URL host into IPv4 octets, or null when it is not dotted IPv4. */
function ipv4Octets(host: string): readonly number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return match ? match.slice(1).map(Number) : null;
}

function isPrivateIpv4([a = 0, b = 0]: readonly number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** True for loopback, link-local and private-network hosts, as spelled by `URL.hostname`. */
export function isLocalNetworkHost(hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('[') && host.endsWith(']')) {
    try {
      host = new URL(`http://${host}`).hostname.toLowerCase();
    } catch {
      // Fall through with original bracketed host.
    }
  }
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const v4 = ipv4Octets(host);
  if (v4) return isPrivateIpv4(v4);
  if (!host.startsWith('[')) return false;
  const v6 = host.slice(1, -1);
  if (v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6)) return true;
  // The URL parser writes IPv4-mapped addresses as `::ffff:7f00:1`.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
  if (!mapped) {
    const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(v6);
    if (!dotted) return false;
    const mappedV4 = ipv4Octets(dotted[1] as string);
    return mappedV4 ? isPrivateIpv4(mappedV4) : false;
  }
  const high = Number.parseInt(mapped[1] as string, 16);
  const low = Number.parseInt(mapped[2] as string, 16);
  return isPrivateIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff]);
}

/** `host:port` with the scheme's default port made explicit, or null for a non-web URL. */
export function hostPortOf(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${url.hostname.toLowerCase().replace(/\.+$/, '')}:${port}`;
}

/** Loopback pairs an agent may reach: tracked dev-server ports plus the tab's own opening origin. */
export function allowedLoopbackFor(
  devServerPorts: readonly number[],
  openedUrl: string,
): readonly string[] {
  const allowed = new Set<string>();
  const opened = hostPortOf(openedUrl);
  if (opened) {
    const host = opened.slice(0, opened.lastIndexOf(':'));
    // Only loopback: a tab opened on a LAN address does not open that network to the agent.
    if (host === 'localhost' || host === '[::1]' || host.startsWith('127.')) allowed.add(opened);
  }
  for (const port of devServerPorts) {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) allowed.add(`${host}:${port}`);
  }
  return [...allowed].slice(0, 64);
}

/**
 * @primitive isAgentNavigationAllowed
 * @invariants
 * - While an agent drives a tab, a loopback, link-local or RFC1918 destination is reachable only
 *   when its exact `host:port` is in `allowedLoopback`; every public `http(s)` URL is allowed.
 * - Decides on the URL alone. A public name that resolves to a private address is not detected.
 * - Mirrors `agent_navigation_allowed` in `src-tauri/src/preview.rs`, which enforces the same rule on
 *   `NavigationStarting` (redirects included). This copy refuses early and covers the CDP fallback.
 * @consumers `BrowserAgentService`, `packages/engine/test/browser-target-safety.test.ts`
 */
export function isAgentNavigationAllowed(
  targetUrl: string,
  allowedLoopback: readonly string[],
): boolean {
  const hostPort = hostPortOf(targetUrl);
  if (!hostPort) return false;
  const host = hostPort.slice(0, hostPort.lastIndexOf(':'));
  return !isLocalNetworkHost(host) || allowedLoopback.includes(hostPort);
}
