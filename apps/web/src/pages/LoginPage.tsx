import { useMutation } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { AuthLayout } from '../auth/AuthLayout';
import { useAuth } from '../auth/AuthProvider';
import type { FromState } from '../auth/RouteGuards';
import { Button } from '../components/Button';
import { ErrorAlert } from '../components/ErrorAlert';
import { TextField } from '../components/TextField';
import { readText } from '../lib/form-data';
import { toFormErrors } from '../lib/form-errors';

export function LoginPage() {
  const { login } = useAuth();
  const location = useLocation();
  // After success there's nothing to do here: the route guard sees the new session and
  // navigates on.
  const mutation = useMutation({ mutationFn: login });
  const errors = mutation.isError ? toFormErrors(mutation.error) : { fields: {} };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    mutation.mutate({ email: readText(form, 'email'), password: readText(form, 'password') });
  };

  return (
    <AuthLayout
      title="Log in"
      footer={
        <>
          No account yet?{' '}
          <Link
            to="/register"
            state={location.state as FromState | null}
            className="font-medium text-accent-600 hover:underline"
          >
            Create one
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4">
        {errors.form && <ErrorAlert message={errors.form} />}
        <TextField
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          required
          error={errors.fields.email}
        />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          error={errors.fields.password}
        />
        <Button type="submit" loading={mutation.isPending} className="w-full">
          Log in
        </Button>
      </form>
    </AuthLayout>
  );
}
