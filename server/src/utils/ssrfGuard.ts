import dns from 'node:dns/promises';
import net from 'node:net';

export class SsrfBlockedError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export interface SsrfCheckOptions {
  allowPrivate?: boolean;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  // 0.0.0.0/8 ("this" network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT / Shared Address Space)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-local & AWS/GCP/Azure Cloud Metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved / Broadcast)
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase();
  const ver = net.isIP(ip);
  if (ver === 4) {
    return isPrivateIpv4(ip);
  }
  if (ver === 6) {
    if (ip === '::' || ip === '::1' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0') {
      return true;
    }
    // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (ip.startsWith('::ffff:')) {
      const rest = ip.slice('::ffff:'.length);
      if (net.isIP(rest) === 4) {
        return isPrivateIpv4(rest);
      }
      const hexMatch = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
      if (hexMatch) {
        const hi = Number.parseInt(hexMatch[1]!, 16);
        const lo = Number.parseInt(hexMatch[2]!, 16);
        const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateIpv4(v4);
      }
      return true;
    }
    // fc00::/7 (Unique Local Addresses)
    if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true;
    // fe80::/10 (Link-local)
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
    // ff00::/8 (Multicast)
    if (ip.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: SsrfCheckOptions = {},
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfBlockedError('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError('Only http:// and https:// URLs are permitted.');
  }

  const allowPrivate =
    options.allowPrivate ?? process.env.PRISM_ALLOW_PRIVATE_URLS?.toLowerCase() === 'true';
  if (allowPrivate) {
    return parsed;
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) {
    throw new SsrfBlockedError('URL hostname is missing.');
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog'
  ) {
    throw new SsrfBlockedError(
      `Blocked outbound request to private/local host "${host}" (SSRF protection). Set PRISM_ALLOW_PRIVATE_URLS=true only for trusted local development.`,
    );
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new SsrfBlockedError(
        `Blocked outbound request to private or reserved IP "${host}" (SSRF protection).`,
      );
    }
    return parsed;
  }

  let resolved: Array<{ address: string }>;
  try {
    resolved = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new SsrfBlockedError(`Could not resolve hostname "${host}".`);
  }

  if (resolved.length === 0) {
    throw new SsrfBlockedError(`Hostname "${host}" did not resolve to any IP address.`);
  }

  for (const entry of resolved) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new SsrfBlockedError(
        `Blocked outbound request to "${host}" because it resolves to private/reserved IP ${entry.address} (SSRF protection).`,
      );
    }
  }

  return parsed;
}

const MAX_REDIRECTS = 5;

/**
 * Fetches an outbound HTTP(S) resource while enforcing SSRF IP checks on both the
 * initial URL and every HTTP 3xx redirect hop.
 */
export async function safeFetchWithRedirects(
  rawUrl: string,
  init: RequestInit,
  options: SsrfCheckOptions = {},
): Promise<Response> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafeOutboundUrl(currentUrl, options);
    const res = await fetch(currentUrl, {
      ...init,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        return res;
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error('Too many redirects while fetching remote URL.');
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return res;
  }

  throw new Error('Too many redirects while fetching remote URL.');
}
