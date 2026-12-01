import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, unusedPortUrl, type TestServer } from '../../test/http-server.js';
import {
  checkUrlSafety,
  createSafeDispatcher,
  isPrivateAddress,
  type HostResolver,
} from '../lib/url-safety.js';
import {
  classifyCheckError,
  describeCheckError,
  executeCheck,
  isExpectedStatus,
  MAX_REDIRECTS,
  type CheckTarget,
} from './check-executor.js';

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer();
});

/** No SSRF guard, like ALLOW_PRIVATE_TARGETS=true: the local test server is reachable. */
const unguarded = createSafeDispatcher({ allowPrivate: true });

afterAll(async () => {
  await Promise.all([server.close(), unguarded.close(), guarded.close()]);
});

/** Fake DNS whose answers a test can change between calls, like a rebinding attacker. */
const dns: Record<string, string[]> = {};
const fakeResolve: HostResolver = (hostname) =>
  dns[hostname] ? Promise.resolve(dns[hostname]) : Promise.reject(new Error('ENOTFOUND'));

/**
 * The real guard, except that the local test server's address (127.0.0.1) counts as
 * public; every other private address is refused.
 */
const guarded = createSafeDispatcher({
  allowPrivate: false,
  resolve: fakeResolve,
  isBlocked: (ip) => ip !== '127.0.0.1' && isPrivateAddress(ip),
});

const target = (path: string, overrides: Partial<CheckTarget> = {}): CheckTarget => ({
  url: `${server.url}${path}`,
  method: 'GET',
  timeoutMs: 2000,
  expectedStatus: null,
  ...overrides,
});

describe('executeCheck against a local server', () => {
  it('reports a 200 as up with a response time', async () => {
    const result = await executeCheck(target('/status/200'), unguarded);

    expect(result).toMatchObject({ ok: true, statusCode: 200, error: null });
    expect(result.responseTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('reports a 500 as down, keeping the status code and response time', async () => {
    const result = await executeCheck(target('/status/500'), unguarded);

    expect(result).toMatchObject({
      ok: false,
      statusCode: 500,
      error: 'Unexpected status 500 (expected 2xx or 3xx)',
    });
    expect(result.responseTimeMs).not.toBeNull();
  });

  it('times out a slow response', async () => {
    const started = Date.now();

    const result = await executeCheck(target('/slow/5000', { timeoutMs: 200 }), unguarded);

    expect(result).toEqual({
      ok: false,
      statusCode: null,
      responseTimeMs: null,
      error: 'Timed out after 200 ms',
      errorCode: 'TIMEOUT',
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('follows redirects and judges the final response', async () => {
    const result = await executeCheck(target('/redirect'), unguarded);

    expect(result).toMatchObject({ ok: true, statusCode: 200 });
  });

  it('gives up on a redirect loop', async () => {
    const result = await executeCheck(target('/redirect-loop'), unguarded);

    expect(result).toMatchObject({
      ok: false,
      statusCode: null,
      error: 'Too many redirects (more than 5)',
    });
  });

  it(`follows exactly ${MAX_REDIRECTS} redirects, but not one more`, async () => {
    expect(await executeCheck(target(`/chain/${MAX_REDIRECTS}`), unguarded)).toMatchObject({
      ok: true,
      statusCode: 200,
    });
    expect(await executeCheck(target(`/chain/${MAX_REDIRECTS + 1}`), unguarded)).toMatchObject({
      ok: false,
      error: 'Too many redirects (more than 5)',
    });
  });

  it('refuses a redirect to a non-http protocol', async () => {
    const path = `/redirect-to/${encodeURIComponent('file:///etc/passwd')}`;

    expect(await executeCheck(target(path), unguarded)).toMatchObject({
      ok: false,
      error: 'Redirect to an unsupported protocol (file:)',
    });
  });

  it('uses the expected status when one is set', async () => {
    expect((await executeCheck(target('/status/418', { expectedStatus: 418 }), unguarded)).ok).toBe(
      true,
    );

    const result = await executeCheck(target('/status/200', { expectedStatus: 204 }), unguarded);
    expect(result).toMatchObject({ ok: false, error: 'Unexpected status 200 (expected 204)' });
  });

  it('sends the configured method and a Pingboard user agent', async () => {
    await executeCheck(target('/status/204', { method: 'HEAD' }), unguarded);

    expect(server.requests.at(-1)).toMatchObject({
      method: 'HEAD',
      path: '/status/204',
      userAgent: expect.stringMatching(/^Pingboard\//) as unknown,
    });
  });

  it('reports a refused connection', async () => {
    const result = await executeCheck({ ...target(''), url: await unusedPortUrl() }, unguarded);

    expect(result).toEqual({
      ok: false,
      statusCode: null,
      responseTimeMs: null,
      error: 'Connection refused',
      errorCode: 'ECONNREFUSED',
    });
  });
});

describe('executeCheck with the SSRF guard at connection time', () => {
  const blocked = {
    ok: false,
    statusCode: null,
    responseTimeMs: null,
    error: 'Refused: the host points to a private or internal network address',
    errorCode: 'ERR_BLOCKED_ADDRESS',
  };
  const port = () => new URL(server.url).port;

  it('connects to a name that resolves to an allowed address', async () => {
    dns['site.test'] = ['127.0.0.1'];

    const result = await executeCheck(
      { ...target(''), url: `http://site.test:${port()}/status/200` },
      guarded,
    );

    expect(result).toMatchObject({ ok: true, statusCode: 200 });
  });

  it('fails a redirect to a private IP without requesting it', async () => {
    const path = `/redirect-to/${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`;

    expect(await executeCheck(target(path), guarded)).toEqual(blocked);
  });

  it('fails a redirect to a name that resolves to a private address', async () => {
    dns['internal.test'] = ['10.0.0.7'];
    const path = `/redirect-to/${encodeURIComponent(`http://internal.test:${port()}/status/200`)}`;
    const before = server.requests.length;

    expect(await executeCheck(target(path), guarded)).toEqual(blocked);
    // Only the first hop reached a server; the blocked hop never became a request.
    expect(server.requests.length).toBe(before + 1);
  });

  it('refuses a name that was public at creation but resolves privately at check time', async () => {
    // At creation: a public address, so the API accepts the monitor.
    dns['rebind.test'] = ['203.0.113.10'];
    const url = `http://rebind.test:${port()}/status/200`;
    expect(await checkUrlSafety(url, { allowPrivate: false, resolve: fakeResolve })).toEqual({
      safe: true,
    });

    // Later the attacker points the name at a private address.
    dns['rebind.test'] = ['10.0.0.7'];

    expect(await executeCheck({ ...target(''), url }, guarded)).toEqual(blocked);
  });
});

describe('isExpectedStatus', () => {
  it.each([
    [200, null, true],
    [301, null, true],
    [399, null, true],
    [199, null, false],
    [404, null, false],
    [503, null, false],
    [503, 503, true],
    [200, 201, false],
  ])('status %s with expected %s -> %s', (status, expected, ok) => {
    expect(isExpectedStatus(status, expected)).toBe(ok);
  });
});

describe('describeCheckError', () => {
  /** Builds the shape fetch throws: TypeError('fetch failed') with the real error as cause. */
  const fetchFailed = (code: string | undefined, message: string) =>
    new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) });

  it.each([
    ['ENOTFOUND', 'getaddrinfo ENOTFOUND nope.invalid', 'DNS lookup failed: host not found'],
    ['EAI_AGAIN', 'getaddrinfo EAI_AGAIN x', 'DNS lookup failed: temporary DNS error'],
    ['ECONNREFUSED', 'connect ECONNREFUSED 1.2.3.4:80', 'Connection refused'],
    ['ECONNRESET', 'read ECONNRESET', 'Connection reset by server'],
    ['UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error', 'Connection timed out'],
    [
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'self-signed certificate',
      'TLS error: self-signed certificate',
    ],
    ['CERT_HAS_EXPIRED', 'certificate has expired', 'TLS error: certificate has expired'],
    [
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'Hostname/IP does not match',
      'TLS error: Hostname/IP does not match',
    ],
    [undefined, 'bad port', 'Port not allowed for HTTP requests'],
    [undefined, 'something odd', 'Request failed: something odd'],
  ])('maps %s (%s)', (code, message, expected) => {
    expect(describeCheckError(fetchFailed(code, message), 1000)).toBe(expected);
  });

  it.each([
    ['ECONNREFUSED', 'connect ECONNREFUSED 1.2.3.4:80', 'ECONNREFUSED'],
    ['CERT_HAS_EXPIRED', 'certificate has expired', 'TLS_ERROR'],
    [undefined, 'bad port', 'BAD_PORT'],
    [undefined, 'something odd', 'REQUEST_FAILED'],
  ])('gives %s (%s) the stable code %s', (code, message, expected) => {
    expect(classifyCheckError(fetchFailed(code, message), 1000).code).toBe(expected);
  });

  it('maps an abort to a timeout message', () => {
    const abort = new DOMException('This operation was aborted', 'AbortError');

    expect(describeCheckError(abort, 1500)).toBe('Timed out after 1500 ms');
  });

  it('caps very long messages', () => {
    const message = describeCheckError(fetchFailed(undefined, 'x'.repeat(2000)), 1000);

    expect(message.length).toBe(500);
  });
});
