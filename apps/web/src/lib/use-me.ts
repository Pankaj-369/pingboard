import { useQuery } from '@tanstack/react-query';
import { useApi } from './api-context';
import { authApi, type Organization } from './auth-api';

/** The signed-in user and their organisations (cached: every caller shares one request). */
export function useMe() {
  const client = useApi();
  return useQuery({ queryKey: ['me'], queryFn: () => authApi.me(client) });
}

/**
 * The organisation the app shows. Undefined while loading.
 * shortcut: always the first membership; add an org switcher when users can join more orgs.
 */
export function useCurrentOrg(): Organization | undefined {
  return useMe().data?.organizations[0];
}
