// Who is logged in, for the whole app. On start it tries to restore the session from the
// refresh cookie (the access token was only in memory, so a reload lost it).
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../lib/api-context';
import type { Session } from '../lib/api-client';
import { authApi, type LoginInput, type RegisterInput, type User } from '../lib/auth-api';

export type AuthState =
  { status: 'loading' } | { status: 'anonymous' } | { status: 'authenticated'; user: User };

interface AuthContextValue {
  state: AuthState;
  login: (input: LoginInput) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const client = useApi();
  const queryClient = useQueryClient();
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  // Restore the session on start. In development StrictMode runs this effect twice;
  // the client's single-flight refresh turns that into one request.
  useEffect(() => {
    let active = true;
    // If the server can't be reached there's no session to show either: go to login.
    void client.refresh().then(
      (session) => {
        if (active) setState(session ? signedIn(session) : { status: 'anonymous' });
      },
      () => {
        if (active) setState({ status: 'anonymous' });
      },
    );
    return () => {
      active = false;
    };
  }, [client]);

  // The refresh cookie expired or was revoked while the app was open.
  useEffect(
    () =>
      client.onSessionExpired(() => {
        queryClient.clear();
        setState({ status: 'anonymous' });
      }),
    [client, queryClient],
  );

  const startSession = (session: Session) => {
    client.setAccessToken(session.accessToken);
    setState(signedIn(session));
  };

  const value: AuthContextValue = {
    state,
    login: async (input) => startSession(await authApi.login(client, input)),
    register: async (input) => startSession(await authApi.register(client, input)),
    logout: async () => {
      // Even if the request fails (e.g. offline), forget the session locally.
      await authApi.logout(client).catch(() => {});
      client.setAccessToken(null);
      queryClient.clear();
      setState({ status: 'anonymous' });
    },
  };

  return <AuthContext value={value}>{children}</AuthContext>;
}

const signedIn = (session: Session): AuthState => ({ status: 'authenticated', user: session.user });

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
