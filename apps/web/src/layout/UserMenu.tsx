import { useMutation, useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { Button } from '../components/Button';
import { useApi } from '../lib/api-context';
import { authApi } from '../lib/auth-api';

/** Who's signed in, their organisation, and the logout button. */
export function UserMenu() {
  const { state, logout } = useAuth();
  const client = useApi();
  // The first API call that goes through the token refresh flow if the access token expired.
  const me = useQuery({ queryKey: ['me'], queryFn: () => authApi.me(client) });
  const logoutMutation = useMutation({ mutationFn: logout });

  const name = state.status === 'authenticated' ? state.user.name : '';
  const organization = me.data?.organizations[0]?.name;

  return (
    <div className="flex items-center justify-between gap-2 border-zinc-200 md:border-t md:pt-4">
      <div className="min-w-0 px-2 text-sm">
        <p className="truncate font-medium text-zinc-900">{name}</p>
        <p className="truncate text-zinc-500">{organization ?? (me.isPending ? '…' : '')}</p>
      </div>
      <Button
        variant="ghost"
        onClick={() => logoutMutation.mutate()}
        loading={logoutMutation.isPending}
      >
        Log out
      </Button>
    </div>
  );
}
