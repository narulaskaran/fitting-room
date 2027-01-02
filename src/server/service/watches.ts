// Price watches: pinned targets, exact decisions and durable attempts. Network
// work happens in checker.ts. Everything here runs inside SQLite transactions.
import { type Call, changes, type Core, type Doc, newId, type Receipt, type Row } from './core.js';
import { cancelDeliveries, DAY, deliveryHealth, deliveryOf, enqueue, releaseDeliveries, restoreDeliveries } from './deliveries.js';
import type { Item } from './items.js';
import { type Offer, reasons, type Target, type Unknown, variantParams } from './offers.js';
import { fold, ServiceError } from './schema.js';

export type Status = 'pending' | 'active' | 'paused' | 'retired';
export const healths = ['verifying', 'needs_confirmation', 'ok', 'failing', 'needs_attention', 'overdue', 'paused', 'retired'] as const;
export type Health = (typeof healths)[number];

const MINUTE = 60_000;
/** How long a notice about a gap waits for the first check after it. */
const GRACE = 5 * MINUTE;
export const limits = {
  interval: { minimum: 15, maximum: 43_200, default: 360 },
  watches: 200,
  lease: 90_000,
  manualGap: MINUTE,
  attemptsKept: 60,
} as const;

export interface Watch {
  item_id: string;
  status: Status;
  paused_reason: string | null;
  target: Target;
  currency: string;
  max_minor: number | null;
  /** A fixed reference the person confirmed for this variant. It never moves with the offer. */
  drop?: { baseline_minor: number; bps: number; source: string; date: string } | null;
  interval_minutes: number;
  /** Set once the exact product and variant are known to be the intended ones. */
  confirmed: boolean;
  /** Increases whenever pending results must be thrown away. */
  config: number;
  // Runtime progress below never changes the revision.
  discovered: Offer | null;
  choices: Array<Record<string, string>> | null;
  verified: (Offer & { at: number }) | null;
  stock_at: number | null;
  failures: number;
  last_reason: Unknown | null;
  last_attempt: number | null;
  /** Start of the current stretch without verification, with paused time left out. */
  fresh_since: number;
  paused_at: number | null;
  next_due: number | null;
  lease: number;
  lease_until: number | null;
  /** The qualifying period that has already been alerted. */
  period: { lowest: number } | null;
  /** Open from the moment a watch needs attention until a check verifies it again. */
  incident: string | null;
}

const watches = (core: Core, item?: string): Array<Doc<Watch>> => core.docs<Watch>('watch', item);
const isLive = (w: Watch): boolean => w.status === 'pending' || w.status === 'active';
export const liveWatches = (core: Core, item: string): Array<Doc<Watch>> => watches(core, item).filter((w) => isLive(w.data));

export const storeOf = (url: string): string => new URL(url).hostname.replace(/^www\./, '');
/** A store that asked for a pause is left alone by every watch, however the check was asked for. */
const holdOf = (core: Core, url: string): number => core.meta<number>('hold:' + storeOf(url)) ?? 0;

type EventType = 'price.qualified' | 'watch.degraded';
const endAlerts = (core: Core, watch: string, type: EventType, reason: string): void => {
  core.run('UPDATE svc_events SET ended_at=?, ended_reason=? WHERE watch_id=? AND type=? AND ended_at IS NULL', core.now(), reason, watch, type);
  cancelDeliveries(core, watch, reason, type);
};
const emit = (core: Core, type: EventType, watch: string, data: Row, fingerprint: unknown, wait = 0): void => {
  const id = newId('evt');
  core.run(
    'INSERT INTO svc_events(id,type,watch_id,at,data,fingerprint) VALUES (?,?,?,?,?,?)',
    id, type, watch, core.now(), JSON.stringify(data), core.digest(fingerprint),
  );
  enqueue(core, id, wait);
};

/** One incident, and one event, however long the trouble lasts. */
function degrade(core: Core, doc: Doc<Watch>, wait = 0): boolean {
  const w = doc.data;
  if (w.incident || !isLive(w) || healthOf(core, w) !== 'needs_attention') return false;
  w.incident = newId('inc');
  emit(core, 'watch.degraded', doc.id, {
    watch_id: doc.id, item_id: w.item_id, incident_id: w.incident, reason: w.last_reason ?? 'overdue',
    consecutive_failures: w.failures, last_verified_at: w.stock_at ? core.iso(w.stock_at) : null,
  }, ['incident', w.incident], wait);
  return true;
}

// ---------- Commands ----------

const waiting = (core: Core, watch: string, config: number): string | undefined =>
  core.get("SELECT id FROM svc_attempts WHERE watch_id=? AND outcome IN ('queued','running') AND config=?", watch, config)?.id as string | undefined;

/** One queued or running job per watch, so overlapping requests share it. */
const queue = (core: Core, watch: Doc<Watch>): string => {
  const prior = waiting(core, watch.id, watch.data.config);
  if (prior) return prior;
  const id = newId('job');
  core.run("INSERT INTO svc_attempts(id,watch_id,config,queued_at,outcome) VALUES (?,?,?,?,'queued')", id, watch.id, watch.data.config, core.now());
  watch.data.next_due = core.now();
  return id;
};

const discardQueued = (core: Core, watch: string): void => {
  core.run("UPDATE svc_attempts SET outcome='discarded', finished_at=? WHERE watch_id=? AND outcome IN ('queued','running')", core.now(), watch);
};

function pause(core: Core, doc: Doc<Watch>, reason: string): void {
  const w = doc.data;
  if (w.status !== 'paused') w.paused_at = core.now();
  w.status = 'paused';
  w.paused_reason = reason;
  w.next_due = w.lease_until = null;
  w.config++;
  discardQueued(core, doc.id);
  cancelDeliveries(core, doc.id, 'watch_paused');
}

/** Pause an item's running watches in the same transaction as the change that requires it. */
export function stopWatches(core: Core, call: Call, item: string, reason: string): void {
  for (const doc of liveWatches(core, item)) {
    pause(core, doc, reason);
    const next = core.save('watch', doc);
    core.activity('watch', doc.id, 'pause', call, { status: true }, doc.revision, next.revision);
  }
}

const samePinned = (a: Pick<Watch, 'target' | 'currency'>, b: Pick<Watch, 'target' | 'currency'>): boolean => {
  if (a.target.url !== b.target.url || a.currency !== b.currency) return false;
  if (a.target.variant_id && b.target.variant_id) return a.target.variant_id === b.target.variant_id;
  const flat = (o: Record<string, string>) => JSON.stringify(Object.entries(o).map(([k, v]) => [fold(k), fold(v)]).sort());
  return flat(a.target.options) === flat(b.target.options);
};

const twinOf = (core: Core, id: string, data: Pick<Watch, 'target' | 'currency'>): string | undefined =>
  watches(core).find((w) => w.id !== id && w.data.status !== 'retired' && samePinned(w.data, data))?.id;

const duplicate = (id: string) => new ServiceError(409, 'duplicate_watch', 'This exact offer is already being watched', { watch_id: id });

function validateLimits(w: Watch, now: number): void {
  if (!w.max_minor && !w.drop) throw new ServiceError(400, 'invalid_input', 'max_minor: set a maximum, a percentage drop or both', { field: 'max_minor' });
  if (!w.drop) return;
  const date = Date.parse(w.drop.date);
  // A day that has started somewhere counts, whatever time zone the person is in.
  if (!Number.isFinite(date) || date > now + 14 * 60 * MINUTE || new Date(date).toISOString().slice(0, 10) !== w.drop.date) {
    throw new ServiceError(400, 'invalid_input', 'drop.date: use a real observation date, today or earlier', { field: 'drop' });
  }
}

/** Every limit that is set must pass. Whole numbers only, so a threshold is never rounded up. */
function qualifies(w: Watch, price: number): boolean {
  const drop = w.drop;
  return (!w.max_minor || price <= w.max_minor) && (!drop || BigInt(price) * 10_000n <= BigInt(drop.baseline_minor) * BigInt(10_000 - drop.bps));
}

export function createWatch(core: Core, call: Call, args: Row): Receipt {
  return core.mutate('create_watch', call, args, () => {
    const a = args as Row & { item_id: string; item_revision: number; options?: Record<string, string> };
    const item = core.require<Item>('item', a.item_id);
    core.expect({ ...call, expectedRevision: a.item_revision }, item);
    if (item.data.archived) throw new ServiceError(409, 'item_archived', 'Restore the item before watching its price');
    const url = item.data.url;
    if (!url) throw new ServiceError(400, 'invalid_input', 'item_id: add a listing link to the item first', { field: 'item_id' });
    const options = { ...item.data.options };
    for (const [k, v] of Object.entries(a.options || {})) {
      const own = Object.keys(options).find((name) => fold(name) === fold(k));
      if (own && fold(options[own]) !== fold(v)) throw new ServiceError(409, 'item_mismatch', `The item says ${own} is “${options[own]}”`);
      if (!own) options[k] = v;
    }
    const params = variantParams(url, url);
    if (params.length > 1 || (params[0] && a.variant_id && params[0] !== a.variant_id)) {
      throw new ServiceError(400, 'invalid_input', 'variant_id: the item’s link names another variant, or more than one', { field: 'variant_id' });
    }
    const now = core.now();
    const data: Watch = {
      item_id: item.id, status: 'pending', paused_reason: null,
      target: { url, product_id: (a.product_id as string) || null, variant_id: (a.variant_id as string) || null, options },
      currency: a.currency as string, max_minor: (a.max_minor ?? null) as Watch['max_minor'], drop: (a.drop ?? null) as Watch['drop'],
      interval_minutes: (a.interval_minutes as number) ?? limits.interval.default, confirmed: false, config: 1,
      discovered: null, choices: null, verified: null, stock_at: null, failures: 0, last_reason: null, last_attempt: null,
      fresh_since: now, paused_at: null, next_due: now, lease: 0, lease_until: null, period: null, incident: null,
    };
    validateLimits(data, now);
    const kept = watches(core).filter((w) => w.data.status !== 'retired');
    const twin = twinOf(core, '', data);
    if (twin) throw duplicate(twin);
    if (kept.length >= limits.watches) throw new ServiceError(429, 'too_many_watches', `At most ${limits.watches} watches are supported`);
    const doc = core.create('watch', newId('watch'), data, item.id);
    const job = queue(core, doc);
    core.activity('watch', doc.id, 'create', call, {}, null, 1);
    return { id: doc.id, revision: 1, job_id: job };
  });
}

/** Pin the store's identifiers and every option it states for this variant. */
function activate(doc: Doc<Watch>, offer: Offer, now: number): void {
  const w = doc.data;
  const chosen = new Set(Object.keys(w.target.options).map(fold));
  const stated = Object.entries(offer.options).filter(([k]) => !chosen.has(fold(k)));
  w.target = { ...w.target, product_id: offer.product_id, variant_id: offer.variant_id, options: { ...w.target.options, ...Object.fromEntries(stated) } };
  w.status = 'active';
  w.confirmed = true;
  w.config++;
  w.failures = 0;
  w.fresh_since = now;
}

/** The item must still point at what the watch was made for. */
function matchesItem(core: Core, w: Watch): void {
  const item = core.require<Item>('item', w.item_id);
  if (item.data.archived) throw new ServiceError(409, 'item_archived', 'Restore the item before resuming its watch');
  const differs = item.data.url !== w.target.url || Object.entries(item.data.options).some(([k, v]) => {
    const own = Object.entries(w.target.options).find(([name]) => fold(name) === fold(k));
    return !own || fold(own[1]) !== fold(v);
  });
  if (differs) throw new ServiceError(409, 'item_mismatch', 'The item’s link or options changed. Retire this watch and create a new one.');
}

const editable = ['status', 'paused_reason', 'target', 'max_minor', 'drop', 'interval_minutes'] as const;
const settings = (w: Watch): Row => structuredClone(Object.fromEntries(editable.map((k) => [k, w[k]])));

export function updateWatch(core: Core, call: Call, args: Row): Receipt {
  return core.mutate('update_watch', call, args, () => {
    const { id, status, confirm, max_minor, interval_minutes } = args as {
      id: string; status?: 'active' | 'paused' | 'retired'; confirm?: { product_id: string; variant_id: string }; max_minor?: number | null; interval_minutes?: number;
    };
    const doc = core.require<Watch>('watch', id);
    core.expect(call, doc);
    const w = doc.data;
    if (w.status === 'retired') throw new ServiceError(409, 'watch_retired', 'A retired watch cannot be changed. Create a new one.');
    const before = settings(w);
    const limitChanged = (max_minor !== undefined && max_minor !== w.max_minor) ||
      (args.drop !== undefined && core.digest(args.drop) !== core.digest(w.drop ?? null));
    if (args.drop !== undefined) w.drop = args.drop as Watch['drop'];
    const intervalChanged = interval_minutes !== undefined && interval_minutes !== w.interval_minutes;
    if (max_minor !== undefined) w.max_minor = max_minor;
    validateLimits(w, core.now());
    if (interval_minutes !== undefined) w.interval_minutes = interval_minutes;
    let job: string | undefined;

    if (confirm) {
      if (status && status !== 'active') throw new ServiceError(400, 'invalid_input', 'status: cannot be combined with confirm', { field: 'status' });
      matchesItem(core, w);
      const found = w.discovered;
      if (!found || w.status !== 'pending') throw new ServiceError(409, 'nothing_to_confirm', 'No discovered product is waiting for confirmation');
      if (confirm.product_id !== found.product_id || confirm.variant_id !== found.variant_id) {
        throw new ServiceError(412, 'discovery_changed', 'The page now shows a different product or variant. Review it again.');
      }
      activate(doc, found, core.now());
      const twin = twinOf(core, id, w);
      if (twin) throw duplicate(twin);
      job = queue(core, doc);
    } else if (status === 'paused' && w.status !== 'paused') {
      pause(core, doc, 'requested');
    } else if (status === 'retired') {
      pause(core, doc, 'requested');
      w.status = 'retired';
      endAlerts(core, id, 'price.qualified', 'watch_retired');
      endAlerts(core, id, 'watch.degraded', 'watch_retired');
      w.incident = null;
    } else if (status === 'active' && w.status === 'paused') {
      matchesItem(core, w);
      // Time spent paused never counts as stale.
      w.fresh_since += core.now() - (w.paused_at ?? core.now());
      w.status = w.confirmed ? 'active' : 'pending';
      w.paused_at = w.paused_reason = null;
      w.config++;
      job = queue(core, doc);
    }
    if (limitChanged) {
      w.config++;
      discardQueued(core, id);
      // An earlier alert still covers this period only if the last verified offer meets the new limit too.
      const seen = w.verified;
      if (w.period && !(seen?.in_stock && seen.price_minor !== null && qualifies(w, seen.price_minor))) {
        endAlerts(core, id, 'price.qualified', 'limit_changed');
        w.period = null;
      }
      if (isLive(w)) job = queue(core, doc);
    }
    if (intervalChanged && isLive(w) && !job) {
      const running = waiting(core, id, w.config);
      if (!running) w.next_due = Math.max(core.now(), (w.last_attempt ?? core.now()) + w.interval_minutes * MINUTE);
    }
    const diff = changes(before, settings(w));
    // Runtime fields move without a revision, so save even when no setting differs.
    if (!Object.keys(diff).length) {
      core.touch('watch', doc);
      return { id, revision: doc.revision };
    }
    const next = core.save('watch', doc);
    core.activity('watch', id, 'update', call, diff, doc.revision, next.revision);
    return { id, revision: next.revision, ...(job ? { job_id: job } : {}) };
  });
}

export function checkWatch(core: Core, call: Call, args: Row): Receipt {
  return core.mutate('check_watch', call, args, () => {
    const doc = core.require<Watch>('watch', args.id as string);
    const w = doc.data;
    if (!isLive(w)) throw new ServiceError(409, 'watch_not_running', 'Resume this watch before checking it');
    if (!waiting(core, doc.id, w.config) && w.last_attempt && core.now() - w.last_attempt < limits.manualGap) {
      throw new ServiceError(429, 'checked_recently', 'Wait a minute between checks', { retry_after_seconds: Math.ceil((w.last_attempt + limits.manualGap - core.now()) / 1000) });
    }
    const hold = holdOf(core, w.target.url);
    if (hold > core.now()) {
      throw new ServiceError(429, 'store_asked_to_wait', 'The store asked for fewer requests', { retry_after_seconds: Math.ceil((hold - core.now()) / 1000) });
    }
    const job = queue(core, doc);
    w.next_due = core.now();
    core.touch('watch', doc);
    return { id: doc.id, revision: doc.revision, job_id: job };
  });
}

// ---------- Worker side ----------

export interface Claim {
  watch: Doc<Watch>;
  attempt: string;
  lease: number;
  config: number;
}

const schedule = (core: Core, w: Watch, wait = 0): void => {
  const interval = w.interval_minutes * MINUTE;
  // Back off after repeated failures, but never beyond a day or the chosen interval, whichever is longer.
  const factor = w.failures > 1 ? Math.min(4, 2 ** (w.failures - 1)) : 1;
  const delay = Math.min(interval * factor, Math.max(interval, DAY));
  w.next_due = core.now() + Math.max(delay, wait) + Math.floor(Math.random() * Math.min(2 * MINUTE, interval * 0.02));
};

function fail(core: Core, w: Watch, reason: Unknown, wait = 0): void {
  w.failures++;
  w.last_reason = reason;
  w.last_attempt = core.now();
  w.lease_until = null;
  schedule(core, w, wait);
}

/** Atomically take due watches, at most one per store, before any network work starts. */
export function claimDue(core: Core, busy: Set<string>, slots: number): Claim[] {
  const claims = core.transaction(() => {
    const now = core.now();
    const taken = new Set(busy);
    const out: Claim[] = [];
    const due = watches(core).filter((w) => isLive(w.data) && w.data.next_due !== null && w.data.next_due <= now && !(w.data.lease_until && w.data.lease_until > now));
    for (const watch of due.sort((a, b) => a.data.next_due! - b.data.next_due!)) {
      if (out.length >= slots) break;
      const w = watch.data;
      const store = storeOf(w.target.url);
      if (taken.has(store) || holdOf(core, w.target.url) > now) continue;
      taken.add(store);
      if (w.lease_until) {
        // The previous worker died. Count it and carry on with the same watch.
        core.run("UPDATE svc_attempts SET outcome='unknown', reason='interrupted', finished_at=? WHERE watch_id=? AND outcome='running'", now, watch.id);
        fail(core, w, 'interrupted');
        restoreDeliveries(core, watch.id);
        degrade(core, watch, GRACE);
      }
      const attempt = queue(core, watch);
      w.lease++;
      w.lease_until = now + limits.lease;
      core.touch('watch', watch);
      core.run("UPDATE svc_attempts SET outcome='running', started_at=?, deadline=?, lease=? WHERE id=?", now, w.lease_until, w.lease, attempt);
      out.push({ watch, attempt, lease: w.lease, config: w.config });
    }
    return out;
  });
  // Reserved only once the claim is saved, so a failed one leaves no store blocked.
  for (const claim of claims) busy.add(storeOf(claim.watch.data.target.url));
  return claims;
}

export type Result = { offer: Offer } | { reason: Unknown; choices?: Watch['choices']; retryAfter?: number };

/** Record a finished check. Late results for a paused, edited or re-leased watch are thrown away. */
export function settle(core: Core, claim: Claim, result: Result): 'verified' | 'unknown' | 'discarded' {
  return core.transaction(() => {
    const now = core.now();
    const doc = core.doc<Watch>('watch', claim.watch.id);
    const finish = (outcome: string, reason: string | null, evidence: unknown = null) => {
      core.run('UPDATE svc_attempts SET outcome=?, reason=?, evidence=?, finished_at=? WHERE id=?', outcome, reason, evidence ? JSON.stringify(evidence) : null, now, claim.attempt);
      core.run(
        'DELETE FROM svc_attempts WHERE watch_id=? AND seq <= (SELECT seq FROM svc_attempts WHERE watch_id=? ORDER BY seq DESC LIMIT 1 OFFSET ?)',
        claim.watch.id, claim.watch.id, limits.attemptsKept,
      );
    };
    // The store's request to wait holds even if this result is no longer wanted.
    if ('reason' in result && (result.retryAfter || result.reason === 'rate_limited')) {
      const url = claim.watch.data.target.url;
      core.setMeta('hold:' + storeOf(url), Math.max(holdOf(core, url), now + Math.max(result.retryAfter ?? 0, 15 * MINUTE)));
    }
    const held = doc && doc.data.lease === claim.lease && doc.data.lease_until;
    if (!held || !isLive(doc.data) || doc.data.config !== claim.config || now > doc.data.lease_until!) {
      // A lapsed lease stays in place, so the next claim records the interruption.
      if (held && doc.data.config !== claim.config) {
        doc.data.lease_until = null;
        core.touch('watch', doc);
      }
      finish('discarded', null);
      return 'discarded';
    }
    const w = doc.data;
    let outcome = result;
    if ('offer' in outcome) {
      const o = outcome.offer;
      if (w.confirmed && o.product_id !== w.target.product_id) outcome = { reason: 'product_changed' };
      else if (w.confirmed && o.variant_id !== w.target.variant_id) outcome = { reason: 'variant_changed' };
      else if (o.currency && o.currency !== w.currency) outcome = { reason: 'currency_changed' };
    }
    if ('reason' in outcome) {
      if (outcome.choices) w.choices = outcome.choices;
      fail(core, w, outcome.reason, outcome.retryAfter);
      releaseDeliveries(core, doc.id);
      restoreDeliveries(core, doc.id);
      degrade(core, doc);
      core.touch('watch', doc);
      finish('unknown', outcome.reason);
      return 'unknown';
    }

    const { offer } = outcome;
    w.failures = 0;
    w.last_reason = null;
    w.last_attempt = w.stock_at = w.fresh_since = now;
    w.lease_until = null;
    w.choices = null;
    if (w.incident) {
      endAlerts(core, doc.id, 'watch.degraded', 'recovered');
      w.incident = null;
    }
    schedule(core, w);
    const evidence = { product_id: offer.product_id, variant_id: offer.variant_id, price_minor: offer.price_minor, currency: offer.currency, in_stock: offer.in_stock, source: offer.source ?? 'structured' };
    let activated = false;
    if (!w.confirmed) {
      w.discovered = offer;
      // Only a supplied product id with complete, stated options skips the confirmation.
      const exact = w.target.product_id && (w.target.variant_id || Object.keys(w.target.options).length);
      const pinned = { currency: w.currency, target: { ...w.target, variant_id: offer.variant_id } };
      if (!exact || twinOf(core, doc.id, pinned)) {
        core.touch('watch', doc);
        finish('verified', null, evidence);
        return 'verified';
      }
      activate(doc, offer, now);
      activated = true;
    }
    // A sellout without a price keeps the last price and when it was seen.
    w.verified = offer.price_minor === null
      ? { ...offer, price_minor: w.verified?.price_minor ?? null, at: w.verified?.at ?? now }
      : { ...offer, at: now };

    if (offer.in_stock && offer.price_minor !== null && qualifies(w, offer.price_minor)) {
      if (!w.period || offer.price_minor < w.period.lowest) {
        endAlerts(core, doc.id, 'price.qualified', 'superseded');
        const data = { watch_id: doc.id, revision: doc.revision + (activated ? 1 : 0), observed_at: core.iso(now), item_id: w.item_id, price_minor: offer.price_minor, max_minor: w.max_minor, drop: w.drop ?? null, currency: w.currency, variant_id: offer.variant_id, options: w.target.options, url: w.target.url };
        emit(core, 'price.qualified', doc.id, data, ['price', doc.id, w.target, w.currency, offer.price_minor, claim.attempt]);
        w.period = { lowest: offer.price_minor };
      }
    } else {
      endAlerts(core, doc.id, 'price.qualified', offer.in_stock ? 'above_limit' : 'sold_out');
      w.period = null;
    }
    // Becoming active is a change of state that a reader's revision should reflect.
    if (activated) core.save('watch', doc);
    else core.touch('watch', doc);
    finish('verified', null, evidence);
    return 'verified';
  });
}

/** Open incidents for watches nobody managed to check, for example after the server was off. */
export function sweep(core: Core): void {
  core.transaction(() => {
    for (const doc of watches(core)) if (degrade(core, doc, GRACE)) core.touch('watch', doc);
  });
}

// ---------- Views ----------

const isOverdue = (core: Core, w: Watch): boolean =>
  w.next_due !== null && core.now() - Math.max(w.next_due, holdOf(core, w.target.url)) > limits.lease + MINUTE;

/** Whether the watch still stands behind this price. A failed or overdue check means it cannot for now. */
export function stillOffered(core: Core, watch: string, price: unknown): boolean {
  const w = core.doc<Watch>('watch', watch)?.data;
  return Boolean(w && w.status === 'active' && !w.failures && !isOverdue(core, w) && w.verified?.in_stock && w.verified.price_minor === price);
}

const HEARTBEAT = 30_000;
const STALE = 5 * MINUTE;

/** Called by the checker as it works, so that a stopped one can be noticed. */
export function beat(core: Core): void {
  if (core.now() - (core.meta<number>('heartbeat') ?? 0) >= HEARTBEAT) core.setMeta('heartbeat', core.now());
}

/** Whether checks are happening, worked out on each call. It says nothing about any garment. */
export function readiness(core: Core, enabled: boolean): Row {
  const live = core.ready ? watches(core).filter((w) => isLive(w.data)) : [];
  const beaten = core.meta<number>('heartbeat') ?? null;
  // Before the first beat, the checker has as long as usual, counted from the first watch that needs it.
  const heard = beaten ?? Math.min(...live.map((w) => Date.parse(w.created_at)));
  const status = !live.length ? 'idle'
    : !enabled ? 'off'
    : core.now() - heard > STALE || (beaten !== null && live.some((w) => isOverdue(core, w.data))) ? 'stale'
    : 'ok';
  return {
    status, heartbeat_at: beaten === null ? null : core.iso(beaten), watches: live.length,
    needs_attention: live.filter((w) => healthOf(core, w.data) === 'needs_attention').length,
    // Apart from the checks: they can run well while nothing reaches the receiver.
    ...deliveryHealth(core),
  };
}

/** Computed from stored times on every read, so a stopped checker cannot look healthy. */
export function healthOf(core: Core, w: Watch): Health {
  if (w.status === 'paused' || w.status === 'retired') return w.status;
  const now = core.now();
  if (w.incident || w.failures >= 3 || now - w.fresh_since > 2 * w.interval_minutes * MINUTE + limits.lease) return 'needs_attention';
  if (isOverdue(core, w)) return 'overdue';
  if (w.failures) return 'failing';
  if (w.status === 'pending') return w.discovered ? 'needs_confirmation' : 'verifying';
  return 'ok';
}

function watchView(core: Core, doc: Doc<Watch>): Row {
  const w = doc.data;
  const at = (t: number | null) => (t ? core.iso(t) : null);
  const show = (o: Offer | null) => o && {
    product_id: o.product_id, product_name: o.product_name, variant_id: o.variant_id, variant_name: o.variant_name,
    options: o.options, price_minor: o.price_minor, currency: o.currency, in_stock: o.in_stock,
  };
  return {
    id: doc.id, revision: doc.revision, item_id: w.item_id, item_name: core.doc<Item>('item', w.item_id)?.data.name ?? null,
    status: w.status, paused_reason: w.paused_reason, target: w.target, currency: w.currency, max_minor: w.max_minor, drop: w.drop ?? null,
    interval_minutes: w.interval_minutes, health: healthOf(core, w),
    last_verified: w.verified && { ...show(w.verified), at: at(w.verified.at), stock_at: at(w.stock_at) },
    discovered: w.status === 'pending' ? show(w.discovered) : null,
    available_options: w.choices,
    last_attempt_at: at(w.last_attempt), consecutive_failures: w.failures,
    failure: w.last_reason && { reason: w.last_reason, action: reasons[w.last_reason] },
    next_check_at: isLive(w) && w.next_due !== null ? at(Math.max(w.next_due, holdOf(core, w.target.url))) : null,
    alerted_price_minor: w.period?.lowest ?? null,
  };
}

export function listWatches(core: Core, call: Call, args: Row): Row {
  const rows = watches(core, args.item_id as string | undefined).filter((w) =>
    args.health ? healthOf(core, w.data) === args.health : w.data.status !== 'retired');
  const page = core.page(rows, call, args);
  return { watches: page.rows.map((w) => watchView(core, w)), next_cursor: page.next_cursor };
}

export function getWatch(core: Core, id: string): Row {
  const at = (t: unknown) => (t ? core.iso(t as number) : null);
  return {
    ...watchView(core, core.require<Watch>('watch', id)),
    attempts: core.all('SELECT * FROM svc_attempts WHERE watch_id=? ORDER BY seq DESC LIMIT 20', id).map((a) => ({
      job_id: a.id, outcome: a.outcome, reason: a.reason, started_at: at(a.started_at), finished_at: at(a.finished_at),
      evidence: a.evidence ? JSON.parse(a.evidence as string) : null,
    })),
    activity: core.history('watch', id, 20),
  };
}

const alertView = (core: Core, e: Row): Row => ({
  id: e.id, sequence: e.seq, type: e.type, watch_id: e.watch_id, at: core.iso(e.at as number), data: JSON.parse(e.data as string),
  current: !e.ended_at, ended_reason: e.ended_reason, delivery: deliveryOf(core, e.id as string),
});

const ALERT_PAGE = 20;

/** The website reads history newest first, and knows which alerts have been looked at. */
export function studioAlerts(core: Core, before: number | null, watch: string | null): Row {
  const rows = core.all(
    "SELECT * FROM svc_events WHERE type<>'webhook.test' AND (? IS NULL OR watch_id=?) AND (? IS NULL OR seq<?) ORDER BY seq DESC LIMIT ?",
    watch, watch, before, before, ALERT_PAGE + 1,
  );
  const seen = core.meta<number>('alerts.seen') ?? 0;
  const news = core.get("SELECT COUNT(*) AS count, MAX(seq) AS last FROM svc_events WHERE type<>'webhook.test' AND seq>?", seen)!;
  return {
    alerts: rows.slice(0, ALERT_PAGE).map((e) => {
      const view = alertView(core, e);
      return { ...view, item_name: core.doc<Item>('item', (view.data as { item_id: string }).item_id)?.data.name ?? null };
    }),
    more: rows.length > ALERT_PAGE,
    seen,
    new_alerts: news.count as number,
    last_sequence: (news.last as number | null) ?? seen,
  };
}

/** Only moves forward, and never past what exists, so a later alert still counts as new. */
export function markSeen(core: Core, sequence: number): void {
  core.transaction(() => {
    const last = (core.get('SELECT MAX(seq) AS last FROM svc_events')?.last as number | null) ?? 0;
    core.setMeta('alerts.seen', Math.max(core.meta<number>('alerts.seen') ?? 0, Math.min(sequence, last)));
  });
}

/** Ascending sequence: passing the last one seen returns only what is newer. */
export function listAlerts(core: Core, _call: Call, args: Row): Row {
  const after = (args.after as number) ?? 0;
  const rows = core.all(
    "SELECT * FROM svc_events WHERE seq>? AND type<>'webhook.test' AND (? IS NULL OR watch_id=?) ORDER BY seq LIMIT ?",
    after, (args.watch_id as string) ?? null, (args.watch_id as string) ?? null, (args.limit as number) ?? 25,
  );
  return { alerts: rows.map((e) => alertView(core, e)), last_sequence: (rows.at(-1)?.seq as number) ?? after };
}

export function getAlert(core: Core, id: string): Row {
  const e = core.get('SELECT * FROM svc_events WHERE id=?', id);
  if (!e) throw new ServiceError(404, 'not_found', 'No alert with that id');
  return alertView(core, e);
}
