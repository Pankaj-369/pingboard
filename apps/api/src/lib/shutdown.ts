// Graceful shutdown shared by the API and the worker. Docker (and Ctrl+C) send a signal;
// instead of dying mid-request or mid-check, we stop taking new work, let current work
// finish, close connections in order, and then exit.
import type { Logger } from 'pino';

export interface ShutdownStep {
  name: string;
  run: () => Promise<unknown>;
}

/**
 * Runs the steps one after another, in order (later steps often depend on earlier ones,
 * e.g. the queue must close before the Redis connection it uses). A failing step is
 * logged and the rest still run. Returns true if every step succeeded.
 */
export async function runShutdownSteps(steps: ShutdownStep[], log: Logger): Promise<boolean> {
  let ok = true;
  for (const step of steps) {
    try {
      await step.run();
      log.debug({ step: step.name }, 'Shutdown step done');
    } catch (error) {
      ok = false;
      log.error({ err: error, step: step.name }, 'Shutdown step failed');
    }
  }
  return ok;
}

/**
 * On SIGTERM/SIGINT, runs the steps and exits (code 1 if any step failed). If they take
 * longer than `timeoutMs`, exits anyway so a stuck connection can't block a deploy.
 * A second signal while shutting down is ignored.
 */
export function registerShutdown(steps: ShutdownStep[], log: Logger, timeoutMs: number): void {
  let shuttingDown = false;

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'Shutting down');

    setTimeout(() => {
      log.error({ timeoutMs }, 'Shutdown timed out, exiting anyway');
      process.exit(1);
    }, timeoutMs).unref();

    void runShutdownSteps(steps, log).then((ok) => process.exit(ok ? 0 : 1));
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
