// SSRF guard. A monitor makes our server send requests to a URL the user chose. Without
// this check, a user could point a monitor at http://169.254.169.254/ (cloud metadata,
// which can hand out credentials), http://localhost:6379 or anything else on our private
// network, and read the results from the dashboard.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { AppError } from './errors.js';

/** Turns a hostname into the IP addresses it points to. Injectable so tests skip real DNS. */
export type HostResolver = (hostname: string) => Promise<string[]>;

export const resolveHost: HostResolver = async (hostname) => {
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  return addresses.map((entry) => entry.address);
};

/** Address ranges a monitor may never reach. */
const blockedRanges = new BlockList();

const IPV4_BLOCKED: [network: string, prefix: number][] = [
  ['0.0.0.0', 8], // "this network"; 0.0.0.0 reaches localhost on many systems
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT, internal to providers
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, includes cloud metadata at 169.254.169.254
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, includes 255.255.255.255 broadcast
];

const IPV6_BLOCKED: [network: string, prefix: number][] = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['fc00::', 7], // unique local (the IPv6 "private" range)
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
];

for (const [network, prefix] of IPV4_BLOCKED) blockedRanges.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of IPV6_BLOCKED) blockedRanges.addSubnet(network, prefix, 'ipv6');

/**
 * True if `ip` is private, loopback, link-local or otherwise not a public internet
 * address. Also true for anything that isn't a valid IP, so bad input fails closed.
 * BlockList also matches IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1) against IPv4 ranges.
 */
export function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 0) return true;
  return blockedRanges.check(ip, version === 4 ? 'ipv4' : 'ipv6');
}

export type UrlSafetyResult = { safe: true } | { safe: false; reason: string };

export interface UrlSafetyOptions {
  /** Skip the check entirely (ALLOW_PRIVATE_TARGETS, development only). */
  allowPrivate: boolean;
  resolve?: HostResolver;
}

/**
 * Decides whether our server may send a request to `url`. Every address the hostname
 * resolves to must be public: if any one is private, an attacker could get it picked.
 *
 * Returns a result instead of throwing so both the API (at creation) and the worker
 * (at check time) can decide how to report it.
 */
export async function checkUrlSafety(
  url: string,
  { allowPrivate, resolve = resolveHost }: UrlSafetyOptions,
): Promise<UrlSafetyResult> {
  if (allowPrivate) return { safe: true };

  let hostname: string;
  try {
    // URL keeps IPv6 hosts in brackets ("[::1]"); strip them to get the bare address.
    hostname = new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
  } catch {
    return { safe: false, reason: 'URL is not valid' };
  }

  let addresses: string[];
  if (isIP(hostname)) {
    addresses = [hostname];
  } else {
    try {
      addresses = await resolve(hostname);
    } catch {
      return { safe: false, reason: `Could not resolve host "${hostname}"` };
    }
  }

  if (addresses.length === 0) {
    return { safe: false, reason: `Could not resolve host "${hostname}"` };
  }
  if (addresses.some(isPrivateAddress)) {
    return { safe: false, reason: 'URL points to a private or internal network address' };
  }
  return { safe: true };
}

/** For API input: throws `400 UNSAFE_URL` unless the URL is safe to request. */
export async function assertSafeUrl(url: string, options: UrlSafetyOptions): Promise<void> {
  const result = await checkUrlSafety(url, options);
  if (!result.safe) throw new AppError(400, 'UNSAFE_URL', result.reason);
}
