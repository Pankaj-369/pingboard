// The one place the frontend talks to the API. It keeps the access token in memory and
// refreshes it transparently:
//
//   request ──► 401? ──► POST /api/auth/refresh (sends the httpOnly cookie)
//                          ├─ ok   → store the new access token, retry the request once
//                          └─ fail → forget the token, tell the app "session expired"
//
// The access token lives only in a variable: not in localStorage, where any injected
// script could read it. A page reload loses it, so the app calls refresh() on start
// to get a new one from the cookie.

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    issues?: { path: (string | number)[]; message: string }[];
  };
}

/** An error response from the API (or a network failure, as status 0). */
export class ApiError extends Error {
  override name = 'ApiError';

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues: ApiErrorBody['error']['issues'] = [],
  ) {
    super(message);
  }
}

export interface Session {
  accessToken: string;
  user: { id: string; email: string; name: string };
}

export interface ApiClientOptions {
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** Injectable for tests (jsdom has no EventSource). */
  createEventSource?: (url: string) => EventSource;
  /**
   * Coordinates refreshes between browser tabs. Defaults to the Web Locks API; null (or a
   * browser without it) means refreshes are only coordinated within this tab.
   */
  locks?: Pick<LockManager, 'request'> | null;
}

export interface EventStreamHandlers {
  /** Called with each event's parsed JSON. */
  onEvent: (event: unknown) => void;
  /** Called when the stream is back after a failure: events may have been missed meanwhile. */
  onReconnect?: () => void;
}

/** Wait before reopening a stream that failed (server restarting, network gone, …). */
export const STREAM_RETRY_MS = 5_000;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
}

const REFRESH_PATH = '/api/auth/refresh';
/** Same name in every tab of this origin, so their refreshes take turns. */
const REFRESH_LOCK = 'pingboard-refresh';

// Requests where a 401 means "wrong password" or "no session", not "token expired":
// refreshing and retrying them would make no sense (and could loop).
const NO_REFRESH_PATHS = ['/api/auth/login', '/api/auth/register', REFRESH_PATH];

export function createApiClient({
  fetch: fetchImpl = (...args) => fetch(...args),
  createEventSource = (url) => new EventSource(url),
  locks = globalThis.navigator?.locks ?? null,
}: ApiClientOptions = {}) {
  let accessToken: string | null = null;
  // Told when the session can't be refreshed any more (the user must log in again).
  const sessionExpiredListeners = new Set<() => void>();
  // The refresh in progress, shared by everyone who needs it (see refresh()).
  let refreshing: Promise<Session | null> | null = null;

  async function send(path: string, { method = 'GET', body }: RequestOptions): Promise<Response> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    try {
      return await fetchImpl(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // Send and accept cookies (the refresh cookie) on same-origin requests.
        credentials: 'same-origin',
      });
    } catch {
      throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check your connection.');
    }
  }

  async function parse<T>(response: Response): Promise<T> {
    if (response.status === 204) return undefined as T;
    const data: unknown = await response.json().catch(() => null);
    if (response.ok) return data as T;

    const error = (data as Partial<ApiErrorBody> | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? `Request failed (${response.status})`,
      error?.issues,
    );
  }

  /** Runs `task` while holding the cross-tab refresh lock, or directly without Web Locks. */
  const withRefreshLock = <T>(task: () => Promise<T>): Promise<T> =>
    locks ? locks.request(REFRESH_LOCK, task) : task();

  /**
   * Gets a new access token using the refresh cookie.
   *
   * - resolves to the session on success
   * - resolves to null when the server says the session is over (401/403): log in again
   * - throws an ApiError when the server can't be reached (status 0) or fails (5xx). That
   *   says nothing about the session, so the current token is kept and the caller can
   *   try again later.
   *
   * Refresh tokens rotate (each works once), so two refreshes must never send the same
   * cookie: the server would see a reused token and log the user out everywhere.
   * - Within a tab, single-flight: callers share the refresh in progress.
   * - Between tabs, a Web Lock makes them take turns. The second tab's request then
   *   carries the cookie the first one just received.
   */
  function refresh(): Promise<Session | null> {
    refreshing ??= withRefreshLock(async () => {
      const response = await send(REFRESH_PATH, { method: 'POST' });
      if (response.status === 401 || response.status === 403) {
        accessToken = null;
        return null;
      }
      const session = await parse<Session>(response);
      accessToken = session.accessToken;
      return session;
    }).finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  /**
   * Sends a request; on 401 refreshes the token once and retries. If the refresh itself
   * can't get through (offline, 5xx), its error is thrown and the session is kept.
   */
  async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const response = await send(path, options);
    if (response.status !== 401 || NO_REFRESH_PATHS.includes(path)) return parse<T>(response);

    const session = await refresh();
    if (!session) {
      sessionExpiredListeners.forEach((listener) => listener());
      return parse<T>(response); // throws the original 401
    }
    // Retry exactly once. If this is a 401 again, it's returned as an error, not retried.
    return parse<T>(await send(path, options));
  }

  /**
   * Opens a Server-Sent Events stream at `path`; returns the function that closes it.
   *
   * EventSource can't send headers, so each connection first asks for a single-use ticket
   * at `POST <path>/ticket` with a normal request (Bearer token, refreshed on 401 like any
   * other) and then opens `<path>?ticket=...`. The access token never appears in a URL.
   *
   * EventSource would reconnect by itself after an error, but with the same URL, i.e. a
   * ticket that is already used. So we close it and connect again with a new ticket.
   */
  function streamEvents(path: string, { onEvent, onReconnect }: EventStreamHandlers): () => void {
    let source: EventSource | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    // Set after a failure, so the next successful open can report "you may have missed events".
    let failed = false;

    const retryLater = () => {
      failed = true;
      retryTimer = setTimeout(() => void connect(), STREAM_RETRY_MS);
    };

    async function connect() {
      if (stopped) return;
      let ticket: string;
      try {
        ({ ticket } = await request<{ ticket: string }>(`${path}/ticket`, { method: 'POST' }));
      } catch (error) {
        // Logged out (401) or no longer a member (403/404): retrying can't help. Anything
        // else (offline, 5xx, rate limited) is worth another try.
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return;
        retryLater();
        return;
      }
      if (stopped) return;

      source = createEventSource(`${path}?ticket=${encodeURIComponent(ticket)}`);
      let opened = false;
      source.onopen = () => {
        opened = true;
        if (failed) onReconnect?.();
        failed = false;
      };
      source.onmessage = (message: MessageEvent<string>) => onEvent(JSON.parse(message.data));
      source.onerror = () => {
        source?.close();
        // A stream that was open has ended, usually the server's 10-minute limit:
        // reconnect at once. One that never opened waits first, so a broken server
        // isn't hammered.
        if (opened) {
          failed = true;
          void connect();
        } else {
          retryLater();
        }
      };
    }

    void connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      source?.close();
    };
  }

  return {
    request,
    streamEvents,
    refresh,
    setAccessToken(token: string | null) {
      accessToken = token;
    },
    hasAccessToken: () => accessToken !== null,
    /** Subscribes to "session expired"; returns the unsubscribe function. */
    onSessionExpired(listener: () => void) {
      sessionExpiredListeners.add(listener);
      return () => {
        sessionExpiredListeners.delete(listener);
      };
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
