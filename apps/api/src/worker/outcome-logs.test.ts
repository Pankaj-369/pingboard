// Every check and every alert attempt logs exactly one line with stable fields, and
// never a URL or a secret. Captures the real log output of the processors.
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDb, testDispatcher, testNotifier } from '../../test/db.js';
import {
  createAlertChannel,
  createAlertDelivery,
  createIncident,
  createMonitor,
  createOrganization,
} from '../../test/factories.js';
import { startTestServer, type TestServer } from '../../test/http-server.js';
import { processAlert } from './alert-processor.js';
import { processCheck } from './check-processor.js';

let server: TestServer;
let orgId: string;
beforeAll(async () => {
  server = await startTestServer();
  orgId = (await createOrganization()).id;
});
afterAll(() => server.close());

/** A logger that keeps every line it writes, parsed. */
function captureLog() {
  const raw: string[] = [];
  const log = pino({ level: 'info' }, { write: (line: string) => raw.push(line) });
  return { log, raw, lines: () => raw.map((line) => JSON.parse(line) as Record<string, unknown>) };
}

const noop = { publish: () => Promise.resolve(), enqueue: () => Promise.resolve() };

describe('check outcome log', () => {
  it('logs one line per check with stable fields and no URL', async () => {
    const monitor = await createMonitor({ orgId, url: `${server.url}/status/503` });
    const { log, raw, lines } = captureLog();

    await processCheck(
      { db: testDb, events: noop, alerts: noop, dispatcher: testDispatcher, log },
      { monitorId: monitor.id },
    );

    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({
      msg: 'Check done',
      monitorId: monitor.id,
      ok: false,
      statusCode: 503,
      responseTimeMs: expect.any(Number) as unknown,
      errorCode: 'UNEXPECTED_STATUS',
      durationMs: expect.any(Number) as unknown,
    });
    expect(raw.join('')).not.toContain(server.url);
    expect(raw.join('')).not.toContain('/status/503');
  });
});

describe('alert outcome log', () => {
  it('logs one line per attempt with stable fields, and no URL or secret', async () => {
    const monitor = await createMonitor({ orgId });
    const incident = await createIncident({ monitorId: monitor.id });
    const secret = 'whsec_never-in-logs';
    const channel = await createAlertChannel({
      orgId,
      config: { url: `${server.url}/status/500`, secret },
    });
    const delivery = await createAlertDelivery({ channelId: channel.id, incidentId: incident.id });
    const { log, raw, lines } = captureLog();

    await expect(
      processAlert(
        { db: testDb, notifier: testNotifier, log },
        { deliveryId: delivery.id },
        { number: 2, max: 5 },
      ),
    ).rejects.toThrow('status 500');

    expect(lines()).toEqual([
      expect.objectContaining({
        msg: 'Alert attempt',
        deliveryId: delivery.id,
        channelType: 'webhook',
        attempt: 2,
        maxAttempts: 5,
        status: 'retrying',
        errorCode: 'HTTP_STATUS',
      }),
    ]);
    for (const leak of [server.url, '/status/500', secret]) {
      expect(raw.join('')).not.toContain(leak);
    }
  });

  it('logs a sent alert', async () => {
    const monitor = await createMonitor({ orgId });
    const incident = await createIncident({ monitorId: monitor.id });
    const channel = await createAlertChannel({
      orgId,
      type: 'email',
      config: { to: 'ops@example.com' },
    });
    const delivery = await createAlertDelivery({ channelId: channel.id, incidentId: incident.id });
    const { log, lines } = captureLog();

    await processAlert(
      { db: testDb, notifier: testNotifier, log },
      { deliveryId: delivery.id },
      { number: 1, max: 5 },
    );

    expect(lines()).toEqual([
      expect.objectContaining({
        deliveryId: delivery.id,
        channelType: 'email',
        attempt: 1,
        status: 'sent',
      }),
    ]);
  });
});
