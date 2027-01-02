// The queue of notifications still owed to the owner's destination. Rows are
// written in the same transaction as the event, and sent by webhooks.ts.
import type { Core, Row } from './core.js';

export const DAY = 86_400_000;

/** Nothing is queued without a destination, so an event is never sent to one added later. */
export function enqueue(core: Core, event: string, wait = 0): void {
  const hook = core.meta<{ generation: number }>('webhook');
  if (!hook) return;
  const now = core.now();
  core.run(
    "INSERT INTO svc_deliveries(event_id,generation,state,attempts,next_at,deadline,updated_at) VALUES (?,?,'pending',0,?,?,?)",
    event, hook.generation, now + wait, now + DAY, now,
  );
}

export function cancelDeliveries(core: Core, watch: string, reason: string, type: string | null = null): void {
  core.run(
    `UPDATE svc_deliveries SET state='cancelled', last_error=?, lease_until=NULL, updated_at=? WHERE state IN ('pending','sending')
     AND event_id IN (SELECT id FROM svc_events WHERE watch_id=? AND (? IS NULL OR type=?))`,
    reason, core.now(), watch, type, type,
  );
}

/** A check has now spoken, so a notice held back for it need not wait longer. */
export function releaseDeliveries(core: Core, watch: string): void {
  const now = core.now();
  core.run(
    `UPDATE svc_deliveries SET next_at=? WHERE state='pending' AND attempts=0 AND next_at>?
     AND event_id IN (SELECT id FROM svc_events WHERE watch_id=? AND type='watch.degraded')`,
    now, now, watch,
  );
}

/**
 * A pause drops the notice about trouble that was never delivered. If a check
 * fails again afterwards, the same notice goes back to the same destination.
 */
export function restoreDeliveries(core: Core, watch: string): void {
  const hook = core.meta<{ generation: number }>('webhook');
  if (!hook) return;
  const now = core.now();
  core.run(
    `UPDATE svc_deliveries SET state='pending', last_error=NULL, next_at=?, deadline=?, updated_at=?
     WHERE state='cancelled' AND last_error='watch_paused' AND generation=?
     AND event_id IN (SELECT id FROM svc_events WHERE watch_id=? AND type='watch.degraded' AND ended_at IS NULL)`,
    now, now + DAY, now, hook.generation, watch,
  );
}

/** Whether the destination is getting what it was owed lately. Says nothing about what was in it. */
export function deliveryHealth(core: Core): 'off' | 'ok' | 'failing' {
  const hook = core.meta<{ generation: number }>('webhook');
  if (!hook) return 'off';
  const undelivered = core.get(
    "SELECT 1 FROM svc_deliveries WHERE generation=? AND state IN ('pending','exhausted','expired') AND last_error IS NOT NULL AND updated_at>? LIMIT 1",
    hook.generation, core.now() - 7 * DAY,
  );
  return undelivered ? 'failing' : 'ok';
}

export function deliveryOf(core: Core, event: string): Row {
  const d = core.get('SELECT * FROM svc_deliveries WHERE event_id=?', event);
  if (!d) return { state: 'none' };
  return {
    state: d.state, attempts: d.attempts, last_error: d.last_error,
    next_attempt_at: d.state === 'pending' ? core.iso(d.next_at as number) : null,
  };
}
