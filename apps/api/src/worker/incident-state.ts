// The incident state machine: given a monitor's current state and one check result, what
// is its next state, and did an incident open or resolve? A pure function (no database,
// no clock), so every rule is unit-tested on its own; the processor applies the answer.

export type MonitorStatus = 'pending' | 'up' | 'down' | 'paused';

export interface MonitorState {
  status: MonitorStatus;
  consecutiveFailures: number;
  failureThreshold: number;
  isPaused: boolean;
}

export interface CheckVerdict {
  ok: boolean;
  /** Why the check failed; becomes the incident's cause. */
  error: string | null;
}

export type IncidentEvent = { type: 'opened'; cause: string | null } | { type: 'resolved' };

export interface Evaluation {
  nextState: Pick<MonitorState, 'status' | 'consecutiveFailures'>;
  events: IncidentEvent[];
}

/**
 * Rules:
 * - paused: nothing changes (a check that slipped through is ignored)
 * - success: failure count resets; `down` → `up` resolves the incident; `pending` → `up`
 *   quietly (a new monitor coming up is not a recovery)
 * - failure: failure count + 1; reaching `failureThreshold` while not already `down`
 *   → `down` and an incident opens. Below the threshold the status stays as it was, so a
 *   flapping site (fail, ok, fail, ok) never opens an incident.
 */
export function evaluateCheck(state: MonitorState, check: CheckVerdict): Evaluation {
  const unchanged = { status: state.status, consecutiveFailures: state.consecutiveFailures };
  if (state.isPaused) return { nextState: unchanged, events: [] };

  if (check.ok) {
    return {
      nextState: { status: 'up', consecutiveFailures: 0 },
      events: state.status === 'down' ? [{ type: 'resolved' }] : [],
    };
  }

  const consecutiveFailures = state.consecutiveFailures + 1;
  if (state.status === 'down') {
    return { nextState: { status: 'down', consecutiveFailures }, events: [] };
  }
  if (consecutiveFailures >= state.failureThreshold) {
    return {
      nextState: { status: 'down', consecutiveFailures },
      events: [{ type: 'opened', cause: check.error }],
    };
  }
  return { nextState: { status: state.status, consecutiveFailures }, events: [] };
}
