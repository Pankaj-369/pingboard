/** Stands in for pages built in later PRs, so the navigation already works end to end. */
export function PlaceholderPage({ title, description }: { title: string; description: string }) {
  return (
    <section>
      <h1 className="text-2xl font-semibold text-zinc-900">{title}</h1>
      <p className="mt-2 text-sm text-zinc-600">{description}</p>
    </section>
  );
}
