/** A dependency check: resolves if the dependency is reachable, rejects otherwise. */
export type DependencyCheck = () => Promise<unknown>;

export type CheckResult = 'ok' | 'error';

export interface ReadinessReport {
  ready: boolean;
  checks: Record<string, CheckResult>;
}

/** Rejects if `promise` has not settled within `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Runs every check in parallel, each with its own timeout, and reports which
 * dependencies are reachable. Ready only if all of them are.
 * The checks are passed in, so this can be unit-tested with fake checks.
 */
export async function checkReadiness(
  checks: Record<string, DependencyCheck>,
  timeoutMs = 2_000,
): Promise<ReadinessReport> {
  const names = Object.keys(checks);
  const outcomes = await Promise.allSettled(
    names.map((name) => withTimeout(checks[name]!(), timeoutMs)),
  );

  const results: Record<string, CheckResult> = {};
  names.forEach((name, i) => {
    results[name] = outcomes[i]?.status === 'fulfilled' ? 'ok' : 'error';
  });

  return { ready: Object.values(results).every((r) => r === 'ok'), checks: results };
}
