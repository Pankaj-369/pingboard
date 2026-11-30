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

  it.each([
    ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))],
    [
      'fails with a 5xx',
      () => Promise.resolve(json(503, { error: { code: 'X', message: 'Down' } })),
    ],
  ])('keeps the session when the refresh endpoint %s', async (_case, refreshResponse) => {
    const onSessionExpired = vi.fn();
    const fetch = vi.fn((path: string) =>
      path === '/api/auth/refresh' ? refreshResponse() : Promise.resolve(unauthenticated()),
    );
    const client = createApiClient({ fetch: fetch as unknown as typeof globalThis.fetch });
    client.onSessionExpired(onSessionExpired);
    client.setAccessToken('expired');

    await expect(client.request('/api/auth/me')).rejects.toBeInstanceOf(ApiError);
    await expect(client.refresh()).rejects.toBeInstanceOf(ApiError);
    expect(onSessionExpired).not.toHaveBeenCalled();
    expect(client.hasAccessToken()).toBe(true);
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

  it('makes refreshes in different tabs take turns through the shared lock', async () => {
    // A minimal Web Locks stand-in: one holder at a time, in request order.
    let queue: Promise<unknown> = Promise.resolve();
    const locks = {
      request: (_name: string, task: () => Promise<unknown>) => {
        const run = queue.then(task);
        queue = run.catch(() => {});
        return run;
      },
    } as unknown as Pick<LockManager, 'request'>;

    // Every refresh request stays open until the test answers it.
    const pending: (() => void)[] = [];
    const fetch = (() =>
      new Promise<Response>((resolve) => {
        const n = pending.length + 1;
        pending.push(() => resolve(json(200, session(`token-${n}`))));
      })) as unknown as typeof globalThis.fetch;
    const tabA = createApiClient({ fetch, locks });
    const tabB = createApiClient({ fetch, locks });

    const refreshA = tabA.refresh();
    const refreshB = tabB.refresh();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(pending).toHaveLength(1); // tab B waits for tab A's lock

    pending[0]!();
    await expect(refreshA).resolves.toMatchObject({ accessToken: 'token-1' });
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[1]!();
    await expect(refreshB).resolves.toMatchObject({ accessToken: 'token-2' });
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
  const ticket = (value: string) => () => json(201, { ticket: value });

  it('gets a ticket with the Bearer token, opens the stream with it and passes on events', async () => {
    FakeEventSource.instances = [];
    const api = fakeApi({ 'POST /events/ticket': [ticket('t1')] });
    const client = createApiClient({ fetch: api.fetch, createEventSource });
    client.setAccessToken('token-1');
    const onEvent = vi.fn();

    const close = client.streamEvents('/events', { onEvent });
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0]!;
    source.onmessage!({ data: '{"type":"check"}' });
    close();

    expect(api.calls[0]).toEqual({ route: 'POST /events/ticket', authorization: 'Bearer token-1' });
    expect(source.url).toBe('/events?ticket=t1');
    expect(source.url).not.toContain('token-1');
    expect(onEvent).toHaveBeenCalledWith({ type: 'check' });
    expect(source.closed).toBe(true);
  });

  it('after an error, waits and reconnects with a new ticket (refreshing an expired token)', async () => {
    vi.useFakeTimers();
    try {
      FakeEventSource.instances = [];
      const api = fakeApi({
        'POST /events/ticket': [ticket('t1'), unauthenticated, ticket('t2')],
        'POST /api/auth/refresh': [() => json(200, session('token-2'))],
      });
      const client = createApiClient({ fetch: api.fetch, createEventSource });
      client.setAccessToken('token-1');
      const onReconnect = vi.fn();
      client.streamEvents('/events', { onEvent: vi.fn(), onReconnect });
      await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

      // Fails before it ever opened: waits before trying again.
      const first = FakeEventSource.instances[0]!;
      first.onerror!();
      expect(first.closed).toBe(true);
      await vi.advanceTimersByTimeAsync(STREAM_RETRY_MS - 1);
      expect(FakeEventSource.instances).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);

      const second = FakeEventSource.instances[1]!;
      expect(second.url).toBe('/events?ticket=t2');
      expect(api.calls.at(-1)).toEqual({
        route: 'POST /events/ticket',
        authorization: 'Bearer token-2',
      });
      second.onopen!();
      expect(onReconnect).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconnects at once with a new ticket when an open stream is ended by the server', async () => {
    FakeEventSource.instances = [];
    const api = fakeApi({ 'POST /events/ticket': [ticket('t1'), ticket('t2')] });
    const client = createApiClient({ fetch: api.fetch, createEventSource });
    client.setAccessToken('token-1');
    const onReconnect = vi.fn();
    client.streamEvents('/events', { onEvent: vi.fn(), onReconnect });
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));

    const first = FakeEventSource.instances[0]!;
    first.onopen!();
    first.onerror!(); // the server's maximum age

    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    const second = FakeEventSource.instances[1]!;
    expect(second.url).toBe('/events?ticket=t2');
    second.onopen!();
    expect(onReconnect).toHaveBeenCalledOnce();
  });

  it('stops when the user is no longer a member of the org', async () => {
    vi.useFakeTimers();
    try {
      FakeEventSource.instances = [];
      const api = fakeApi({
        'POST /events/ticket': [
          () => json(404, { error: { code: 'NOT_FOUND', message: 'Organisation not found' } }),
        ],
      });
      const client = createApiClient({ fetch: api.fetch, createEventSource });
      client.setAccessToken('token-1');

      client.streamEvents('/events', { onEvent: vi.fn() });
      await vi.advanceTimersByTimeAsync(STREAM_RETRY_MS * 3);

      expect(FakeEventSource.instances).toHaveLength(0);
      expect(api.calls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
