// SSRF guard. A monitor makes our server send requests to a URL the user chose. Without
// this check, a user could point a monitor at http://169.254.169.254/ (cloud metadata,
// which can hand out credentials), http://localhost:6379 or anything else on our private
// network, and read the results from the dashboard.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, buildConnector, type Dispatcher } from 'undici';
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
 * IPv6 addresses that carry an IPv4 address inside them are judged by that IPv4 address.
 */
export function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 0) return true;
  if (version === 4) return blockedRanges.check(ip, 'ipv4');
  if (blockedRanges.check(ip, 'ipv6')) return true;
  const inner = embeddedIPv4(ip);
  return inner !== null && blockedRanges.check(inner, 'ipv4');
}

/** The eight 16-bit groups of a valid IPv6 address, e.g. "::1" -> [0,0,0,0,0,0,0,1]. */
function ipv6Groups(ip: string): number[] {
  let text = ip.replace(/%.*$/, ''); // drop a zone id, "fe80::1%eth0"
  // A trailing dotted IPv4 part ("::ffff:1.2.3.4") becomes two hex groups.
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number) as [number, number, number, number];
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  // "::" stands for as many zero groups as needed to make eight.
  const zeros =
    tail === undefined ? [] : Array<string>(8 - headGroups.length - tailGroups.length).fill('0');
  return [...headGroups, ...zeros, ...tailGroups].map((group) => parseInt(group, 16));
}

const toIPv4 = (high: number, low: number) =>
  [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');

/**
 * The IPv4 address hidden inside an IPv6 address, if it uses one of the forms that
 * route to (or are translated to) that IPv4 address. Without this, "::ffff:a9fe:a9fe",
 * "2002:a9fe:a9fe::" or "64:ff9b::a9fe:a9fe" would all reach 169.254.169.254.
 */
export function embeddedIPv4(ip: string): string | null {
  const g = ipv6Groups(ip);
  const zeroUntil = (end: number) => g.slice(0, end).every((group) => group === 0);
  // IPv4-mapped ::ffff:a.b.c.d (::ffff:0:0/96) and IPv4-compatible ::a.b.c.d (::/96).
  if (zeroUntil(5) && (g[5] === 0xffff || g[5] === 0)) return toIPv4(g[6]!, g[7]!);
  // 6to4, 2002:AABB:CCDD::/48: the IPv4 address is in groups 2 and 3.
  if (g[0] === 0x2002) return toIPv4(g[1]!, g[2]!);
  // NAT64 well-known prefix 64:ff9b::/96: the IPv4 address is in the last 32 bits.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((group) => group === 0)) {
    return toIPv4(g[6]!, g[7]!);
  }
  return null;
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

/**
 * Thrown (as the `cause` of fetch's "fetch failed") when a connection to a blocked
 * address is refused. The code lets the check executor show a clear message.
 */
export class BlockedAddressError extends Error {
  override name = 'BlockedAddressError';
  readonly code = 'ERR_BLOCKED_ADDRESS';
  constructor(hostname: string) {
    super(`Refused to connect: "${hostname}" points to a private or internal network address`);
  }
}

/**
 * A DNS lookup for net.connect that refuses private addresses. The addresses it checks
 * are the very ones the socket then connects to, so a name can't pass the check with a
 * public address and connect to a private one a moment later (DNS rebinding).
 */
function guardedLookup(resolve: HostResolver, isBlocked: (ip: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0) {
          callback(
            Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
            '',
          );
        } else if (addresses.some(isBlocked)) {
          callback(new BlockedAddressError(hostname), '');
        } else if (options.all) {
          callback(
            null,
            addresses.map((address) => ({ address, family: isIP(address) })),
          );
        } else {
          callback(null, addresses[0]!, isIP(addresses[0]!));
        }
      },
      (error: NodeJS.ErrnoException) => callback(error, ''),
    );
  };
}

export interface SafeDispatcherOptions extends UrlSafetyOptions {
  /** Which addresses to refuse. Tests swap it to let one local test server through. */
  isBlocked?: (ip: string) => boolean;
}

/**
 * The connection pool every outgoing request (monitor checks, webhooks) goes through.
 * It enforces the SSRF guard at the moment of connecting, on every connection, including
 * each redirect hop. The URL check at creation stays too, for a clear 400 early on.
 */
export function createSafeDispatcher({
  allowPrivate,
  resolve = resolveHost,
  isBlocked = isPrivateAddress,
}: SafeDispatcherOptions): Dispatcher {
  if (allowPrivate) return new Agent();

  const connect = buildConnector({ lookup: guardedLookup(resolve, isBlocked) });
  return new Agent({
    connect(options, callback) {
      // An IP literal needs no lookup, so net.connect would skip the guarded lookup.
      const host = options.hostname.replace(/^\[(.*)\]$/, '$1');
      if (isIP(host) && isBlocked(host)) {
        callback(new BlockedAddressError(host), null);
        return;
      }
      connect(options, callback);
    },
  });
}
