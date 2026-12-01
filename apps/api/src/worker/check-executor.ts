// Makes one HTTP request to a monitor's URL and reports what happened. No database,
// no queue: easy to test against a local HTTP server.
import { fetch, type Dispatcher } from 'undici';

export interface CheckTarget {
  url: string;
  method: 'GET' | 'HEAD';
  timeoutMs: number;
  /** null = any 2xx or 3xx counts as up. */
  expectedStatus: number | null;
}

export interface CheckResult {
  ok: boolean;
  /** null when no response arrived (timeout, DNS failure, connection refused, ...). */
  statusCode: number | null;
  /** Time until the response headers arrived. null when there was no response. */
  responseTimeMs: number | null;
  /** Human-readable reason when ok is false, shown on the dashboard. */
  error: string | null;
  /**
   * A stable, machine-readable reason when ok is false (TIMEOUT, ECONNREFUSED,
   * UNEXPECTED_STATUS, ...), for logs and metrics. Never contains a host name. Not stored.
   */
  errorCode: string | null;
}

/** Why a request failed: a stable code plus the message shown on the dashboard. */
export interface CheckError {
  code: string;
  message: string;
}

const USER_AGENT = 'Pingboard/0.1 (uptime monitor)';
/** Redirects followed before a check fails. Each hop is a new connection, guarded again. */
export const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_ERROR_LENGTH = 500;

/** Whether a status code counts as "up" for this monitor. */
export function isExpectedStatus(status: number, expected: number | null): boolean {
  return expected === null ? status >= 200 && status < 400 : status === expected;
}

/** Network error codes (from Node's `error.cause.code`) mapped to readable messages. */
const NETWORK_ERRORS: Record<string, string> = {
  ENOTFOUND: 'DNS lookup failed: host not found',
  EAI_AGAIN: 'DNS lookup failed: temporary DNS error',
  ECONNREFUSED: 'Connection refused',
  ECONNRESET: 'Connection reset by server',
  UND_ERR_SOCKET: 'Connection closed by server',
  ETIMEDOUT: 'Connection timed out',
  UND_ERR_CONNECT_TIMEOUT: 'Connection timed out',
  EHOSTUNREACH: 'Host unreachable',
  ERR_BLOCKED_ADDRESS: 'Refused: the host points to a private or internal network address',
  ENETUNREACH: 'Network unreachable',
};

function isTlsErrorCode(code: string): boolean {
  return (
    code.startsWith('ERR_TLS_') ||
    code.startsWith('ERR_SSL_') ||
    code.includes('CERT') || // CERT_HAS_EXPIRED, DEPTH_ZERO_SELF_SIGNED_CERT, ...
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
  );
}

/**
 * Turns whatever fetch threw into a code and a short message for the dashboard. fetch
 * wraps the real reason: it throws `TypeError: fetch failed` with the network error in
 * `cause`.
 */
export function classifyCheckError(error: unknown, timeoutMs: number): CheckError {
  if (error instanceof Error && error.name === 'AbortError') {
    return { code: 'TIMEOUT', message: `Timed out after ${timeoutMs} ms` };
  }

  const cause = error instanceof Error ? error.cause : undefined;
  const code = (cause as { code?: unknown } | undefined)?.code;
  const causeMessage = cause instanceof Error ? cause.message : undefined;

  let result: CheckError;
  if (typeof code === 'string' && NETWORK_ERRORS[code]) {
    result = { code, message: NETWORK_ERRORS[code] };
  } else if (typeof code === 'string' && isTlsErrorCode(code)) {
    result = { code: 'TLS_ERROR', message: `TLS error: ${causeMessage ?? code}` };
  } else if (causeMessage === 'bad port') {
    // fetch refuses a list of ports used by other protocols (e.g. 25 for SMTP).
    result = { code: 'BAD_PORT', message: 'Port not allowed for HTTP requests' };
  } else {
    const detail = causeMessage ?? (error instanceof Error ? error.message : String(error));
    result = { code: 'REQUEST_FAILED', message: `Request failed: ${detail}` };
  }
  return { ...result, message: result.message.slice(0, MAX_ERROR_LENGTH) };
}

/** Just the message of classifyCheckError. */
export function describeCheckError(error: unknown, timeoutMs: number): string {
  return classifyCheckError(error, timeoutMs).message;
}

/**
 * Requests the URL, following up to MAX_REDIRECTS redirects, and gives up after
 * `timeoutMs` in total. Never throws: every failure becomes a result with ok=false,
 * because a site being down is a normal outcome for an uptime checker, not a bug.
 *
 * `dispatcher` is the SSRF-guarded connection pool (createSafeDispatcher): a hop to a
 * private address is refused before any connection is made, so it fails the check.
 * Redirects are followed here, not by fetch, so each hop's URL is checked to be http(s).
 */
export async function executeCheck(
  target: CheckTarget,
  dispatcher: Dispatcher,
): Promise<CheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), target.timeoutMs);
  const startedAt = performance.now();
  const failed = ({ code, message }: CheckError): CheckResult => ({
    ok: false,
    statusCode: null,
    responseTimeMs: null,
    error: message,
    errorCode: code,
  });

  try {
    let url = target.url;
    for (let hop = 0; ; hop++) {
      const response = await fetch(url, {
        method: target.method,
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': USER_AGENT },
        dispatcher,
      });
      // We only need the status: drop the body instead of downloading a whole page.
      await response.body?.cancel();

      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location) {
        if (hop === MAX_REDIRECTS) {
          return failed({
            code: 'TOO_MANY_REDIRECTS',
            message: `Too many redirects (more than ${MAX_REDIRECTS})`,
          });
        }
        const next = new URL(location, url);
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          return failed({
            code: 'UNSUPPORTED_REDIRECT',
            message: `Redirect to an unsupported protocol (${next.protocol})`,
          });
        }
        url = next.href;
        continue;
      }

      const responseTimeMs = Math.round(performance.now() - startedAt);
      const ok = isExpectedStatus(response.status, target.expectedStatus);
      return {
        ok,
        statusCode: response.status,
        responseTimeMs,
        error: ok ? null : unexpectedStatusMessage(response.status, target.expectedStatus),
        errorCode: ok ? null : 'UNEXPECTED_STATUS',
      };
    }
  } catch (error) {
    // new URL() throws a TypeError for a garbage Location header; classifyCheckError
    // turns that into "Request failed: Invalid URL".
    return failed(classifyCheckError(error, target.timeoutMs));
  } finally {
    clearTimeout(timer);
  }
}

function unexpectedStatusMessage(status: number, expected: number | null): string {
  return expected === null
    ? `Unexpected status ${status} (expected 2xx or 3xx)`
    : `Unexpected status ${status} (expected ${expected})`;
}
