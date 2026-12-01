// Starts the real API and worker entrypoints as child processes, sends a real SIGTERM and
// checks that each one shuts down cleanly (exit code 0) before its own shutdown timeout.
// Unit tests cover the shutdown steps; this covers the wiring: every connection, server
// and BullMQ worker really closes, so nothing keeps the process alive.
//
// Skipped on Windows: there, child.kill('SIGTERM') ends the process immediately without
// running signal handlers, so the test would prove nothing. CI runs it on Linux.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { API_SHUTDOWN_TIMEOUT_MS, WORKER_SHUTDOWN_TIMEOUT_MS } from '../src/config/constants.js';
import { unusedPortUrl } from './http-server.js';
import { getTestConnections } from './test-env.js';

const apiDir = fileURLToPath(new URL('..', import.meta.url));
const { databaseUrl, redisUrl } = getTestConnections();

/**
 * Runs `entry` with tsx, waits for `readyLine` in its (JSON) log, sends SIGTERM, and
 * resolves with the exit code and how long the shutdown took.
 */
async function startAndStop(entry: string, readyLine: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ['--import', 'tsx', entry], {
    cwd: apiDir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      JWT_ACCESS_SECRET: 'test-only-jwt-secret-0123456789abcdef',
      METRICS_TOKEN: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${entry} never got ready:\n${output}`)),
      20_000,
    );
    const check = () => {
      if (output.includes(readyLine)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', check);
    void exited.then(() => reject(new Error(`${entry} exited before it was ready:\n${output}`)));
  });

  const stoppedAt = Date.now();
  child.kill('SIGTERM');
  const code = await exited;
  return { code, shutdownMs: Date.now() - stoppedAt, output };
}

describe.skipIf(process.platform === 'win32')('graceful shutdown of the real processes', () => {
  it('the API exits with code 0 on SIGTERM', { timeout: 40_000 }, async () => {
    const port = new URL(await unusedPortUrl()).port;

    const { code, shutdownMs, output } = await startAndStop('src/server.ts', 'API listening', {
      PORT: port,
    });

    expect(code, output).toBe(0);
    expect(shutdownMs).toBeLessThan(API_SHUTDOWN_TIMEOUT_MS);
  });

  it('the worker exits with code 0 on SIGTERM', { timeout: 60_000 }, async () => {
    const { code, shutdownMs, output } = await startAndStop(
      'src/worker.ts',
      'Worker started, schedulers synced',
      {},
    );

    expect(code, output).toBe(0);
    expect(shutdownMs).toBeLessThan(WORKER_SHUTDOWN_TIMEOUT_MS);
  });
});
