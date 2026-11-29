// Renders the whole app (providers, router, pages) against a fake API, so tests drive it
// the way a user would: through the page, never by calling components' internals.
import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { App } from '../App';
import { AuthProvider } from '../auth/AuthProvider';
import { createApiClient } from '../lib/api-client';
import { ApiProvider } from '../lib/api-context';
import { createQueryClient } from '../lib/query-client';

type Handler = (body: unknown) => Response;

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const apiError = (status: number, code: string, message: string, issues?: unknown[]) =>
  json(status, { error: { code, message, ...(issues && { issues }) } });

export const ADA = { id: 'u1', email: 'ada@example.com', name: 'Ada Lovelace' };
export const session = (token = 'token-1') => ({ accessToken: token, user: ADA });
export const me = () => ({
  user: ADA,
  organizations: [
    { id: 'o1', name: 'Analytical Engines', slug: 'analytical-engines', role: 'owner' },
  ],
});

/**
 * A fake API. `handlers` maps "METHOD /path" to a function returning the response;
 * tests can replace handlers at any time. Every request is recorded.
 */
export function createFakeApi(handlers: Record<string, Handler>) {
  const requests: { route: string; body: unknown; authorization?: string }[] = [];
  const fetch = (path: string, init: RequestInit = {}) => {
    const route = `${init.method ?? 'GET'} ${path}`;
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const headers = (init.headers ?? {}) as Record<string, string>;
    requests.push({ route, body, authorization: headers.authorization });
    const handler = handlers[route];
    return Promise.resolve(
      handler ? handler(body) : apiError(404, 'NOT_FOUND', `No handler for ${route}`),
    );
  };
  return { fetch: fetch as typeof globalThis.fetch, handlers, requests };
}

/** Handlers for a visitor without a session. */
export const anonymousHandlers = (): Record<string, Handler> => ({
  'POST /api/auth/refresh': () =>
    apiError(401, 'INVALID_REFRESH_TOKEN', 'Session expired, please log in again'),
  'GET /api/auth/me': () => apiError(401, 'UNAUTHENTICATED', 'Missing or invalid access token'),
  'POST /api/auth/logout': () => new Response(null, { status: 204 }),
});

export function renderApp(
  path: string,
  api: ReturnType<typeof createFakeApi>,
  { strictMode = false } = {},
) {
  const client = createApiClient({ fetch: api.fetch });
  const queryClient = createQueryClient();
  const user = userEvent.setup();
  // StrictMode is what main.tsx uses; in development it runs every effect twice.
  const Wrapper = strictMode ? StrictMode : ({ children }: { children: ReactNode }) => children;
  render(
    <Wrapper>
      <ApiProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[path]}>
            <AuthProvider>
              <App />
            </AuthProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </ApiProvider>
    </Wrapper>,
  );
  return { user, client };
}
