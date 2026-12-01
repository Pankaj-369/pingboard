import { Router, type Request } from 'express';
import type { AppDeps } from '../../app.js';
import { AppError } from '../../lib/errors.js';
import type { UrlSafetyOptions } from '../../lib/url-safety.js';
import { getUserId, requireAuth } from '../../middleware/auth.js';
import { createRateLimiter, type RateLimitOptions } from '../../middleware/rate-limit.js';
import { createRequireRole, getMembership, ROLES } from '../../middleware/rbac.js';
import {
  alertChannelParamsSchema,
  createAlertChannelSchema,
  listDeliveriesQuerySchema,
  updateAlertChannelSchema,
} from './schemas.js';
import * as alertService from './service.js';

const orgIdOf = (req: Request) => getMembership(req).orgId;

/** A malformed channel id can't match any channel, so it is a 404 like any unknown id. */
function channelIdOf(req: Request): string {
  const parsed = alertChannelParamsSchema.safeParse(req.params);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'Alert channel not found');
  return parsed.data.channelId;
}

/** Mounted at /api/orgs/:orgId/alert-channels. Members read; admins and owners write. */
export function alertChannelsRouter(
  { db, redis, notifier, secrets }: AppDeps,
  urlSafety: UrlSafetyOptions,
  testRateLimit: RateLimitOptions,
): Router {
  const writeDeps: alertService.ChannelWriteDeps = { db, urlSafety, secrets };
  const router = Router({ mergeParams: true });
  const requireRole = createRequireRole(db);
  const canRead = requireRole(...ROLES.anyMember);
  const canWrite = requireRole(...ROLES.editors);
  const toPublicChannel = (channel: alertService.AlertChannel) =>
    alertService.toPublicChannel(channel, secrets);

  router.use(requireAuth);

  router.get('/', canRead, async (req, res) => {
    const channels = await alertService.listChannels(db, orgIdOf(req));
    res.json({ channels: channels.map(toPublicChannel) });
  });

  router.post('/', canWrite, async (req, res) => {
    const input = createAlertChannelSchema.parse(req.body);
    const { channel, secret } = await alertService.createChannel(writeDeps, orgIdOf(req), input);
    res.status(201).json({ channel: toPublicChannel(channel), ...(secret && { secret }) });
  });

  router.get('/:channelId', canRead, async (req, res) => {
    const channel = await alertService.getChannel(db, orgIdOf(req), channelIdOf(req));
    res.json({ channel: toPublicChannel(channel) });
  });

  router.patch('/:channelId', canWrite, async (req, res) => {
    const channelId = channelIdOf(req);
    const patch = updateAlertChannelSchema.parse(req.body);
    const channel = await alertService.updateChannel(writeDeps, orgIdOf(req), channelId, patch);
    res.json({ channel: toPublicChannel(channel) });
  });

  router.delete('/:channelId', canWrite, async (req, res) => {
    await alertService.deleteChannel(db, orgIdOf(req), channelIdOf(req));
    res.status(204).end();
  });

  // Per user (not per IP): it's an authenticated action, and many users can share an IP.
  const testLimiter = createRateLimiter(redis, 'channel-test', testRateLimit, getUserId);

  router.post('/:channelId/test', canWrite, testLimiter, async (req, res) => {
    await alertService.sendTestNotification({ db, notifier }, orgIdOf(req), channelIdOf(req));
    res.json({ delivered: true });
  });

  return router;
}

/** Mounted at /api/orgs/:orgId/alert-deliveries. Recent deliveries, for any member. */
export function alertDeliveriesRouter({ db }: AppDeps): Router {
  const router = Router({ mergeParams: true });

  router.get('/', requireAuth, createRequireRole(db)(...ROLES.anyMember), async (req, res) => {
    const { limit } = listDeliveriesQuerySchema.parse(req.query);
    res.json({ deliveries: await alertService.listRecentDeliveries(db, orgIdOf(req), limit) });
  });

  return router;
}
