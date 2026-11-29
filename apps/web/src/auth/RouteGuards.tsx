// Route wrappers: RequireAuth for the app, RedirectIfAuthenticated for login/register.
import { Navigate, Outlet, useLocation } from 'react-router';
import { FullPageSpinner } from '../components/Spinner';
import { useAuth } from './AuthProvider';

/** Where to go after logging in, remembered when an anonymous user hits a protected page. */
export interface FromState {
  from?: { pathname: string };
}

export function RequireAuth() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'loading') return <FullPageSpinner />;
  if (state.status === 'anonymous') {
    return <Navigate to="/login" replace state={{ from: location } satisfies FromState} />;
  }
  return <Outlet />;
}

/**
 * For login and register. Once the user is authenticated (already, or by submitting the
 * form) it sends them on: to the page they originally asked for, or to /monitors. The
 * forms themselves never navigate, so there is one place that decides where to go.
 */
export function RedirectIfAuthenticated() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'loading') return <FullPageSpinner />;
  if (state.status === 'authenticated') {
    const from = (location.state as FromState | null)?.from?.pathname ?? '/monitors';
    return <Navigate to={from} replace />;
  }
  return <Outlet />;
}
