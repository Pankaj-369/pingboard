import { Router } from 'express';
import type { AppDeps } from '../../app.js';
import { SSE_HEARTBEAT_MS } from '../../config/constants.js';
import { requireAuthFromQuery } from '../../middleware/auth.js';
import { createRequireRole, getMembership, ROLES } from '../../middleware/rbac.js';

/**
 * Mounted at /api/orgs/:orgId/events. A Server-Sent Events stream of the org's live
 * events (checks, incidents), for the dashboard. Any member may listen.
 *
 * SSE is a normal HTTP response that never ends: each event is a `data: <json>` block
 * followed by a blank line, and lines starting with `:` are comments the browser ignores.
 */
export function eventsRouter({ db, orgEvents }: AppDeps): Router {
  const router = Router({ mergeParams: true });

  router.get(
    '/',
    requireAuthFromQuery,
    createRequireRole(db)(...ROLES.anyMember),
    async (req, res) => {
      const { orgId } = getMembership(req);

      // Set (not sent yet): if subscribing fails, the error handler can still reply with JSON.
      res.status(200).set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        // Tells nginx-style proxies not to buffer the stream.
        'X-Accel-Buffering': 'no',
      });

      const subscribed = orgEvents.subscribe(orgId, {
        // The worker's JSON never contains a newline, so it fits on one `data:` line.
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
      res.on('close', () => clearInterval(heartbeat));
    },
  );

  return router;
}
