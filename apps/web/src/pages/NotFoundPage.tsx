import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-zinc-50 px-4 text-center">
      <p className="text-sm font-medium text-accent-600">404</p>
      <h1 className="text-2xl font-semibold text-zinc-900">Page not found</h1>
      <Link to="/" className="text-sm font-medium text-accent-600 hover:underline">
        Back to the dashboard
      </Link>
    </main>
  );
}
