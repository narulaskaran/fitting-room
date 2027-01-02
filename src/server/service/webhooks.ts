// Signed notifications to one destination chosen by the owner, in the Standard
// Webhooks format. Delivery is at least once.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { join } from 'node:path';
import { isPublicAddress, safeLookup } from '../product.js';
import { listStarted } from './access.js';
import { type Core, newId, type Row } from './core.js';
import { deliveryOf, enqueue, lastAttempt, outstandingDeliveries, recordAttempt } from './deliveries.js';
import { ServiceError } from './schema.js';
import { stillOffered } from './watches.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RETRIES = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR];
const TIMEOUT = 10_000;
const OVERLAP = 24 * HOUR;
const RETRYABLE_FOR = 7 * 24 * HOUR;

interface Hook {
  url: string;
  generation: number;
  secret: string;
  /** Still signed with until then, so a receiver can switch without missing a message. */
  previous?: { secret: string; until: number };
  created_at: string;
}

// ---------- Secrets ----------

/** The key that protects the signing secret stays out of the database. Only choosing a destination creates one. */
export function deploymentKey(dataDir: string, create = false): Buffer {
  let text = process.env.FITTING_ROOM_WEBHOOK_KEY;
  if (!text) {
    const file = join(dataDir, 'webhook.key');
    if (create) {
      try {
        writeFileSync(file, randomBytes(32).toString('base64') + '\n', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    text = readFileSync(file, 'utf8').trim();
  }
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32) throw new Error('The webhook key must be 32 bytes in base64');
  return key;
}

const seal = (key: Buffer, text: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
};
const unseal = (key: Buffer, sealed: string): string => {
  const raw = Buffer.from(sealed, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
};

export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return 'v1,' + createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
}

// ---------- Destination ----------

// What the pinned address may resolve to: this computer or a private network.
// Link-local is left out because cloud metadata services live there.
const ranges = new BlockList();
for (const [net, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]] as const) ranges.addSubnet(net, bits);
ranges.addAddress('::1', 'ipv6');
ranges.addSubnet('fc00::', 7, 'ipv6');
// Metadata services that sit inside those ranges.
const metadata = new BlockList();
metadata.addAddress('100.100.100.200');
metadata.addAddress('fd00:ec2::254', 'ipv6');
metadata.addAddress('fd20:ce::254', 'ipv6');

/** Also judges IPv4 addresses written as IPv6, which follow the IPv4 rules. */
export function privateAddress(ip: string): boolean {
  const family = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
  return Boolean(isIP(ip)) && ranges.check(ip, family) && !metadata.check(ip, family);
}

/** HTTPS to a public host, or the one private address pinned in the deployment. */
export function checkDestination(raw: string, pinned = process.env.FITTING_ROOM_WEBHOOK_PRIVATE_URL): { url: URL; private: boolean } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ServiceError(400, 'invalid_input', 'url: expected a web address');
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hash) {
    throw new ServiceError(400, 'invalid_input', 'url: expected a web address without a login or fragment');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (pinned && url.href === new URL(pinned).href) {
    if (isIP(host) && !privateAddress(host)) throw new ServiceError(400, 'invalid_input', 'url: the pinned address must be a private one');
    return { url, private: true };
  }
  if (url.protocol !== 'https:') throw new ServiceError(400, 'invalid_input', 'url: use https');
  if (isIP(host) && !isPublicAddress(host)) throw new ServiceError(400, 'invalid_input', 'url: only a public address, or the pinned private one');
  return { url, private: false };
}

const privateLookup = ((hostname: string, options: dns.LookupOptions, cb: (e: Error | null, a?: unknown, f?: number) => void) => {
  dns.lookup(hostname, { all: true }, (error, found) => {
    if (error) return cb(error);
    if (!found.length || !found.every((a) => privateAddress(a.address))) return cb(new Error('blocked address'));
    if (options?.all) cb(null, found);
    else cb(null, found[0].address, found[0].family);
  });
}) as unknown as LookupFunction;

export type Post = (url: string, headers: Record<string, string>, body: string) => Promise<number>;

/** POST once. A redirect is a failure, never followed. */
export const post: Post = async (raw, headers, body) => {
  const target = checkDestination(raw);
  return new Promise((resolve, reject) => {
    const lib = target.url.protocol === 'https:' ? https : http;
    const lookup = target.private ? privateLookup : (safeLookup as unknown as LookupFunction);
    const req = lib.request(target.url, { method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }, lookup }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    const timer = setTimeout(() => req.destroy(new Error('timed out')), TIMEOUT);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end(body);
  });
};

// ---------- Owner commands ----------

const hookOf = (core: Core): Hook | undefined => core.meta<Hook>('webhook');
const need = (core: Core): Hook => {
  const hook = hookOf(core);
  if (!hook) throw new ServiceError(409, 'not_configured', 'Set a destination first');
  return hook;
};
const newSecret = (): string => 'whsec_' + randomBytes(32).toString('base64');

const cancelAll = (core: Core, reason: string): void => {
  core.run("UPDATE svc_deliveries SET state='cancelled', last_error=?, lease_until=NULL, updated_at=? WHERE state IN ('pending','sending')", reason, core.now());
};

/** Returns the signing secret, which is not shown again. Whatever was queued for an earlier destination is dropped. */
export function configure(core: Core, key: () => Buffer, url: string): string {
  if (!listStarted(core)) throw new ServiceError(409, 'not_started', 'Start a shared list and a price watch first');
  const { href } = checkDestination(url).url;
  const secret = newSecret();
  core.transaction(() => {
    cancelAll(core, 'destination_changed');
    const generation = (core.meta<number>('webhook.generation') ?? 0) + 1;
    core.setMeta('webhook.generation', generation);
    core.setMeta('webhook', { url: href, generation, secret: seal(key(), secret), created_at: core.iso() } satisfies Hook);
  });
  return secret;
}

export function remove(core: Core): void {
  if (!hookOf(core)) return;
  core.transaction(() => {
    cancelAll(core, 'destination_removed');
    core.run("DELETE FROM svc_meta WHERE key='webhook'");
  });
}

/** A new secret for the same destination. The queue stays, and for a day each message carries both signatures. */
export function rotate(core: Core, key: () => Buffer): { secret: string; until: string } {
  const secret = newSecret();
  return core.transaction(() => {
    const hook = need(core);
    // The old secret has to sign for another day. Change nothing if it can no longer be read.
    try {
      unseal(key(), hook.secret);
    } catch {
      throw new ServiceError(409, 'key_unreadable', 'The current secret cannot be read with this key, so nothing was changed. Restore webhook.key or FITTING_ROOM_WEBHOOK_KEY, or run "set" again, which replaces the secret at once and drops the queue.');
    }
    const until = core.now() + OVERLAP;
    core.setMeta('webhook', { ...hook, secret: seal(key(), secret), previous: { secret: hook.secret, until } } satisfies Hook);
    return { secret, until: core.iso(until) };
  });
}

/** Send a failed notification again, under the same ID, while it is still true. */
export function retry(core: Core, id: string): void {
  core.transaction(() => {
    const hook = need(core);
    const row = core.get(
      'SELECT d.state,d.generation,e.at,e.watch_id,e.ended_at FROM svc_deliveries d JOIN svc_events e ON e.id=d.event_id WHERE d.event_id=?', id,
    );
    if (!row || row.generation !== hook.generation) throw new ServiceError(404, 'not_found', 'No delivery with that ID for this destination');
    if (!['exhausted', 'expired'].includes(row.state as string)) throw new ServiceError(409, 'not_retryable', 'Only a delivery that ran out of time can be retried');
    const now = core.now();
    if (now - (row.at as number) > RETRYABLE_FOR) throw new ServiceError(409, 'too_old', 'Deliveries can be retried for seven days');
    const status = row.watch_id ? core.doc<{ status: string }>('watch', row.watch_id as string)?.data.status : 'active';
    if (row.ended_at || (status !== 'active' && status !== 'pending')) {
      throw new ServiceError(409, 'no_longer_true', 'What this message says no longer holds, so it is not sent again');
    }
    // The last failure stays on record, and counted as outstanding, until the receiver accepts the message.
    core.run("UPDATE svc_deliveries SET state='pending', attempts=0, next_at=?, deadline=?, updated_at=? WHERE event_id=?", now, now + 24 * HOUR, now, id);
  });
}

export function sendTest(core: Core): string {
  need(core);
  return core.transaction(() => {
    const id = newId('evt');
    core.run("INSERT INTO svc_events(id,type,watch_id,at,data,fingerprint) VALUES (?,'webhook.test','',?,'{}',?)", id, core.now(), id);
    enqueue(core, id);
    return id;
  });
}

export function status(core: Core): { url: string | null; recent: Row[]; outstanding: Row[]; last_attempt: Row | null; previous_until?: string } {
  const hook = hookOf(core);
  if (!hook) return { url: null, recent: [], outstanding: [], last_attempt: null };
  const describe = (e: Row) => ({ event_id: e.id, type: e.type, at: core.iso(e.at as number), ...deliveryOf(core, e.id as string) });
  const recent = core
    .all('SELECT e.id,e.type,e.at FROM svc_deliveries d JOIN svc_events e ON e.id=d.event_id WHERE d.generation=? ORDER BY e.seq DESC LIMIT 10', hook.generation)
    .map(describe);
  const last = lastAttempt(core);
  const until = hook.previous && hook.previous.until > core.now() ? { previous_until: core.iso(hook.previous.until) } : {};
  return { url: hook.url, recent, outstanding: outstandingDeliveries(core).map(describe), last_attempt: last && { result: last.result, at: core.iso(last.at) }, ...until };
}

// ---------- Sender ----------

/** Only what a notification needs. Listing links, options and notes stay in the studio. */
const fields: Record<string, string[]> = {
  'price.qualified': ['watch_id', 'revision', 'price_minor', 'currency', 'observed_at'],
  'watch.degraded': ['watch_id', 'incident_id', 'reason', 'last_verified_at'],
};

/** Built from the stored event alone, so every attempt sends the same bytes. */
function payload(core: Core, event: Row): string {
  const data = JSON.parse(event.data as string) as Row;
  return JSON.stringify({
    version: 1, id: event.event_id, type: event.type, timestamp: core.iso(event.at as number),
    data: Object.fromEntries((fields[event.type as string] ?? []).map((k) => [k, data[k] ?? null])),
  });
}

export class Sender {
  private timer: NodeJS.Timeout | undefined;
  private busy: Promise<void> = Promise.resolve();
  private readonly core: Core;
  private readonly key: () => Buffer;
  private readonly send: Post;

  constructor(core: Core, key: () => Buffer, send: Post = post) {
    this.core = core;
    this.key = key;
    this.send = send;
  }

  start(every = 5000): void {
    const loop = () => {
      this.busy = this.tick()
        .catch((error: Error) => console.error('Webhook delivery paused:', error.name))
        .finally(() => (this.timer = setTimeout(loop, every)));
    };
    loop();
  }

  async stop(): Promise<void> {
    await this.busy;
    clearTimeout(this.timer);
  }

  /** Send what is due, one at a time. */
  async tick(): Promise<void> {
    if (!listStarted(this.core)) return;
    for (let sent = 0; sent < 20; sent++) {
      const hook = hookOf(this.core);
      const event = hook && this.claim(hook);
      if (!hook || !event) return;
      await this.deliver(hook, event);
    }
  }

  private claim(hook: Hook): Row | undefined {
    const { core } = this;
    return core.transaction(() => {
      const now = core.now();
      core.run("UPDATE svc_deliveries SET state='pending', lease_until=NULL WHERE state='sending' AND lease_until<?", now);
      core.run("UPDATE svc_deliveries SET state='expired', updated_at=? WHERE state='pending' AND deadline<=?", now, now);
      const due = core.all(
        "SELECT d.event_id,d.attempts,d.deadline,e.type,e.watch_id,e.at,e.data FROM svc_deliveries d JOIN svc_events e ON e.id=d.event_id WHERE d.state='pending' AND d.generation=? AND d.next_at<=? ORDER BY e.seq",
        hook.generation, now,
      );
      // A price waits while its watch cannot vouch for it.
      const next = due.find((d) => d.type !== 'price.qualified' || stillOffered(core, d.watch_id as string, (JSON.parse(d.data as string) as Row).price_minor));
      if (next) {
        next.attempts = (next.attempts as number) + 1;
        core.run("UPDATE svc_deliveries SET state='sending', attempts=?, lease_until=?, updated_at=? WHERE event_id=?", next.attempts as number, now + 3 * TIMEOUT, now, next.event_id as string);
      }
      return next;
    });
  }

  private async deliver(hook: Hook, event: Row): Promise<void> {
    const { core } = this;
    const id = event.event_id as string;
    const attempts = event.attempts as number;
    const body = payload(core, event);
    const timestamp = Math.floor(core.now() / 1000);
    let error: string | null;
    try {
      const secrets = [hook.secret, ...(hook.previous && hook.previous.until > core.now() ? [hook.previous.secret] : [])];
      const signature = secrets.map((s) => sign(unseal(this.key(), s), id, timestamp, body)).join(' ');
      const status = await this.send(hook.url, {
        'Content-Type': 'application/json', 'User-Agent': 'FittingRoom-Webhooks/1',
        'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': signature,
      }, body);
      error = status >= 200 && status < 300 ? null : `HTTP ${status}`;
    } catch (e) {
      const { message, code } = e as NodeJS.ErrnoException;
      // A short reason, never the address or anything a receiver said.
      error = /timed out|blocked address/.test(message) ? message : (code ?? 'could not send');
    }
    const now = core.now();
    recordAttempt(core, hook.generation, !error);
    const wait = Math.round(RETRIES[Math.min(attempts, RETRIES.length) - 1] * (1 + Math.random() * 0.1));
    const state = !error ? 'delivered' : now + wait >= (event.deadline as number) ? 'exhausted' : 'pending';
    // Only the row this attempt claimed. One cancelled meanwhile stays cancelled,
    // unless the receiver accepted it, which is recorded so it is never sent again.
    core.run(
      "UPDATE svc_deliveries SET state=?, last_error=?, next_at=?, lease_until=NULL, updated_at=? WHERE event_id=? AND attempts=? AND (state='sending' OR (?='delivered' AND state='cancelled'))",
      state, error, now + wait, now, id, attempts, state,
    );
  }
}
