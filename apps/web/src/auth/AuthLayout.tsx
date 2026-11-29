import type { ReactNode } from 'react';
import { Logo } from '../components/Logo';

/** The centred card around the login and register forms. */
export function AuthLayout({
  title,
  footer,
  children,
}: {
  title: string;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-12">
      <Logo className="mb-8" />
      <div className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="mb-6 text-xl font-semibold text-zinc-900">{title}</h1>
        {children}
      </div>
      <p className="mt-6 text-sm text-zinc-600">{footer}</p>
    </main>
  );
}
