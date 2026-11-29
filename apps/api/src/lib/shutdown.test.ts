import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { runShutdownSteps } from './shutdown.js';

const silent = pino({ level: 'silent' });

describe('runShutdownSteps', () => {
  it('runs the steps in order, each after the previous one has finished', async () => {
    const order: string[] = [];
    const step = (name: string, ms: number) => ({
      name,
      run: () =>
        new Promise<void>((resolve) => setTimeout(() => resolve(void order.push(name)), ms)),
    });

    const ok = await runShutdownSteps(
      [step('worker', 30), step('queue', 10), step('redis', 0)],
      silent,
    );

    expect(ok).toBe(true);
    expect(order).toEqual(['worker', 'queue', 'redis']);
  });

  it('keeps going after a failing step and reports the failure', async () => {
    const ran: string[] = [];

    const ok = await runShutdownSteps(
      [
        { name: 'broken', run: () => Promise.reject(new Error('boom')) },
        { name: 'db', run: () => Promise.resolve(void ran.push('db')) },
      ],
      silent,
    );

    expect(ok).toBe(false);
    expect(ran).toEqual(['db']);
  });
});
