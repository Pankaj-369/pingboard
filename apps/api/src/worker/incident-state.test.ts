import { describe, expect, it } from 'vitest';
import { evaluateCheck, type CheckVerdict, type MonitorState } from './incident-state.js';

const OK: CheckVerdict = { ok: true, error: null };
const FAIL: CheckVerdict = { ok: false, error: 'Unexpected status 500 (expected 2xx or 3xx)' };

const state = (overrides: Partial<MonitorState> = {}): MonitorState => ({
  status: 'up',
  consecutiveFailures: 0,
  failureThreshold: 3,
  isPaused: false,
  ...overrides,
});

/** Feeds checks one after another, like the worker does, and collects every event. */
function run(start: MonitorState, checks: CheckVerdict[]) {
  let current = start;
  const events = [];
  for (const check of checks) {
    const { nextState, events: emitted } = evaluateCheck(current, check);
    current = { ...current, ...nextState };
    events.push(...emitted);
  }
  return { final: current, events };
}

describe('evaluateCheck', () => {
  describe('failures', () => {
    it('counts failures below the threshold without changing the status', () => {
      expect(evaluateCheck(state({ consecutiveFailures: 1 }), FAIL)).toEqual({
        nextState: { status: 'up', consecutiveFailures: 2 },
        events: [],
      });
    });

    it('goes down and opens an incident when the threshold is reached', () => {
      expect(evaluateCheck(state({ consecutiveFailures: 2 }), FAIL)).toEqual({
        nextState: { status: 'down', consecutiveFailures: 3 },
        events: [{ type: 'opened', cause: FAIL.error }],
      });
    });

    it('opens on the first failure when the threshold is 1', () => {
      const { nextState, events } = evaluateCheck(state({ failureThreshold: 1 }), FAIL);
      expect(nextState.status).toBe('down');
      expect(events).toEqual([{ type: 'opened', cause: FAIL.error }]);
    });

    it('does not open a second incident while already down', () => {
      expect(evaluateCheck(state({ status: 'down', consecutiveFailures: 3 }), FAIL)).toEqual({
        nextState: { status: 'down', consecutiveFailures: 4 },
        events: [],
      });
    });

    it('opens an incident for a new (pending) monitor that never comes up', () => {
      const { final, events } = run(state({ status: 'pending' }), [FAIL, FAIL, FAIL]);
      expect(final.status).toBe('down');
      expect(events).toEqual([{ type: 'opened', cause: FAIL.error }]);
    });

    it('stays pending while a new monitor is below the threshold', () => {
      expect(evaluateCheck(state({ status: 'pending' }), FAIL).nextState).toEqual({
        status: 'pending',
        consecutiveFailures: 1,
      });
    });
  });

  describe('successes', () => {
    it('recovers from down and resolves the incident', () => {
      expect(evaluateCheck(state({ status: 'down', consecutiveFailures: 5 }), OK)).toEqual({
        nextState: { status: 'up', consecutiveFailures: 0 },
        events: [{ type: 'resolved' }],
      });
    });

    it('resets the failure count while up, without events', () => {
      expect(evaluateCheck(state({ consecutiveFailures: 2 }), OK)).toEqual({
        nextState: { status: 'up', consecutiveFailures: 0 },
        events: [],
      });
    });

    it('marks a new monitor up without a "resolved" event', () => {
      expect(evaluateCheck(state({ status: 'pending' }), OK)).toEqual({
        nextState: { status: 'up', consecutiveFailures: 0 },
        events: [],
      });
    });
  });

  describe('flapping', () => {
    it('never opens an incident when failures never run N in a row', () => {
      const { final, events } = run(state(), [FAIL, FAIL, OK, FAIL, FAIL, OK, FAIL, OK]);
      expect(events).toEqual([]);
      expect(final).toMatchObject({ status: 'up', consecutiveFailures: 0 });
    });

    it('opens and resolves exactly once per real outage', () => {
      const outage = [FAIL, FAIL, FAIL, OK];
      const blip = [FAIL, OK]; // one failure, below the threshold of 2
      const { events } = run(state({ failureThreshold: 2 }), [...outage, ...blip, ...outage]);
      expect(events.map((e) => e.type)).toEqual(['opened', 'resolved', 'opened', 'resolved']);
    });
  });

  describe('paused monitor', () => {
    it('ignores a failing check', () => {
      const paused = state({ status: 'paused', isPaused: true, consecutiveFailures: 2 });
      expect(evaluateCheck(paused, FAIL)).toEqual({
        nextState: { status: 'paused', consecutiveFailures: 2 },
        events: [],
      });
    });

    it('ignores a successful check', () => {
      const paused = state({ status: 'paused', isPaused: true });
      expect(evaluateCheck(paused, OK)).toEqual({
        nextState: { status: 'paused', consecutiveFailures: 0 },
        events: [],
      });
    });
  });
});
