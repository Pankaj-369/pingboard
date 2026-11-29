// Makes one HTTP request to a monitor's URL and reports what happened. No database,
// no queue: easy to test against a local HTTP server.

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
}

const USER_AGENT = 'Pingboard/0.1 (uptime monitor)';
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
 * Turns whatever fetch threw into a short message for the dashboard. fetch wraps the
 * real reason: it throws `TypeError: fetch failed` with the network error in `cause`.
 */
export function describeCheckError(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && error.name === 'AbortError') {
    return `Timed out after ${timeoutMs} ms`;
  }

  const cause = error instanceof Error ? error.cause : undefined;
  const code = (cause as { code?: unknown } | undefined)?.code;
  const causeMessage = cause instanceof Error ? cause.message : undefined;

  let message: string;
  if (typeof code === 'string' && NETWORK_ERRORS[code]) {
    message = NETWORK_ERRORS[code];
  } else if (typeof code === 'string' && isTlsErrorCode(code)) {
    message = `TLS error: ${causeMessage ?? code}`;
  } else if (causeMessage === 'bad port') {
    // fetch refuses a list of ports used by other protocols (e.g. 25 for SMTP).
    message = 'Port not allowed for HTTP requests';
  } else if (causeMessage && /redirect/i.test(causeMessage)) {
    message = 'Too many redirects';
  } else {
    message = `Request failed: ${causeMessage ?? (error instanceof Error ? error.message : String(error))}`;
  }
  return message.slice(0, MAX_ERROR_LENGTH);
}

/**
 * Requests the URL once, following redirects, and gives up after `timeoutMs`.
 * Never throws: every failure becomes a result with ok=false, because a site being
 * down is a normal outcome for an uptime checker, not a bug in the worker.
 */
export async function executeCheck(target: CheckTarget): Promise<CheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), target.timeoutMs);
  const startedAt = performance.now();

  try {
    const response = await fetch(target.url, {
      method: target.method,
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': USER_AGENT },
    });
    const responseTimeMs = Math.round(performance.now() - startedAt);
    // We only need the status: drop the body instead of downloading a whole page.
    await response.body?.cancel();

    const ok = isExpectedStatus(response.status, target.expectedStatus);
    return {
      ok,
      statusCode: response.status,
      responseTimeMs,
      error: ok ? null : unexpectedStatusMessage(response.status, target.expectedStatus),
    };
  } catch (error) {
    return {
      ok: false,
      statusCode: null,
      responseTimeMs: null,
      error: describeCheckError(error, target.timeoutMs),
    };
  } finally {
    clearTimeout(timer);
  }
}

function unexpectedStatusMessage(status: number, expected: number | null): string {
  return expected === null
    ? `Unexpected status ${status} (expected 2xx or 3xx)`
    : `Unexpected status ${status} (expected ${expected})`;
}
