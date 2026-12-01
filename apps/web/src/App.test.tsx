// The auth flow end to end in the browser app, against a fake API.
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  anonymousHandlers,
  apiError,
  createFakeApi,
  json,
  me,
  renderApp,
  session,
} from './test/render-app';

/** A fake API where `ada@example.com` / `correct horse battery` can log in. */
function apiWithAccount() {
  return createFakeApi({
    ...anonymousHandlers(),
    'POST /api/auth/login': (body) => {
      const { email, password } = body as { email: string; password: string };
      return email === 'ada@example.com' && password === 'correct horse battery'
        ? json(200, session())
        : apiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    },
  });
}

/** From now on /me succeeds, as it does for a logged-in user. */
const allowMe = (api: ReturnType<typeof createFakeApi>) => {
  api.handlers['GET /api/auth/me'] = () => json(200, me());
};

async function logIn(
  user: ReturnType<typeof renderApp>['user'],
  password = 'correct horse battery',
) {
  await user.type(await screen.findByLabelText('Email'), 'ada@example.com');
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Log in' }));
}

describe('auth flow', () => {
  it('sends an anonymous visitor to the login page', async () => {
    renderApp('/monitors', apiWithAccount());

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument();
  });

  it('logs in and shows the app with the user and organisation', async () => {
    const api = apiWithAccount();
    const { user } = renderApp('/login', api);
    allowMe(api);

    await logIn(user);

    expect(await screen.findByRole('heading', { name: 'Monitors' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Monitors' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
    expect(await screen.findByText('Analytical Engines')).toBeInTheDocument();
    // /me was called with the access token from the login response.
    expect(api.requests.find((r) => r.route === 'GET /api/auth/me')?.authorization).toBe(
      'Bearer token-1',
    );
  });

  it('shows the error for a wrong password and stays on the login page', async () => {
    const { user } = renderApp('/login', apiWithAccount());

    await logIn(user, 'wrong password');

    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect');
    expect(screen.getByRole('heading', { name: 'Log in' })).toBeInTheDocument();
  });

  it('returns to the page the visitor first asked for after logging in', async () => {
    const api = apiWithAccount();
    const { user } = renderApp('/alerts', api);
    allowMe(api);

    await logIn(user);

    expect(await screen.findByRole('heading', { name: 'Alerts' })).toBeInTheDocument();
  });

  it('restores the session from the refresh cookie on start, without the login form', async () => {
    const api = createFakeApi({
      ...anonymousHandlers(),
      'POST /api/auth/refresh': () => json(200, session('restored')),
      'GET /api/auth/me': () => json(200, me()),
    });

    renderApp('/settings', api);

    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Log in' })).not.toBeInTheDocument();
  });

  it('restores the session with a single refresh even when StrictMode runs effects twice', async () => {
    // Two refreshes would send the same one-time refresh token twice; the server treats
    // that as theft and revokes every session of the user.
    const api = createFakeApi({
      ...anonymousHandlers(),
      'POST /api/auth/refresh': () => json(200, session()),
      'GET /api/auth/me': () => json(200, me()),
    });

    renderApp('/monitors', api, { strictMode: true });

    expect(await screen.findByRole('heading', { name: 'Monitors' })).toBeInTheDocument();
    expect(api.requests.filter((r) => r.route === 'POST /api/auth/refresh')).toHaveLength(1);
  });

  it('sends a signed-in user away from the login page', async () => {
    const api = createFakeApi({
      ...anonymousHandlers(),
      'POST /api/auth/refresh': () => json(200, session()),
      'GET /api/auth/me': () => json(200, me()),
    });

    renderApp('/login', api);

    expect(await screen.findByRole('heading', { name: 'Monitors' })).toBeInTheDocument();
  });

  it('logs out: calls the API and goes back to the login page', async () => {
    const api = createFakeApi({
      ...anonymousHandlers(),
      'POST /api/auth/refresh': () => json(200, session()),
      'GET /api/auth/me': () => json(200, me()),
    });
    const { user } = renderApp('/monitors', api);

    await user.click(await screen.findByRole('button', { name: 'Log out' }));

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument();
    expect(api.requests.map((r) => r.route)).toContain('POST /api/auth/logout');
  });

  it('goes back to the login page when the session expires while the app is open', async () => {
    // Start signed in, but the access token is rejected and the refresh cookie is no longer valid.
    let refreshes = 0;
    const api = createFakeApi({
      ...anonymousHandlers(),
      'POST /api/auth/refresh': () =>
        ++refreshes === 1
          ? json(200, session())
          : apiError(401, 'INVALID_REFRESH_TOKEN', 'Session expired'),
      'GET /api/auth/me': () => apiError(401, 'UNAUTHENTICATED', 'Missing or invalid access token'),
    });

    renderApp('/monitors', api);

    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument();
    expect(refreshes).toBe(2);
  });
});

describe('register', () => {
  const fill = async (user: ReturnType<typeof renderApp>['user'], password: string) => {
    await user.type(await screen.findByLabelText('Your name'), 'Ada Lovelace');
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.type(screen.getByLabelText('Password'), password);
    await user.type(screen.getByLabelText('Organisation name'), 'Analytical Engines');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
  };

  it('shows server validation errors next to their field', async () => {
    const api = createFakeApi({
      ...anonymousHandlers(),
      'POST /api/auth/register': () =>
        apiError(400, 'VALIDATION_ERROR', 'Invalid request', [
          { path: ['password'], message: 'must be at most 72 bytes' },
        ]),
    });
    const { user } = renderApp('/register', api);

    await fill(user, 'a'.repeat(80));

    const password = screen.getByLabelText('Password');
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(password).toHaveAccessibleDescription('Must be at most 72 bytes');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows "email taken" as a form error', async () => {
    const api = createFakeApi({
      ...anonymousHandlers(),
      'POST /api/auth/register': () =>
        apiError(409, 'EMAIL_TAKEN', 'An account with this email already exists'),
    });
    const { user } = renderApp('/register', api);

    await fill(user, 'correct horse battery');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'An account with this email already exists',
    );
  });

  it('creates the account and opens the app', async () => {
    const api = createFakeApi({
      ...anonymousHandlers(),
      'POST /api/auth/register': () => json(201, session()),
    });
    const { user } = renderApp('/register', api);
    allowMe(api);

    await fill(user, 'correct horse battery');

    expect(await screen.findByRole('heading', { name: 'Monitors' })).toBeInTheDocument();
    expect(api.requests.find((r) => r.route === 'POST /api/auth/register')?.body).toEqual({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'correct horse battery',
      organizationName: 'Analytical Engines',
    });
  });

  it('has no invite code field when the server does not require one', async () => {
    const api = createFakeApi(anonymousHandlers());
    renderApp('/register', api);

    await screen.findByLabelText('Your name');
    await waitFor(() =>
      expect(api.requests.some((r) => r.route === 'GET /api/auth/registration')).toBe(true),
    );
    expect(screen.queryByLabelText('Invite code')).not.toBeInTheDocument();
  });

  it('asks for the invite code when the server requires one, and sends it', async () => {
    const api = createFakeApi({
      ...anonymousHandlers(),
      'GET /api/auth/registration': () => json(200, { inviteRequired: true }),
      'POST /api/auth/register': () =>
        apiError(403, 'INVALID_INVITE_CODE', 'A valid invite code is required to register'),
    });
    const { user } = renderApp('/register', api);

    await user.type(await screen.findByLabelText('Invite code'), 'wrong-code-123');
    await fill(user, 'correct horse battery');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A valid invite code is required to register',
    );
    expect(api.requests.find((r) => r.route === 'POST /api/auth/register')?.body).toMatchObject({
      inviteCode: 'wrong-code-123',
    });
  });
});
