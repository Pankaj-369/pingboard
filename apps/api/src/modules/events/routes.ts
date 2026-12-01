import { Router } from 'express';
import { z } from 'zod';
import type { AppDeps } from '../../app.js';
import { SSE_HEARTBEAT_MS } from '../../config/constants.js';
import { AppError } from '../../lib/errors.js';
import { getUserId, requireAuth } from '../../middleware/auth.js';
import { createRateLimiter, type RateLimitOptions } from '../../middleware/rate-limit.js';
import { createRequireRole, getMembership, ROLES } from '../../middleware/rbac.js';
import { issueTicket, redeemTicket } from './service.js';

const streamQuerySchema = z.object({ ticket: z.string().min(1).max(200) });

const invalidTicket = () =>
  new AppError(401, 'INVALID_TICKET', 'Missing, expired or already used ticket');

/**
 * Mounted at /api/orgs/:orgId/events. A Server-Sent Events stream of the org's live
 * events (checks, incidents, monitor changes), for the dashboard. Any member may listen.
 *
 * SSE is a normal HTTP response that never ends: each event is a `data: <json>` block
 * followed by a blank line, and lines starting with `:` are comments the browser ignores.
 */
export function eventsRouter(
  { db, redis, orgEvents }: AppDeps,
  maxAgeMs: number,
  rateLimit: RateLimitOptions,
): Router {
  const router = Router({ mergeParams: true });
  // Tickets per user (the request is authenticated); streams per IP (it isn't, yet).
  const ticketLimiter = createRateLimiter(redis, 'events-ticket', rateLimit, getUserId);
  const streamLimiter = createRateLimiter(redis, 'events-stream', rateLimit);

  // Step 1: a normal authenticated request (Bearer token, membership checked) gets a
  // single-use ticket for this org.
  router.post(
    '/ticket',
    requireAuth,
    ticketLimiter,
    createRequireRole(db)(...ROLES.anyMember),
    async (req, res) => {
      const ticket = await issueTicket(redis, {
        userId: getUserId(req),
        orgId: getMembership(req).orgId,
      });
      res.status(201).json({ ticket });
    },
  );

  // Step 2: EventSource opens the stream with ?ticket=. The ticket is used up here and
  // decides the org; the :orgId in the URL only has to agree with it.
  router.get('/', streamLimiter, async (req, res) => {
    const query = streamQuerySchema.safeParse(req.query);
    if (!query.success) throw invalidTicket();
    const ticket = await redeemTicket(redis, query.data.ticket);
    // :orgId comes from the mount path (mergeParams), which the route's types can't see.
    const urlOrgId = (req.params as { orgId?: string }).orgId;
    if (!ticket || ticket.orgId !== urlOrgId) throw invalidTicket();
    const { orgId } = ticket;

    // Set (not sent yet): if subscribing fails, the error handler can still reply with JSON.
    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      // Tells nginx-style proxies not to buffer the stream.
      'X-Accel-Buffering': 'no',
    });

    const subscribed = orgEvents.subscribe(orgId, {
      // Published JSON never contains a newline, so it fits on one `data:` line.
      send: (message) => res.write(`data: ${message}\n\n`),
      end: () => res.end(),
    });
    // The browser closed the tab, or the stream was ended. Registered before the await so
    // a browser that leaves while we are still subscribing is cleaned up too.
    res.on('close', () => {
      // A failed subscribe already went to the error handler; a failed unsubscribe only
      // leaves an idle subscription behind.
      void subscribed.then((unsubscribe) => unsubscribe()).catch(() => {});
    });

    await subscribed;
    if (res.closed) return;
    res.flushHeaders();
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), SSE_HEARTBEAT_MS);
    // Membership is only checked when a ticket is issued, so no stream lives forever: the
    // client reconnects with a new ticket, and a removed member is refused then.
    const maxAge = setTimeout(() => res.end(), maxAgeMs);
    res.on('close', () => {
      clearInterval(heartbeat);
      clearTimeout(maxAge);
    });
  });

  return router;
}
