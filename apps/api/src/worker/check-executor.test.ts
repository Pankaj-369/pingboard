import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, unusedPortUrl, type TestServer } from '../../test/http-server.js';
import {
  describeCheckError,
  executeCheck,
  isExpectedStatus,
  type CheckTarget,
} from './check-executor.js';

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer();
});

afterAll(async () => {
  await server.close();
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
    const result = await executeCheck(target('/status/200'));

    expect(result).toMatchObject({ ok: true, statusCode: 200, error: null });
    expect(result.responseTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('reports a 500 as down, keeping the status code and response time', async () => {
    const result = await executeCheck(target('/status/500'));

    expect(result).toMatchObject({
      ok: false,
      statusCode: 500,
      error: 'Unexpected status 500 (expected 2xx or 3xx)',
    });
    expect(result.responseTimeMs).not.toBeNull();
  });

  it('times out a slow response', async () => {
    const started = Date.now();

    const result = await executeCheck(target('/slow/5000', { timeoutMs: 200 }));

    expect(result).toEqual({
      ok: false,
      statusCode: null,
      responseTimeMs: null,
      error: 'Timed out after 200 ms',
    });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('follows redirects and judges the final response', async () => {
    const result = await executeCheck(target('/redirect'));

    expect(result).toMatchObject({ ok: true, statusCode: 200 });
  });

  it('gives up on a redirect loop', async () => {
    const result = await executeCheck(target('/redirect-loop'));

    expect(result).toMatchObject({ ok: false, statusCode: null, error: 'Too many redirects' });
  });

  it('uses the expected status when one is set', async () => {
    expect((await executeCheck(target('/status/418', { expectedStatus: 418 }))).ok).toBe(true);

    const result = await executeCheck(target('/status/200', { expectedStatus: 204 }));
    expect(result).toMatchObject({ ok: false, error: 'Unexpected status 200 (expected 204)' });
  });

  it('sends the configured method and a Pingboard user agent', async () => {
    await executeCheck(target('/status/204', { method: 'HEAD' }));

    expect(server.requests.at(-1)).toMatchObject({
      method: 'HEAD',
      path: '/status/204',
      userAgent: expect.stringMatching(/^Pingboard\//) as unknown,
    });
  });

  it('reports a refused connection', async () => {
    const result = await executeCheck({ ...target(''), url: await unusedPortUrl() });

    expect(result).toEqual({
      ok: false,
      statusCode: null,
      responseTimeMs: null,
      error: 'Connection refused',
    });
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

  it('maps an abort to a timeout message', () => {
    const abort = new DOMException('This operation was aborted', 'AbortError');

    expect(describeCheckError(abort, 1500)).toBe('Timed out after 1500 ms');
  });

  it('caps very long messages', () => {
    const message = describeCheckError(fetchFailed(undefined, 'x'.repeat(2000)), 1000);

    expect(message.length).toBe(500);
  });
});
