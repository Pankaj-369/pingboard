import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, STREAM_RETRY_MS } from './api-client';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const unauthenticated = () =>
  json(401, { error: { code: 'UNAUTHENTICATED', message: 'Missing or invalid access token' } });

const session = (token: string) => ({
  accessToken: token,
  user: { id: 'u1', email: 'a@example.com', name: 'Ada' },
});

/**
 * A fake API: `routes` maps "METHOD /path" to a list of responses, returned in order.
 * Records every call with its Authorization header.
 */
function fakeApi(routes: Record<string, (() => Response)[]>) {
  const calls: { route: string; authorization: string | undefined }[] = [];
  const fetch = vi.fn((path: string, init: RequestInit = {}) => {
    const route = `${init.method ?? 'GET'} ${path}`;
    const headers = init.headers as Record<string, string> | undefined;
    calls.push({ route, authorization: headers?.authorization });
    const next = routes[route]?.shift();
    if (!next) throw new Error(`Unexpected request: ${route}`);
    return Promise.resolve(next());
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

describe('createApiClient', () => {
  it('sends the access token and returns the JSON body', async () => {
    const api = fakeApi({ 'GET /api/auth/me': [() => json(200, { user: { name: 'Ada' } })] });
    const client = createApiClient({ fetch: api.fetch });
    client.setAccessToken('token-1');

    await expect(client.request('/api/auth/me')).resolves.toEqual({ user: { name: 'Ada' } });
    expect(api.calls[0]!.authorization).toBe('Bearer token-1');
  });

  it('on 401 refreshes the token, then retries the request once with the new token', async () => {
    const api = fakeApi({
      'GET /api/auth/me': [unauthenticated, () => json(200, { ok: true })],
      'POST /api/auth/refresh': [() => json(200, session('token-2'))],
    });
    const client = createApiClient({ fetch: api.fetch });
    client.setAccessToken('expired');

    await expect(client.request('/api/auth/me')).resolves.toEqual({ ok: true });
    expect(api.calls).toEqual([
      { route: 'GET /api/auth/me', authorization: 'Bearer expired' },
      { route: 'POST /api/auth/refresh', authorization: 'Bearer expired' },
      { route: 'GET /api/auth/me', authorization: 'Bearer token-2' },
    ]);
  });

  it('reports an expired session when the refresh fails, and throws the 401', async () => {
    const onSessionExpired = vi.fn();
    const api = fakeApi({
      'GET /api/auth/me': [unauthenticated],
      'POST /api/auth/refresh': [
        () => json(401, { error: { code: 'INVALID_REFRESH_TOKEN', message: 'Session expired' } }),
      ],
    });
    const client = createApiClient({ fetch: api.fetch });
    client.onSessionExpired(onSessionExpired);
    client.setAccessToken('expired');

    await expect(client.request('/api/auth/me')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });
    expect(onSessionExpired).toHaveBeenCalledOnce();
    expect(client.hasAccessToken()).toBe(false);
  });

  it('retries only once: a second 401 is returned as an error, not refreshed again', async () => {
    const api = fakeApi({
      'GET /api/auth/me': [unauthenticated, unauthenticated],
      'POST /api/auth/refresh': [() => json(200, session('token-2'))],
    });
    const client = createApiClient({ fetch: api.fetch });

    await expect(client.request('/api/auth/me')).rejects.toMatchObject({ status: 401 });
    expect(api.calls.map((c) => c.route)).toEqual([
      'GET /api/auth/me',
      'POST /api/auth/refresh',
      'GET /api/auth/me',
    ]);
  });

  it('refreshes once for many requests that hit 401 at the same time', async () => {
    // Refresh tokens rotate: two parallel refreshes with the same cookie would look like
    // token theft to the server and log the user out everywhere.
    const api = fakeApi({
      'GET /api/monitors': [unauthenticated, () => json(200, 'monitors')],
      'GET /api/incidents': [unauthenticated, () => json(200, 'incidents')],
      'POST /api/auth/refresh': [() => json(200, session('token-2'))],
    });
    const client = createApiClient({ fetch: api.fetch });
    client.setAccessToken('expired');

    const results = await Promise.all([
      client.request('/api/monitors'),
      client.request('/api/incidents'),
    ]);

    expect(results).toEqual(['monitors', 'incidents']);
    expect(api.calls.filter((c) => c.route === 'POST /api/auth/refresh')).toHaveLength(1);
  });

  it('never refreshes for a failed login (a 401 there means a wrong password)', async () => {
    const api = fakeApi({
      'POST /api/auth/login': [
        () =>
          json(401, {
            error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' },
          }),
      ],
    });
    const client = createApiClient({ fetch: api.fetch });

    await expect(
      client.request('/api/auth/login', { method: 'POST', body: { email: 'a', password: 'b' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Email or password is incorrect',
    });
    expect(api.calls).toHaveLength(1);
  });

  it('turns validation errors into an ApiError with the field issues', async () => {
    const issues = [{ path: ['password'], message: 'must be at least 8 characters' }];
    const api = fakeApi({
      'POST /api/auth/register': [
        () =>
          json(400, { error: { code: 'VALIDATION_ERROR', message: 'Invalid request', issues } }),
      ],
    });
    const client = createApiClient({ fetch: api.fetch });

    const error = await client
      .request('/api/auth/register', { method: 'POST', body: {} })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', issues });
  });

  it('reports a network failure as an ApiError with status 0', async () => {
    const client = createApiClient({ fetch: () => Promise.reject(new TypeError('fetch failed')) });

    await expect(client.request('/api/auth/me')).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
    });
  });

  it('returns undefined for 204 No Content', async () => {
    const api = fakeApi({ 'POST /api/auth/logout': [() => new Response(null, { status: 204 })] });
    const client = createApiClient({ fetch: api.fetch });

    await expect(client.request('/api/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });
});

/** Stands in for the browser's EventSource; the test drives its events. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
  }
}

describe('streamEvents', () => {
  const createEventSource = (url: string) => new FakeEventSource(url) as unknown as EventSource;

  it('opens the stream with the token in the URL and passes on parsed events', () => {
    FakeEventSource.instances = [];
    const client = createApiClient({ fetch: fakeApi({}).fetch, createEventSource });
    client.setAccessToken('token-1');
    const onEvent = vi.fn();

    const close = client.streamEvents('/api/orgs/o1/events', { onEvent });
    const source = FakeEventSource.instances[0]!;
    source.onmessage!({ data: '{"type":"check"}' });
    close();

    expect(source.url).toBe('/api/orgs/o1/events?access_token=token-1');
    expect(onEvent).toHaveBeenCalledWith({ type: 'check' });
    expect(source.closed).toBe(true);
  });

  it('after an error, refreshes an expired token and reopens with the new one', async () => {
    vi.useFakeTimers();
    try {
      FakeEventSource.instances = [];
      const api = fakeApi({
        'GET /api/auth/me': [unauthenticated, () => json(200, {})],
        'POST /api/auth/refresh': [() => json(200, session('token-2'))],
      });
      const client = createApiClient({ fetch: api.fetch, createEventSource });
      client.setAccessToken('expired');
      const onReconnect = vi.fn();
      client.streamEvents('/events', { onEvent: vi.fn(), onReconnect });

      const first = FakeEventSource.instances[0]!;
      first.onopen!();
      first.onerror!();
      expect(first.closed).toBe(true);
      await vi.advanceTimersByTimeAsync(STREAM_RETRY_MS);

      const second = FakeEventSource.instances[1]!;
      expect(second.url).toBe('/events?access_token=token-2');
      second.onopen!();
      expect(onReconnect).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
