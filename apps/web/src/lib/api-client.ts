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

// Requests where a 401 means "wrong password" or "no session", not "token expired":
// refreshing and retrying them would make no sense (and could loop).
const NO_REFRESH_PATHS = ['/api/auth/login', '/api/auth/register', REFRESH_PATH];

export function createApiClient({
  fetch: fetchImpl = (...args) => fetch(...args),
  createEventSource = (url) => new EventSource(url),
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

  /**
   * Gets a new access token using the refresh cookie. Returns null if there's no valid
   * session. Single-flight: if a refresh is already running, callers share it instead of
   * starting another. That matters because refresh tokens rotate (each works once): two
   * parallel refreshes would send the same cookie twice, the server would see a reused
   * token and log the user out everywhere.
   */
  function refresh(): Promise<Session | null> {
    refreshing ??= (async () => {
      try {
        const session = await parse<Session>(await send(REFRESH_PATH, { method: 'POST' }));
        accessToken = session.accessToken;
        return session;
      } catch {
        accessToken = null;
        return null;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  /** Sends a request; on 401 refreshes the token once and retries. */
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
   * Opens a Server-Sent Events stream; returns the function that closes it. EventSource
   * can't send headers, so the access token goes in the URL (the API redacts it in logs).
   *
   * EventSource reconnects by itself after an error, but always to the same URL, so with
   * a token that may have expired in the meantime. Instead we close it, wait, make one
   * normal request (which refreshes an expired token, see request()) and open a new
   * stream with the current token.
   */
  function streamEvents(path: string, { onEvent, onReconnect }: EventStreamHandlers): () => void {
    let source: EventSource | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let failed = false;

    const connect = () => {
      if (stopped) return;
      source = createEventSource(`${path}?access_token=${encodeURIComponent(accessToken ?? '')}`);
      source.onopen = () => {
        if (failed) onReconnect?.();
        failed = false;
      };
      source.onmessage = (message: MessageEvent<string>) => onEvent(JSON.parse(message.data));
      source.onerror = () => {
        source?.close();
        failed = true;
        retryTimer = setTimeout(() => {
          // If the session can't be refreshed, request() reports it expired and the app
          // logs out, which closes this stream. Other failures just mean "try again".
          void request('/api/auth/me')
            .catch(() => {})
            .then(connect);
        }, STREAM_RETRY_MS);
      };
    };

    connect();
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
