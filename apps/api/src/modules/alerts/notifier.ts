// Sends a Notification to one channel: a signed webhook POST or an email. Used by the
// alerts worker for incident alerts and by the API for "send a test notification".
import nodemailer from 'nodemailer';
import type { Logger } from 'pino';
import { fetch, type Dispatcher, type Response } from 'undici';
import type { Env } from '../../config/env.js';
import type { AlertChannelConfig } from '../../db/schema.js';
import { decryptSecret, type SecretKeyring } from '../../lib/secret-box.js';
import { SIGNATURE_HEADER, signWebhook, TIMESTAMP_HEADER } from '../../lib/webhook-signature.js';
import { classifyCheckError } from '../../worker/check-executor.js';
import { toWebhookPayload, type Notification } from './notification.js';

export const WEBHOOK_TIMEOUT_MS = 10_000;
const USER_AGENT = 'Pingboard/0.1 (alerts)';

/**
 * A failed delivery. The message is stored as the delivery's last_error, so it never
 * contains the URL. `code` is a stable reason for logs and metrics.
 */
export class DeliveryError extends Error {
  override name = 'DeliveryError';
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export interface ChannelTarget {
  type: 'webhook' | 'email';
  config: AlertChannelConfig;
}

export interface Notifier {
  /** Resolves when the receiver accepted the notification; throws a DeliveryError otherwise. */
  send(channel: ChannelTarget, notification: Notification): Promise<void>;
}

/** The part of a nodemailer transport we use, so tests can pass a fake or a JSON transport. */
export interface Mailer {
  sendMail(message: { from: string; to: string; subject: string; text: string }): Promise<unknown>;
}

export interface NotifierOptions {
  mailer: Mailer;
  /** Sender address for emails, e.g. "Pingboard <alerts@example.com>". */
  from: string;
  /** SSRF-guarded connection pool for webhooks (createSafeDispatcher). */
  dispatcher: Dispatcher;
  /** Decrypts webhook signing secrets, which are stored encrypted. */
  secrets: SecretKeyring;
  now?: () => Date;
}

export function createNotifier({
  mailer,
  from,
  dispatcher,
  secrets,
  now = () => new Date(),
}: NotifierOptions): Notifier {
  return {
    async send(channel, notification) {
      if (channel.type === 'webhook' && 'url' in channel.config) {
        await sendWebhook(dispatcher, secrets, channel.config, notification, now());
      } else if (channel.type === 'email' && 'to' in channel.config) {
        await sendEmail(mailer, from, channel.config.to, notification);
      } else {
        throw new DeliveryError(
          `Channel config does not match its type (${channel.type})`,
          'CONFIG_MISMATCH',
        );
      }
    },
  };
}

async function sendWebhook(
  dispatcher: Dispatcher,
  keyring: SecretKeyring,
  stored: { url: string; secret: string },
  notification: Notification,
  sentAt: Date,
): Promise<void> {
  // The only place the plaintext URL and secret exist: decrypted for this one request,
  // never stored, logged or returned.
  let url: string;
  let secret: string;
  try {
    url = decryptSecret(stored.url, keyring);
    secret = decryptSecret(stored.secret, keyring);
  } catch {
    throw new DeliveryError(
      'Could not decrypt the webhook settings (check ALERT_SECRET_KEY)',
      'DECRYPT_FAILED',
    );
  }
  const body = JSON.stringify(toWebhookPayload(notification, sentAt));
  const timestamp = String(Math.floor(sentAt.getTime() / 1000));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
        [TIMESTAMP_HEADER]: timestamp,
        [SIGNATURE_HEADER]: signWebhook(secret, timestamp, body),
      },
      body,
      // Not followed: a redirect could send the signed alert (and our request) to a
      // host the user never entered, e.g. an internal address.
      redirect: 'manual',
      signal: controller.signal,
      dispatcher,
    });
    // We only need the status; free the connection.
    await response.body?.cancel();
  } catch (error) {
    const { code, message } = classifyCheckError(error, WEBHOOK_TIMEOUT_MS);
    throw new DeliveryError(message, code);
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new DeliveryError(
      `Webhook redirected (status ${response.status}); redirects are not followed`,
      'REDIRECT',
    );
  }
  if (!response.ok) {
    throw new DeliveryError(`Webhook responded with status ${response.status}`, 'HTTP_STATUS');
  }
}

async function sendEmail(
  mailer: Mailer,
  from: string,
  to: string,
  notification: Notification,
): Promise<void> {
  const details: string[] = [];
  if (notification.monitor)
    details.push(`Monitor: ${notification.monitor.name} (${notification.monitor.url})`);
  if (notification.incident) {
    details.push(`Started: ${notification.incident.startedAt.toISOString()}`);
    if (notification.incident.resolvedAt) {
      details.push(`Resolved: ${notification.incident.resolvedAt.toISOString()}`);
    }
  }
  const text = [notification.text, ...(details.length ? ['', ...details] : [])].join('\n');

  try {
    await mailer.sendMail({ from, to, subject: `[Pingboard] ${notification.subject}`, text });
  } catch (error) {
    throw new DeliveryError(
      `Email failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
      'EMAIL_FAILED',
    );
  }
}

type SmtpEnv = Pick<Env, 'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_SECURE' | 'SMTP_USER' | 'SMTP_PASS'>;

/**
 * An SMTP mailer, or, when SMTP_HOST isn't set (local development), one that writes the
 * email to the log instead so alerts can be seen without a mail server.
 */
export function createMailer(smtp: SmtpEnv, log: Logger): Mailer {
  if (!smtp.SMTP_HOST) {
    return {
      sendMail(message) {
        log.info(
          { to: message.to, subject: message.subject, text: message.text },
          'SMTP not configured: email logged instead of sent',
        );
        return Promise.resolve();
      },
    };
  }

  return nodemailer.createTransport({
    host: smtp.SMTP_HOST,
    port: smtp.SMTP_PORT,
    secure: smtp.SMTP_SECURE,
    ...(smtp.SMTP_USER && { auth: { user: smtp.SMTP_USER, pass: smtp.SMTP_PASS } }),
    // Fail within seconds instead of hanging a job on an unreachable mail server.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}
