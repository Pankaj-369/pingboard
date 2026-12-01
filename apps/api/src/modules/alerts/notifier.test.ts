import nodemailer from 'nodemailer';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testDispatcher, testKeyring } from '../../../test/db.js';
import { startTestServer, unusedPortUrl, type TestServer } from '../../../test/http-server.js';
import { encryptSecret } from '../../lib/secret-box.js';
import { createSafeDispatcher } from '../../lib/url-safety.js';
import { verifyWebhookSignature } from '../../lib/webhook-signature.js';
import { buildTestNotification } from './notification.js';
import { createMailer, createNotifier, DeliveryError, type Mailer } from './notifier.js';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(async () => {
  await server.close();
});

const secret = 'whsec_notifier-test';
const sentAt = new Date('2026-01-01T12:00:00.000Z');
const notification = buildTestNotification('Ops');
const noMail: Mailer = { sendMail: () => Promise.reject(new Error('not used')) };
/** Webhooks to the local test server need the unguarded pool; secrets use the test key. */
const shared = { dispatcher: testDispatcher, secrets: testKeyring };
const notifier = createNotifier({
  ...shared,
  mailer: noMail,
  from: 'Pingboard <a@b.c>',
  now: () => sentAt,
});
// Stored channels hold the URL and secret encrypted; the notifier decrypts them to send.
const webhook = (url: string) => ({
  type: 'webhook' as const,
  config: { url: encryptSecret(url, testKeyring), secret: encryptSecret(secret, testKeyring) },
});

describe('webhook channel', () => {
  it('POSTs the JSON payload with a signature the receiver can verify', async () => {
    await notifier.send(webhook(`${server.url}/status/204`), notification);

    const request = server.requests.at(-1)!;
    expect(request).toMatchObject({ method: 'POST', path: '/status/204' });
    expect(request.headers['content-type']).toBe('application/json');
    expect(JSON.parse(request.body)).toEqual({
      event: 'test',
      text: notification.text,
      content: notification.text,
      monitor: null,
      incident: null,
      sentAt: '2026-01-01T12:00:00.000Z',
    });

    const verify = (withSecret: string) =>
      verifyWebhookSignature({
        secret: withSecret,
        body: request.body,
        timestamp: request.headers['x-pingboard-timestamp'] as string,
        signature: request.headers['x-pingboard-signature'] as string,
        now: sentAt.getTime(),
      });
    expect(request.headers['x-pingboard-timestamp']).toBe(String(sentAt.getTime() / 1000));
    expect(verify(secret)).toBe(true);
    expect(verify('whsec_wrong')).toBe(false);
  });

  it('fails on a non-2xx response, without the URL in the error', async () => {
    const url = `${server.url}/status/500`;
    const sending = notifier.send(webhook(url), notification);

    await expect(sending).rejects.toThrow(DeliveryError);
    await expect(sending).rejects.toThrow('Webhook responded with status 500');
    await expect(sending).rejects.not.toThrow(server.url);
  });

  it('does not follow redirects', async () => {
    const before = server.requests.length;

    await expect(notifier.send(webhook(`${server.url}/redirect`), notification)).rejects.toThrow(
      'Webhook redirected (status 301); redirects are not followed',
    );
    expect(server.requests).toHaveLength(before + 1);
  });

  it('fails with a readable error when nothing is listening', async () => {
    await expect(notifier.send(webhook(await unusedPortUrl()), notification)).rejects.toThrow(
      'Connection refused',
    );
  });
});

describe('webhook security', () => {
  it('refuses to send when the secret cannot be decrypted, without revealing it', async () => {
    const before = server.requests.length;
    const tampered = {
      type: 'webhook' as const,
      config: { url: `${server.url}/status/204`, secret: 'whsec_plaintext-not-encrypted' },
    };

    const sending = notifier.send(tampered, notification);

    await expect(sending).rejects.toThrow(
      'Could not decrypt the webhook settings (check ALERT_SECRET_KEY)',
    );
    await expect(sending).rejects.not.toThrow('plaintext-not-encrypted');
    expect(server.requests).toHaveLength(before);
  });

  it('refuses to connect to a private address with the SSRF guard on', async () => {
    const guarded = createSafeDispatcher({ allowPrivate: false });
    const guardedNotifier = createNotifier({
      ...shared,
      dispatcher: guarded,
      mailer: noMail,
      from: 'x@y.z',
    });
    const before = server.requests.length;

    try {
      // The test server listens on 127.0.0.1: loopback, so the guard refuses it.
      await expect(
        guardedNotifier.send(webhook(`${server.url}/status/204`), notification),
      ).rejects.toThrow('Refused: the host points to a private or internal network address');
      expect(server.requests).toHaveLength(before);
    } finally {
      await guarded.close();
    }
  });
});

describe('email channel', () => {
  it('sends the notification as a plain-text email', async () => {
    // nodemailer's JSON transport builds the message without sending it anywhere.
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const sendMail = vi.spyOn(transport, 'sendMail');
    const mailNotifier = createNotifier({
      ...shared,
      mailer: transport,
      from: 'Pingboard <a@b.c>',
    });

    await mailNotifier.send({ type: 'email', config: { to: 'ops@example.com' } }, notification);

    expect(sendMail).toHaveBeenCalledWith({
      from: 'Pingboard <a@b.c>',
      to: 'ops@example.com',
      subject: '[Pingboard] Test alert',
      text: notification.text,
    });
  });

  it('wraps a mail server error in a DeliveryError', async () => {
    const failing: Mailer = {
      sendMail: () => Promise.reject(new Error('Greeting never received')),
    };
    const mailNotifier = createNotifier({ ...shared, mailer: failing, from: 'x@y.z' });

    await expect(
      mailNotifier.send({ type: 'email', config: { to: 'ops@example.com' } }, notification),
    ).rejects.toThrow('Email failed: Greeting never received');
  });
});

describe('createMailer', () => {
  it('logs the email instead of sending it when SMTP is not configured', async () => {
    const lines: string[] = [];
    const log = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const mailer = createMailer(
      {
        SMTP_HOST: undefined,
        SMTP_PORT: 587,
        SMTP_SECURE: false,
        SMTP_USER: undefined,
        SMTP_PASS: undefined,
      },
      log,
    );

    await mailer.sendMail({ from: 'a@b.c', to: 'ops@example.com', subject: 'Hi', text: 'Body' });

    expect(JSON.parse(lines[0]!)).toMatchObject({
      to: 'ops@example.com',
      subject: 'Hi',
      text: 'Body',
      msg: 'SMTP not configured: email logged instead of sent',
    });
  });
});
