import { describe, expect, it, vi } from 'vitest';
import { checkUrlSafety, embeddedIPv4, isPrivateAddress, type HostResolver } from './url-safety.js';

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1', // loopback
    '127.255.255.254',
    '10.1.2.3', // private
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata
    '100.64.0.1', // carrier-grade NAT
    '0.0.0.0',
    '224.0.0.1', // multicast
    '255.255.255.255',
    '::1', // IPv6 loopback
    '::',
    'fd12:3456::1', // IPv6 unique local
    'fe80::1', // IPv6 link-local
    '::ffff:127.0.0.1', // IPv4-mapped IPv6 loopback
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe', // the same, written in hex
    '::ffff:7f00:1', // ::ffff:127.0.0.1 in hex
    '::127.0.0.1', // IPv4-compatible (deprecated form)
    '::a00:1', // IPv4-compatible 10.0.0.1 in hex
    '2002:a9fe:a9fe::1', // 6to4 wrapping 169.254.169.254
    '2002:c0a8:101::', // 6to4 wrapping 192.168.1.1
    '2002:7f00:1:abcd::5', // 6to4 wrapping 127.0.0.1
    '64:ff9b::10.0.0.1', // NAT64 wrapping 10.0.0.1
    '64:ff9b::a9fe:a9fe', // NAT64 wrapping 169.254.169.254
    'fe80::1%eth0', // link-local with a zone id
  ])('blocks %s', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each([
    '93.184.215.14',
    '8.8.8.8',
    '172.15.255.255', // just below 172.16.0.0/12
    '172.32.0.0', // just above it
    '2606:4700:4700::1111',
    '::ffff:8.8.8.8',
    '::ffff:808:808', // ::ffff:8.8.8.8 in hex
    '2002:808:808::1', // 6to4 wrapping a public address
    '64:ff9b::8.8.8.8', // NAT64 wrapping a public address
  ])('allows public address %s', (ip) => {
    expect(isPrivateAddress(ip)).toBe(false);
  });

  it('treats something that is not an IP as unsafe', () => {
    expect(isPrivateAddress('example.com')).toBe(true);
  });
});

describe('embeddedIPv4', () => {
  it.each([
    ['::ffff:1.2.3.4', '1.2.3.4'],
    ['::ffff:102:304', '1.2.3.4'],
    ['0:0:0:0:0:ffff:0102:0304', '1.2.3.4'],
    ['::1.2.3.4', '1.2.3.4'],
    ['2002:102:304::', '1.2.3.4'],
    ['64:ff9b::102:304', '1.2.3.4'],
    ['2606:4700:4700::1111', null],
    ['64:ff9b:1::102:304', null], // local-use NAT64 prefix, not the well-known one
  ])('%s -> %s', (ip, expected) => {
    expect(embeddedIPv4(ip)).toBe(expected);
  });
});

/** A fake DNS: a fixed table of hostnames. Unknown names fail like a real lookup. */
const fakeResolver =
  (table: Record<string, string[]>): HostResolver =>
  (hostname) => {
    const addresses = table[hostname];
    return addresses ? Promise.resolve(addresses) : Promise.reject(new Error('ENOTFOUND'));
  };

const resolve = fakeResolver({
  'public.test': ['93.184.215.14'],
  'internal.test': ['10.0.0.5'],
  localhost: ['127.0.0.1', '::1'],
  // One public and one private address: still unsafe, the private one could be picked.
  'mixed.test': ['93.184.215.14', '192.168.0.10'],
  'empty.test': [],
});

describe('checkUrlSafety', () => {
  it('accepts a hostname that resolves to public addresses', async () => {
    expect(
      await checkUrlSafety('https://public.test/health', { allowPrivate: false, resolve }),
    ).toEqual({ safe: true });
  });

  it.each([
    'http://internal.test',
    'http://localhost:3000',
    'http://mixed.test',
    'http://127.0.0.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]:8080/',
    'http://[::ffff:127.0.0.1]/',
  ])('rejects %s', async (url) => {
    const result = await checkUrlSafety(url, { allowPrivate: false, resolve });

    expect(result.safe).toBe(false);
    expect(!result.safe && result.reason).toMatch(/private/);
  });

  it('checks IP literals directly without a DNS lookup', async () => {
    const spy = vi.fn(resolve);

    await checkUrlSafety('http://8.8.8.8/', { allowPrivate: false, resolve: spy });

    expect(spy).not.toHaveBeenCalled();
  });

  it.each(['http://does-not-exist.test', 'http://empty.test'])(
    'rejects %s because the host does not resolve',
    async (url) => {
      const result = await checkUrlSafety(url, { allowPrivate: false, resolve });

      expect(result.safe).toBe(false);
      expect(!result.safe && result.reason).toMatch(/resolve/);
    },
  );

  it('allows everything when private targets are allowed (dev only)', async () => {
    expect(await checkUrlSafety('http://localhost:3000', { allowPrivate: true, resolve })).toEqual({
      safe: true,
    });
  });
});
