// Single-use tickets for the live-events stream. EventSource can't send an Authorization
// header, so the browser first asks for a ticket with a normal authenticated request, then
// opens the stream with `?ticket=`. The ticket says who the user is and which org they may
// watch; the stream trusts only that, never anything else in the URL.
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { SSE_TICKET_TTL_SECONDS } from '../../config/constants.js';
import { generateToken, sha256 } from '../../lib/crypto.js';

export interface EventTicket {
  userId: string;
  orgId: string;
}

const ticketSchema = z.object({ userId: z.uuid(), orgId: z.uuid() });

// Only the hash is the key, like refresh tokens: reading Redis doesn't reveal usable tickets.
const ticketKey = (ticket: string) => `sse-ticket:${sha256(ticket)}`;

/** Stores a new random ticket for 30 seconds and returns it. */
export async function issueTicket(redis: Redis, owner: EventTicket): Promise<string> {
  const ticket = generateToken();
  await redis.set(ticketKey(ticket), JSON.stringify(owner), 'EX', SSE_TICKET_TTL_SECONDS);
  return ticket;
}

/**
 * Uses up a ticket. GETDEL reads and deletes in one atomic command, so two requests with
 * the same ticket can never both get it. Null if unknown, expired or already used.
 */
export async function redeemTicket(redis: Redis, ticket: string): Promise<EventTicket | null> {
  const stored = await redis.getdel(ticketKey(ticket));
  if (!stored) return null;
  const parsed = ticketSchema.safeParse(JSON.parse(stored));
  return parsed.success ? parsed.data : null;
}
