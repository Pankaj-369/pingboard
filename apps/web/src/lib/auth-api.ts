// Typed wrappers for the /api/auth endpoints.
import type { ApiClient, Session } from './api-client';

export type User = Session['user'];

export interface Organization {
  id: string;
  name: string;
  slug: string;
  role: 'owner' | 'admin' | 'member';
}

export interface Me {
  user: User;
  organizations: Organization[];
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegisterInput extends LoginInput {
  name: string;
  organizationName: string;
  /** Only sent when the server requires one (see `registration`). */
  inviteCode?: string;
}

export interface RegistrationInfo {
  inviteRequired: boolean;
}

export const authApi = {
  login: (client: ApiClient, input: LoginInput) =>
    client.request<Session>('/api/auth/login', { method: 'POST', body: input }),

  register: (client: ApiClient, input: RegisterInput) =>
    client.request<Session>('/api/auth/register', { method: 'POST', body: input }),

  registration: (client: ApiClient) =>
    client.request<RegistrationInfo>('/api/auth/registration'),

  logout: (client: ApiClient) => client.request<void>('/api/auth/logout', { method: 'POST' }),

  me: (client: ApiClient) => client.request<Me>('/api/auth/me'),
};
