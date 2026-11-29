// The processor against the real test database and a local HTTP server.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testDb } from '../../test/db.js';
import { createMonitor, createOrganization } from '../../test/factories.js';
import { startTestServer, type TestServer } from '../../test/http-server.js';
import { checks, monitors } from '../db/schema.js';
import { processCheck } from './check-processor.js';

let server: TestServer;
let orgId: string;

beforeAll(async () => {
  server = await startTestServer();
  orgId = (await createOrganization()).id;
});

afterAll(async () => {
  await server.close();
});

const checksFor = (monitorId: string) =>
  testDb.select().from(checks).where(eq(checks.monitorId, monitorId));

const storedMonitor = async (monitorId: string) =>
  (await testDb.select().from(monitors).where(eq(monitors.id, monitorId)))[0]!;

describe('processCheck', () => {
  it('stores a successful check and updates last_checked_at', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/200` });

    const outcome = await processCheck({ db: testDb }, { monitorId: monitor.id });

    expect(outcome).toMatchObject({ status: 'checked', result: { ok: true, statusCode: 200 } });
    const [check] = await checksFor(monitor.id);
    expect(check).toMatchObject({ ok: true, statusCode: 200, error: null });
    expect(check!.responseTimeMs).toBeGreaterThanOrEqual(0);
    expect((await storedMonitor(monitor.id)).lastCheckedAt).toEqual(check!.checkedAt);
  });

  it('stores a failed check with its error', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/503` });

    await processCheck({ db: testDb }, { monitorId: monitor.id });

    const [check] = await checksFor(monitor.id);
    expect(check).toMatchObject({
      ok: false,
      statusCode: 503,
      error: 'Unexpected status 503 (expected 2xx or 3xx)',
    });
  });

  it("uses the monitor's current settings (method, timeout, expected status)", async () => {
    const monitor = await createMonitor({
      orgId,
      url: `${server.url}/slow/3000`,
      method: 'HEAD',
      intervalSeconds: 30,
      timeoutMs: 1000,
    });

    await processCheck({ db: testDb }, { monitorId: monitor.id });

    const [check] = await checksFor(monitor.id);
    expect(check).toMatchObject({ ok: false, statusCode: null, error: 'Timed out after 1000 ms' });
    expect(server.requests.at(-1)).toMatchObject({ method: 'HEAD', path: '/slow/3000' });
  });

  it('does not change the monitor status (incidents arrive in a later PR)', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/500` });

    await processCheck({ db: testDb }, { monitorId: monitor.id });

    expect(await storedMonitor(monitor.id)).toMatchObject({
      status: 'pending',
      consecutiveFailures: 0,
    });
  });

  it('skips a paused monitor without making a request', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/200`, isPaused: true });
    const requestsBefore = server.requests.length;

    const outcome = await processCheck({ db: testDb }, { monitorId: monitor.id });

    expect(outcome).toEqual({ status: 'skipped', monitorId: monitor.id, reason: 'paused' });
    expect(await checksFor(monitor.id)).toHaveLength(0);
    expect(server.requests).toHaveLength(requestsBefore);
  });

  it('skips a monitor that was deleted after its job was queued', async () => {
    const monitorId = '33333333-3333-4333-8333-333333333333';

    const outcome = await processCheck({ db: testDb }, { monitorId });

    expect(outcome).toEqual({ status: 'skipped', monitorId, reason: 'not_found' });
  });

  it('skips a monitor deleted while its request was in flight', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/slow/301` });

    const processing = processCheck({ db: testDb }, { monitorId: monitor.id });
    // Delete only once the request has reached the server, i.e. after the monitor was loaded.
    await vi.waitFor(() => {
      expect(server.requests.some((r) => r.path === '/slow/301')).toBe(true);
    });
    await testDb.delete(monitors).where(eq(monitors.id, monitor.id));

    expect(await processing).toEqual({
      status: 'skipped',
      monitorId: monitor.id,
      reason: 'not_found',
    });
  });

  it('rejects malformed job data', async () => {
    await expect(processCheck({ db: testDb }, { monitorId: 'not-a-uuid' })).rejects.toThrow();
  });
});
