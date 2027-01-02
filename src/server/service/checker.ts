// The due-work loop. It runs in the server with no browser, agent or receiver
// involved and never asks a model anything. With no watches it sends nothing.
import { FetchError, safeGet, type SafeGetResponse } from '../product.js';
import { listStarted } from './access.js';
import type { Core } from './core.js';
import { findOffer, type Offer, type Target, type Unknown, UnknownOffer } from './offers.js';
import { rendered } from './rendered.js';
import { beat, type Claim, claimDue, type Result, settle, storeOf, sweep } from './watches.js';

const AGENT = 'Mozilla/5.0 (compatible; FittingRoom/1.0; personal price check)';
const CONCURRENCY = 3;
const DEADLINE = 75_000;

export type Get = (url: string) => Promise<SafeGetResponse>;
const publicGet: Get = (url) => safeGet(url, { userAgent: AGENT, timeout: 20_000, maxBytes: 8e6 });

/** Robots wildcards, matched left to right without a regular expression, so no rule can stall the server. */
function covers(rule: string, path: string): boolean {
  const anchored = rule.endsWith('$');
  const parts = (anchored ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    if (anchored && i === parts.length - 1) return path.length - parts[i].length >= at && path.endsWith(parts[i]);
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return !anchored || at === path.length;
}

/** True when the store's robots.txt asks every reader, or this one, to stay away from the page. */
export function robotsDisallow(robots: string, path: string): boolean {
  let applies = false;
  let reading = false;
  let best = { length: -1, allow: true };
  let own = false;
  for (const raw of robots.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, '').trim().match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === 'user-agent') {
      if (reading) applies = false;
      reading = false;
      const name = m[2].toLowerCase();
      if (name === 'fittingroom') {
        // Rules that name this reader replace the general ones.
        if (!own) best = { length: -1, allow: true };
        own = applies = true;
      } else if (name === '*' && !own) applies = true;
      continue;
    }
    reading = true;
    if (!applies || (key !== 'allow' && key !== 'disallow') || !m[2]) continue;
    const longer = m[2].length > best.length || (m[2].length === best.length && key === 'allow');
    if (longer && covers(m[2], path)) best = { length: m[2].length, allow: key === 'allow' };
  }
  return !best.allow;
}

const waitOf = (r: SafeGetResponse, now: number): number => {
  const value = r.retryAfter || '';
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, Math.min(ms, 7 * 86_400_000)) : 0;
};

function refusal(r: SafeGetResponse, now: number): UnknownOffer {
  const reason: Unknown =
    r.status === 429 ? 'rate_limited' : r.status === 401 || r.status === 403 ? 'blocked' : r.status === 404 || r.status === 410 ? 'not_found' : 'store_error';
  return new UnknownOffer(reason, { retryAfter: waitOf(r, now) });
}

/** A page asking the reader to prove it is a person, told by its title or wording rather than any script it loads. */
const challenge = /<title[^>]*>[^<]{0,80}(just a moment|access denied|attention required|are you (a )?(human|robot)|captcha)|verify (that )?you are (a )?human/i;

/** The one supported source: offers published as structured data on the listing, or made by its inline scripts. */
export function structuredSource(get: Get = publicGet, now: () => number = Date.now, queue = process.env.FITTING_ROOM_RENDER_QUEUE) {
  const robots = new Map<string, { text: string; at: number }>();
  return async (target: Target): Promise<Offer> => {
    const url = new URL(target.url);
    let known = robots.get(url.origin);
    if (!known || now() - known.at > 86_400_000) {
      // Only an answer is remembered. A failure leaves the rules unknown, so the page is not requested.
      const r = await get(url.origin + '/robots.txt');
      if (r.status === 429 || r.status >= 500) throw refusal(r, now());
      const text = r.status === 200 && !/html/.test(r.type) ? r.body.toString('utf8').slice(0, 500_000) : '';
      robots.set(url.origin, (known = { text, at: now() }));
    }
    if (robotsDisallow(known.text, url.pathname + url.search)) throw new UnknownOffer('disallowed');
    const r = await get(target.url);
    if (r.status !== 200) throw refusal(r, now());
    if (!/html|xml/.test(r.type)) throw new UnknownOffer('unsupported');
    const html = r.body.toString('utf8');
    try {
      return findOffer(html, r.url, target, now());
    } catch (error) {
      // Only a page with no offer data at all is worth rendering. A challenge is never run.
      if (!queue || !(error instanceof UnknownOffer) || error.reason !== 'no_structured_data') throw error;
      if (challenge.test(html)) throw new UnknownOffer('blocked');
      return { ...findOffer(await rendered(queue, html, r.url, target), r.url, target, now()), source: 'rendered' };
    }
  };
}

export class Checker {
  private running = new Set<Promise<void>>();
  private stores = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private swept = 0;
  private readonly core: Core;
  private readonly check: (target: Target) => Promise<Offer>;

  constructor(core: Core, check: (target: Target) => Promise<Offer> = structuredSource()) {
    this.core = core;
    this.check = check;
  }

  start(every = 5000): void {
    const loop = () => {
      try {
        this.tick();
      } catch (error) {
        console.error('Price checks paused:', (error as Error).name);
      }
      this.timer = setTimeout(loop, every);
    };
    loop();
  }

  async stop(): Promise<void> {
    clearTimeout(this.timer);
    await this.idle();
  }

  /** Claim and start due checks. Returns how many were started. */
  tick(): number {
    if (!listStarted(this.core)) return 0;
    beat(this.core);
    if (this.core.now() - this.swept >= 60_000) {
      this.swept = this.core.now();
      sweep(this.core);
    }
    const claims = claimDue(this.core, this.stores, CONCURRENCY - this.running.size);
    for (const claim of claims) {
      // A result that cannot be saved must not stop the server. The lease lapses and the check runs again.
      const unsaved = (error: Error) => console.error('Price check not recorded:', error.name);
      const work: Promise<void> = this.perform(claim).catch(unsaved).finally(() => {
        this.running.delete(work);
        this.stores.delete(storeOf(claim.watch.data.target.url));
      });
      this.running.add(work);
    }
    return claims.length;
  }

  async idle(): Promise<void> {
    await Promise.allSettled(this.running);
  }

  private async perform(claim: Claim): Promise<void> {
    settle(this.core, claim, await this.observe(claim.watch.data.target));
  }

  private async observe(target: Target): Promise<Result> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new UnknownOffer('timeout')), DEADLINE);
      });
      return { offer: await Promise.race([this.check(target), timeout]) };
    } catch (error) {
      if (error instanceof UnknownOffer) return { reason: error.reason, choices: error.choices, retryAfter: error.retryAfter };
      if (error instanceof FetchError) return { reason: /too long/.test(error.message) ? 'timeout' : 'unreachable' };
      console.error('Price check failed:', (error as Error).name);
      return { reason: 'unsupported' };
    } finally {
      clearTimeout(timer);
    }
  }
}
