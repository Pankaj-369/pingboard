import { describe, expect, it } from 'vitest';
import {
  buildIncidentNotification,
  buildTestNotification,
  formatDuration,
  toWebhookPayload,
  type IncidentContext,
} from './notification.js';

const startedAt = new Date('2026-01-01T12:00:00Z');
const context: IncidentContext = {
  monitor: { id: 'm1', name: 'API', url: 'https://api.example.com' },
  incident: { id: 'i1', startedAt, resolvedAt: null, cause: 'Timed out after 10000 ms' },
};

describe('formatDuration', () => {
  it.each([
    [0, '0s'],
    [45_000, '45s'],
    [12 * 60_000 + 5_000, '12m 5s'],
    [60 * 60_000, '1h'],
    [3 * 3_600_000 + 2 * 60_000 + 9_000, '3h 2m'],
    [2 * 86_400_000 + 4 * 3_600_000, '2d 4h'],
  ])('%i ms → %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe('buildIncidentNotification', () => {
  it('says which monitor is down and why', () => {
    const notification = buildIncidentNotification('opened', context);

    expect(notification).toMatchObject({
      event: 'incident.opened',
      subject: 'API is DOWN',
      text: '🔴 API is DOWN: Timed out after 10000 ms (https://api.example.com)',
    });
  });

  it('says how long a resolved incident lasted', () => {
    const resolvedAt = new Date(startedAt.getTime() + 12 * 60_000 + 5_000);
    const notification = buildIncidentNotification('resolved', {
      ...context,
      incident: { ...context.incident, resolvedAt },
    });

    expect(notification).toMatchObject({
      event: 'incident.resolved',
      subject: 'API is back UP',
      text: '✅ API is back UP after 12m 5s (https://api.example.com)',
    });
  });

  it('copes with an incident without a recorded cause', () => {
    const notification = buildIncidentNotification('opened', {
      ...context,
      incident: { ...context.incident, cause: null },
    });

    expect(notification.text).toContain('unknown error');
  });
});

describe('toWebhookPayload', () => {
  it('carries the message as both `text` (Slack) and `content` (Discord)', () => {
    const sentAt = new Date('2026-01-01T12:01:00Z');
    const payload = toWebhookPayload(buildTestNotification('Ops'), sentAt);

    expect(payload).toEqual({
      event: 'test',
      text: '🔔 Test alert from Pingboard: the channel "Ops" works.',
      content: '🔔 Test alert from Pingboard: the channel "Ops" works.',
      monitor: null,
      incident: null,
      sentAt,
    });
  });
});
