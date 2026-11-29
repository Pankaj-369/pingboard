// What an alert says, independent of how it's sent. Pure functions, unit-tested; the
// notifier turns a Notification into a webhook request or an email.

export type NotificationEvent = 'incident.opened' | 'incident.resolved' | 'test';

export interface Notification {
  event: NotificationEvent;
  /** Short line for email subjects. */
  subject: string;
  /** One-paragraph message: Slack shows `text`, Discord shows `content`, email uses it as body. */
  text: string;
  monitor: { id: string; name: string; url: string } | null;
  incident: {
    id: string;
    startedAt: Date;
    resolvedAt: Date | null;
    cause: string | null;
  } | null;
}

export interface IncidentContext {
  monitor: { id: string; name: string; url: string };
  incident: { id: string; startedAt: Date; resolvedAt: Date | null; cause: string | null };
}

/** "45s", "12m 5s", "3h 2m", "2d 4h": the two largest units, enough for an alert. */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const units: [string, number][] = [
    ['d', Math.floor(totalSeconds / 86_400)],
    ['h', Math.floor(totalSeconds / 3600) % 24],
    ['m', Math.floor(totalSeconds / 60) % 60],
    ['s', totalSeconds % 60],
  ];
  const first = units.findIndex(([, value]) => value > 0);
  if (first === -1) return '0s';
  return units
    .slice(first, first + 2)
    .filter(([, value]) => value > 0)
    .map(([unit, value]) => `${value}${unit}`)
    .join(' ');
}

export function buildIncidentNotification(
  event: 'opened' | 'resolved',
  { monitor, incident }: IncidentContext,
): Notification {
  if (event === 'opened') {
    const cause = incident.cause ?? 'unknown error';
    return {
      event: 'incident.opened',
      subject: `${monitor.name} is DOWN`,
      text: `🔴 ${monitor.name} is DOWN: ${cause} (${monitor.url})`,
      monitor,
      incident,
    };
  }

  const downFor = incident.resolvedAt
    ? ` after ${formatDuration(incident.resolvedAt.getTime() - incident.startedAt.getTime())}`
    : '';
  return {
    event: 'incident.resolved',
    subject: `${monitor.name} is back UP`,
    text: `✅ ${monitor.name} is back UP${downFor} (${monitor.url})`,
    monitor,
    incident,
  };
}

export function buildTestNotification(channelName: string): Notification {
  return {
    event: 'test',
    subject: 'Test alert',
    text: `🔔 Test alert from Pingboard: the channel "${channelName}" works.`,
    monitor: null,
    incident: null,
  };
}

/**
 * The JSON body of every webhook. `text` makes it a valid Slack message and `content` a
 * valid Discord message, so users can paste a Slack or Discord webhook URL directly;
 * the other fields are for custom receivers.
 */
export function toWebhookPayload(notification: Notification, sentAt: Date) {
  const { event, text, monitor, incident } = notification;
  return { event, text, content: text, monitor, incident, sentAt };
}
