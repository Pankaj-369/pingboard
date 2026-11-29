export function Spinner({ className = 'size-5' }: { className?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={`inline-block animate-spin rounded-full border-2 border-current border-r-transparent ${className}`}
    />
  );
}

/** Shown while the app checks whether there's a session to restore. */
export function FullPageSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center text-accent-600">
      <Spinner className="size-8" />
    </div>
  );
}
