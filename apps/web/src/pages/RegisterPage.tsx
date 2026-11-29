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

export function RegisterPage() {
  const { register } = useAuth();
  const location = useLocation();
  const mutation = useMutation({ mutationFn: register });
  const errors = mutation.isError ? toFormErrors(mutation.error) : { fields: {} };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => readText(form, name);
    mutation.mutate({
      name: field('name'),
      email: field('email'),
      password: field('password'),
      organizationName: field('organizationName'),
    });
  };

  return (
    <AuthLayout
      title="Create your account"
      footer={
        <>
          Already have an account?{' '}
          <Link
            to="/login"
            state={location.state as FromState | null}
            className="font-medium text-accent-600 hover:underline"
          >
            Log in
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4">
        {errors.form && <ErrorAlert message={errors.form} />}
        <TextField
          label="Your name"
          name="name"
          autoComplete="name"
          required
          maxLength={100}
          error={errors.fields.name}
        />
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
          autoComplete="new-password"
          required
          minLength={8}
          hint="At least 8 characters"
          error={errors.fields.password}
        />
        <TextField
          label="Organisation name"
          name="organizationName"
          autoComplete="organization"
          required
          maxLength={100}
          hint="Usually your team or company name."
          error={errors.fields.organizationName}
        />
        <Button type="submit" loading={mutation.isPending} className="w-full">
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
