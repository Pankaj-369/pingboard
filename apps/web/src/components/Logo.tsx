export function Logo({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-2 text-lg font-semibold text-zinc-900 ${className}`}
    >
      <span aria-hidden className="size-2.5 rounded-full bg-accent-600 ring-4 ring-accent-100" />
      Pingboard
    </span>
  );
}
