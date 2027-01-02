// Price watches on the website. The server decides everything; this page shows
// what it says and sends one change at a time against the revision on screen.
import { escapeHtml as e } from '../shared/html.js';
import { decimalOf, formatMinor, parseMinor } from '../shared/money.js';
import { fold } from '../shared/options.js';
import { byId, maybeById, modal, modalBody, popup, staying, toast } from './dom.js';
import { type Item, type ListContext, tabs, wireTabs } from './shared-list.js';
import { type Affected, api, ApiError, messageOf, newKey, optionText, ruleText } from './studio-api.js';

interface Offer {
  product_id: string;
  product_name: string | null;
  variant_id: string;
  variant_name: string | null;
  options: Record<string, string>;
  price_minor: number | null;
  in_stock: boolean;
}
interface Watch {
  id: string;
  revision: number;
  item_id: string;
  item_name: string | null;
  status: string;
  paused_reason: string | null;
  health: string;
  target: { url: string; product_id: string | null; variant_id: string | null; options: Record<string, string> };
  currency: string;
  max_minor: number | null;
  drop: Affected['drop'];
  interval_minutes: number;
  last_verified: (Offer & { at: string; stock_at: string | null }) | null;
  discovered: Offer | null;
  available_options: Array<Record<string, string>> | null;
  last_attempt_at: string | null;
  consecutive_failures: number;
  failure: { reason: string; action: string } | null;
  next_check_at: string | null;
  alerted_price_minor: number | null;
  attempts?: Array<{ outcome: string; reason: string | null; started_at: string | null; finished_at: string | null }>;
  activity?: Array<{ operation: string; client: string; source: string; at: string }>;
}
interface Alert {
  sequence: number;
  type: string;
  watch_id: string;
  item_name: string | null;
  at: string;
  current: boolean;
  ended_reason: string | null;
  data: { price_minor?: number; max_minor?: number | null; drop?: Affected['drop']; currency?: string; options?: Record<string, string>; reason?: string };
  delivery: { state: string; attempts?: number; last_error?: string | null; next_attempt_at?: string | null };
}
type State =
  | { started: false }
  | {
      started: true;
      checks: { status: string; heartbeat_at: string | null; watches: number; needs_attention: number; delivery: string; last_delivery: string | null };
      interval: { minimum: number; maximum: number; default: number };
      alerts: Alert[];
      more: boolean;
      seen: number;
      new_alerts: number;
      last_sequence: number;
    };

const healthText: Record<string, string> = {
  verifying: 'Verifying', needs_confirmation: 'Needs your confirmation', ok: 'Watching', failing: 'Last check failed',
  needs_attention: 'Needs attention', overdue: 'Check overdue', paused: 'Paused', retired: 'Retired',
};
const words = (code: string): string => code.replaceAll('_', ' ');
const when = (date: string | null | undefined): string => (date ? new Date(date).toLocaleString() : 'Never');
const amount = (minor: number | null | undefined, currency: string | undefined): string => (minor == null || !currency ? 'No price' : formatMinor(minor, currency));

// ---------- One change at a time ----------

/** One key per exact request, kept until the server has answered, so a lost reply cannot apply it twice. */
const unanswered = new Map<string, string>();
async function change<T>(method: string, path: string, body: object, revision?: number): Promise<T> {
  const request = JSON.stringify([method, path, body, revision]);
  const key = unanswered.get(request) ?? newKey();
  unanswered.set(request, key);
  try {
    const result = await api<T>(method, path, body, { 'Idempotency-Key': key, ...(revision ? { 'If-Match': `"${revision}"` } : {}) });
    unanswered.delete(request);
    return result;
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) unanswered.delete(request);
    throw error;
  }
}

// ---------- The mark in the header ----------

let marked = 0;
/** Shows new alerts and anything still failing, and nothing at all otherwise. */
export async function refreshMark(): Promise<void> {
  const mine = ++marked;
  const state = await api<State>('GET', '/watching').catch(() => null);
  if (!state || mine !== marked) return;
  const news: string[] = [];
  let count = 0;
  if (state.started) {
    const { checks, new_alerts: fresh } = state;
    count = fresh + checks.needs_attention;
    if (fresh) news.push(`${fresh} new ${fresh === 1 ? 'alert' : 'alerts'}`);
    if (checks.needs_attention) news.push(`${checks.needs_attention} ${checks.needs_attention === 1 ? 'watch needs' : 'watches need'} attention`);
    if (checks.status === 'stale' || checks.status === 'off') news.push('price checks are not running');
    if (checks.delivery === 'outstanding') news.push('notifications were not delivered');
  }
  const mark = byId<HTMLButtonElement>('watchalert');
  mark.hidden = !news.length;
  mark.title = 'Price watches: ' + news.join(', ');
  mark.setAttribute('aria-label', mark.title);
  byId('watchcount').textContent = count ? String(count) : '!';
}

// ---------- The price rule ----------

/** The limit fields exactly as typed. */
interface RuleFields {
  cap: string;
  pct: string;
  baseline: string;
  source: string;
  date: string;
}
const ruleFields = (w?: Watch): RuleFields => ({
  cap: w?.max_minor ? decimalOf(w.max_minor, w.currency) : '',
  pct: w?.drop ? String(w.drop.bps / 100) : '',
  baseline: w?.drop ? decimalOf(w.drop.baseline_minor, w.currency) : '',
  source: w?.drop?.source ?? '',
  date: w?.drop?.date ?? '',
});

/** What the fields mean, or what is wrong with them. A percentage left empty means no drop rule. */
function readRule(f: RuleFields, currency: string): Pick<Watch, 'max_minor' | 'drop'> | string {
  const max_minor = f.cap.trim() ? parseMinor(f.cap, currency) : null;
  if (f.cap.trim() && max_minor === null) return `Enter the most you would pay, in ${currency}.`;
  if (!f.pct.trim()) {
    return max_minor === null ? `Enter the most you would pay, in ${currency}, or a percentage drop.` : { max_minor, drop: null };
  }
  const bps = /^\d{1,2}(\.\d{1,2})?$/.test(f.pct.trim()) ? Math.round(Number(f.pct) * 100) : 0;
  if (!bps) return 'Enter a drop from 0.01 to 99.99 percent.';
  const baseline_minor = parseMinor(f.baseline, currency);
  if (baseline_minor === null) return `Enter the reference price you saw for this exact variant, in ${currency}.`;
  if (!f.source.trim()) return 'Say where you saw the reference price.';
  if (!f.date) return 'Say when you saw the reference price.';
  return { max_minor, drop: { baseline_minor, bps, source: f.source.trim(), date: f.date } };
}

const cadence = (minutes: number): string => {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'day' : minutes / 1440 + ' days';
  if (minutes % 60 === 0) return minutes === 60 ? 'hour' : minutes / 60 + ' hours';
  return minutes + ' min';
};

const ruleInputs = (f: RuleFields, currency: string): string =>
  `<label>Maximum price${currency ? ` (${e(currency)})` : ''}<input name="cap" inputmode="decimal" value="${e(f.cap)}"></label>
  <details${f.pct ? ' open' : ''}><summary>Percentage drop (optional)</summary>
  <label>At least this percent lower<input name="pct" inputmode="decimal" value="${e(f.pct)}"></label>
  <label>Reference price of this exact variant<input name="baseline" inputmode="decimal" value="${e(f.baseline)}"></label>
  <label>Where you saw it<input name="source" maxlength="200" value="${e(f.source)}"></label>
  <label>Date you saw it<input name="date" type="date" value="${e(f.date)}"></label>
  <small>The reference stays as entered. With a maximum price too, both must pass.</small></details>`;

// ---------- List and history ----------

/** Tells a view apart from whatever replaced it, so a slow answer is dropped. */
let view = 0;
const here = (mine: number): boolean => mine === view && modal().open && Boolean(maybeById('watching'));

function open(title: string, html: string): number {
  popup(title, `<div id="watching">${html}</div>`);
  return ++view;
}

function failed(error: unknown, retry: () => void): void {
  byId('watching').insertAdjacentHTML('beforeend', `<p class="warn" role="alert">${e(messageOf(error))}</p><button class="outline wide" id="watchretry">Try again</button>`);
  byId('watchretry').onclick = retry;
}

async function allWatches(query = ''): Promise<Watch[]> {
  const out: Watch[] = [];
  let cursor: string | null = null;
  do {
    const page: { watches: Watch[]; next_cursor: string | null } = await api('GET', `/watches?limit=100${query}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
    out.push(...page.watches);
    cursor = page.next_cursor;
  } while (cursor);
  return out;
}

function warnings(state: State & { started: true }): string {
  const { checks } = state;
  const out: string[] = [];
  if (checks.status === 'off') out.push('Price checks are turned off on the server, so nothing here is being checked.');
  if (checks.status === 'stale') out.push(`Price checks have stopped or fallen behind. Last heard: ${when(checks.heartbeat_at)}. Restart the studio if this stays.`);
  if (checks.watches && checks.delivery === 'off') out.push('Alerts appear here. Set up a webhook to send them to your agent.');
  if (checks.delivery === 'outstanding') {
    out.push('Some notifications from the past week have not been delivered. ' + (checks.last_delivery === 'accepted'
      ? 'The latest attempt got through, so the destination is reachable now.'
      : 'The latest attempt failed, so check the destination.'));
  }
  return out.map((text) => `<p class="warn" role="alert">${e(text)}</p>`).join('');
}

function deliveryText(d: Alert['delivery']): string {
  const error = d.last_error ? ` (${words(d.last_error)})` : '';
  if (d.state === 'none') return 'Not sent: no webhook was set up';
  if (d.state === 'delivered') return 'Delivered';
  if (d.state === 'sending') return 'Sending';
  if (d.state === 'pending') return d.attempts ? `Failed${error}, trying again ${when(d.next_attempt_at)}` : 'Waiting to send';
  if (d.state === 'cancelled') return 'Not sent' + error;
  return 'Not delivered' + error;
}

function alertText(a: Alert, seen: number): string {
  const what = a.type === 'price.qualified'
    ? `${amount(a.data.price_minor, a.data.currency)}, ${ruleText({ currency: a.data.currency!, max_minor: a.data.max_minor ?? null, drop: a.data.drop })}`
    : `Could not be checked: ${words(a.data.reason ?? 'unknown')}`;
  return `<div class="row"><div class="grow"><strong>${a.sequence > seen ? '<span class="mark">New</span> ' : ''}${e(a.item_name ?? 'Removed piece')} · ${e(what)}</strong>
    <small>${e([a.data.options && optionText(a.data.options), when(a.at), a.current ? 'Still applies' : 'Ended: ' + words(a.ended_reason ?? 'unknown')].filter(Boolean).join(' · '))}</small>
    <small>${e(deliveryText(a.delivery))}</small></div></div>`;
}

/** Draws one page of history and offers the next older one. */
function history(box: HTMLElement, state: State & { started: true }, watch: string | null, mine: number): void {
  box.insertAdjacentHTML('beforeend', state.alerts.map((a) => alertText(a, state.seen)).join(''));
  if (!state.more) return;
  const older = document.createElement('button');
  older.className = 'outline wide';
  older.id = 'olderalerts';
  older.textContent = 'Older alerts';
  box.append(older);
  older.onclick = async () => {
    older.disabled = true;
    const query = new URLSearchParams({ before: String(state.alerts.at(-1)!.sequence), ...(watch ? { watch_id: watch } : {}) });
    try {
      const page = await api<State & { started: true }>('GET', '/watching?' + query);
      if (!here(mine) || !older.isConnected) return;
      older.remove();
      history(box, { ...page, seen: state.seen }, watch, mine);
    } catch (error) {
      older.disabled = false;
      toast(messageOf(error));
    }
  };
}

export async function openWatches(ctx: ListContext): Promise<void> {
  const mine = open('Considering', `${tabs('watches')}<p id="watchloading">Loading…</p>`);
  wireTabs(ctx);
  let state: State;
  let watches: Watch[] = [];
  try {
    state = await api<State>('GET', '/watching');
    if (state.started) watches = await allWatches();
  } catch (error) {
    if (!here(mine)) return;
    byId('watchloading').remove();
    return failed(error, () => void openWatches(ctx));
  }
  if (!here(mine)) return;
  byId('watchloading').remove();
  const root = byId('watching');
  if (!state.started) {
    root.insertAdjacentHTML('beforeend', '<p>Add a piece with a link under My list, then choose Watch price on it.</p>');
    return;
  }
  root.insertAdjacentHTML(
    'beforeend',
    warnings(state) +
      (watches.length
        ? watches
            .map(
              (w) => `<div class="row"><div class="grow"><strong>${e(w.item_name ?? 'Removed piece')} · ${e(healthText[w.health] ?? w.health)}</strong>
        <small>${e([optionText(w.target.options), 'Alert ' + ruleText(w), `Every ${cadence(w.interval_minutes)}`].filter(Boolean).join(' · '))}</small>
        <small>${e(`Last verified ${w.last_verified ? `${when(w.last_verified.stock_at)}: ${w.last_verified.in_stock ? amount(w.last_verified.price_minor, w.currency) : 'sold out'}` : 'never'} · Next check ${w.next_check_at ? when(w.next_check_at) : 'none'}`)}</small>
        ${w.failure ? `<small class="warn">${e(w.failure.action)}</small>` : ''}
        <div class="links"><button class="link" data-manage="${e(w.id)}">Manage</button></div></div></div>`,
            )
            .join('')
        : '<p>No price watches yet. Choose Watch price on a piece under My list.</p>') +
      '<button class="outline wide" id="watchrefresh">Refresh</button><h3>Alerts</h3><div id="alerts"></div>' +
      (state.alerts.length ? '' : '<p>No alerts yet.</p>'),
  );
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-manage]')
    .forEach((b) => (b.onclick = () => void openWatch(ctx, b.dataset.manage!)));
  byId('watchrefresh').onclick = () => void openWatches(ctx);
  history(byId('alerts'), state, null, mine);
  reload = () => {
    if (!here(mine)) return;
    // Coming back from a listing should not lose the place.
    const top = modal().scrollTop;
    void openWatches(ctx).then(() => (modal().scrollTop = top));
  };
  // These have now been looked at. Failures stay marked until they are fixed.
  if (state.new_alerts) await api('POST', '/watching/seen', { sequence: state.last_sequence }).catch(() => {});
  await refreshMark();
}

let reload: (() => void) | null = null;
window.addEventListener('focus', () => {
  // Never over something being typed.
  if (!modalBody().contains(document.activeElement) || !document.activeElement?.matches('input, textarea, select')) reload?.();
});

// ---------- One watch ----------

/** What was typed and not yet saved, kept so a refresh or a conflict never loses it. */
const typed = new Map<string, Partial<RuleFields & { interval: string }>>();

interface Options {
  notice?: string;
  /** How many more times to look again while a check is on its way. */
  follow?: number;
}

async function openWatch(ctx: ListContext, id: string, { notice = '', follow = 15 }: Options = {}): Promise<void> {
  const mine = modal().open && maybeById('watchform')?.dataset.watch === id ? ++view : open('Price watch', '<p>Loading…</p>');
  let w: Watch;
  let state: State & { started: true };
  try {
    [w, state] = await Promise.all([api<Watch>('GET', '/watches/' + id), api<State & { started: true }>('GET', '/watching?watch_id=' + encodeURIComponent(id))]);
  } catch (error) {
    if (!here(mine)) return;
    return failed(error, () => void openWatch(ctx, id));
  }
  if (!here(mine)) return;
  const retired = w.status === 'retired';
  const v = w.last_verified;
  const d = w.discovered;
  const draft = typed.get(id);
  const fact = (label: string, value: string) => `<p><strong>${label}</strong><br>${e(value)}</p>`;
  const offer = (o: Offer) => [o.product_name, o.variant_name, optionText(o.options), `Product ${o.product_id}`, `Variant ${o.variant_id}`, o.price_minor === null ? '' : amount(o.price_minor, w.currency), o.in_stock ? 'In stock' : 'Sold out'].filter(Boolean).join(' · ');
  // A choice the store offers that does not contradict what is already chosen.
  const choices = w.status === 'pending' && !d && w.failure
    ? (w.available_options ?? []).filter((c) => !('variant' in c) && Object.entries(c).every(([k, value]) => {
        const chosen = Object.entries(w.target.options).find(([name]) => fold(name) === fold(k));
        return !chosen || fold(chosen[1]) === fold(value);
      }))
    : [];
  byId('watching').innerHTML = `<button class="link" id="watchback">← All watches</button> <button class="link" id="watchrefresh">Refresh</button>
    ${notice ? `<p class="warn" role="alert">${e(notice)}</p>` : ''}
    <h3>${e(w.item_name ?? 'Removed piece')} · ${e(healthText[w.health] ?? w.health)}</h3>
    ${w.failure ? `<p class="warn">${e(w.failure.action)}</p>` : ''}
    ${w.paused_reason && w.status === 'paused' && w.paused_reason !== 'requested' ? `<p class="warn">Paused: ${e(words(w.paused_reason))}.</p>` : ''}
    ${fact('Variant', [optionText(w.target.options) || 'No options chosen', w.target.product_id && 'Product ' + w.target.product_id, w.target.variant_id && 'Variant ' + w.target.variant_id].filter(Boolean).join(' · '))}
    <p><a class="link" href="${e(w.target.url)}" target="_blank" rel="noopener noreferrer">Listing ↗</a></p>
    ${fact('Alert', `${ruleText(w)}, checked every ${cadence(w.interval_minutes)}`)}
    ${w.drop ? fact('Reference price', `${amount(w.drop.baseline_minor, w.currency)}, seen ${w.drop.date}: ${w.drop.source}`) : ''}
    ${fact('Last verified', v ? `${when(v.stock_at)}: ${v.in_stock ? amount(v.price_minor, w.currency) : 'Sold out'}` : 'Never')}
    ${fact('Last attempt', when(w.last_attempt_at) + (w.consecutive_failures === 1 ? ", check failed" : w.consecutive_failures ? `, ${w.consecutive_failures} failed in a row` : ''))}
    ${fact('Next check', w.next_check_at ? when(w.next_check_at) : 'None scheduled')}
    ${d ? `<div class="warn"><p>Is this the exact item you want?</p><p>${e(offer(d))}</p>${w.drop ? `<p>Your reference price of ${e(amount(w.drop.baseline_minor, w.currency))} must be for this same one.</p>` : ''}<button class="outline" data-do="confirm">Yes, watch this one</button></div>` : ''}
    ${choices.length ? `<div><p><strong>Choose the one to watch</strong></p>${choices.map((c, n) => `<button class="outline" data-choice="${n}">${e(optionText(c))}</button>`).join(' ')}</div>` : ''}
    ${retired ? '<p>This watch is retired. Its history stays.</p>' : `<form id="watchform" data-watch="${e(id)}" novalidate>
      ${ruleInputs({ ...ruleFields(w), ...draft }, w.currency)}
      <label>Check every (minutes)<input name="interval" type="number" min="${state.interval.minimum}" max="${state.interval.maximum}" value="${e(draft?.interval ?? w.interval_minutes)}"></label>
      <button class="primary wide">Save changes</button></form>
    <div class="checks">${w.status === 'paused'
      ? '<button class="outline" data-do="resume">Resume</button>'
      : '<button class="outline" data-do="check">Check now</button><button class="outline" data-do="pause">Pause</button>'}
      <button class="outline" data-do="retire">Retire</button></div>`}
    <h3>Alerts</h3><div id="alerts"></div>${state.alerts.length ? '' : '<p>No alerts yet.</p>'}
    <details><summary>Recent checks</summary>${(w.attempts ?? []).map((a) => `<p><small>${e(`${when(a.finished_at ?? a.started_at)} · ${a.outcome}${a.reason ? ': ' + words(a.reason) : ''}`)}</small></p>`).join('')}</details>
    <details><summary>Activity</summary>${(w.activity ?? []).map((a) => `<p><small>${e(`${when(a.at)} · ${words(a.operation)} by ${a.client} (${a.source})`)}</small></p>`).join('')}</details>`;
  history(byId('alerts'), state, id, mine);
  byId('watchback').onclick = () => void openWatches(ctx);
  byId('watchrefresh').onclick = () => void openWatch(ctx, id);
  reload = () => {
    if (here(mine)) void openWatch(ctx, id);
  };

  /** Disables the controls, sends one change, and shows what the watch is like afterwards. */
  const act = async (send: () => Promise<unknown>) => {
    const controls = modalBody().querySelectorAll<HTMLButtonElement | HTMLInputElement>('#watching button, #watching input');
    controls.forEach((c) => (c.disabled = true));
    view++;
    const stay = staying();
    let said = '';
    try {
      await send();
    } catch (error) {
      said = error instanceof ApiError && error.code === 'revision_conflict'
        ? 'This watch changed elsewhere. Look again at it, then repeat your change.'
        : messageOf(error);
    }
    void refreshMark();
    if (stay()) await openWatch(ctx, id, { notice: said });
    else if (said) toast(said);
  };
  const update = (body: object) => change('PATCH', '/watches/' + id, body, w.revision);

  const form = maybeById<HTMLFormElement>('watchform');
  if (form) {
    form.querySelectorAll('input').forEach((input) => (input.oninput = () => typed.set(id, { ...typed.get(id), [input.name]: input.value })));
    form.onsubmit = (event) => {
      event.preventDefault();
      // Only what was edited is sent, so a value changed elsewhere is not put back.
      const { interval, ...edited } = typed.get(id) ?? {};
      const body: { max_minor?: number | null; drop?: Watch['drop']; interval_minutes?: number } = {};
      if (Object.keys(edited).length) {
        const rule = readRule({ ...ruleFields(w), ...edited }, w.currency);
        if (typeof rule === 'string') return toast(rule);
        if (edited.cap !== undefined && rule.max_minor !== w.max_minor) body.max_minor = rule.max_minor;
        const dropTyped = Object.keys(edited).some((k) => k !== 'cap');
        const before = readRule(ruleFields(w), w.currency) as Watch;
        if (dropTyped && JSON.stringify(rule.drop) !== JSON.stringify(before.drop)) body.drop = rule.drop;
      }
      if (interval !== undefined) {
        const minutes = Number(interval);
        const { minimum, maximum } = state.interval;
        if (!Number.isInteger(minutes) || minutes < minimum || minutes > maximum) return toast(`Use whole minutes from ${minimum} to ${maximum}.`);
        if (minutes !== w.interval_minutes) body.interval_minutes = minutes;
      }
      if (!Object.keys(body).length) {
        typed.delete(id);
        return toast('Nothing to change.');
      }
      void act(async () => {
        await update(body);
        typed.delete(id);
        toast('Saved');
      });
    };
  }
  const actions: Record<string, () => Promise<unknown>> = {
    confirm: () => update({ confirm: { product_id: d!.product_id, variant_id: d!.variant_id } }),
    check: () => change('POST', `/watches/${id}/checks`, {}),
    pause: () => update({ status: 'paused' }),
    resume: () => update({ status: 'active' }),
    retire: () => update({ status: 'retired' }),
  };
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-do]')
    .forEach(
      (b) =>
        (b.onclick = () => {
          const name = b.dataset.do!;
          if (name === 'retire' && !confirm('Retire this watch? It cannot be resumed. Its history stays.')) return;
          void act(actions[name]);
        }),
    );
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-choice]')
    .forEach((b) => (b.onclick = () => void choose(ctx, w, choices[Number(b.dataset.choice)])));

  // A queued or running check answers within moments. Look again unless something is being typed.
  const busy = w.attempts?.some((a) => a.outcome === 'queued' || a.outcome === 'running') && state.checks.status !== 'off';
  if (busy && follow > 0) {
    setTimeout(() => {
      if (here(mine) && !document.activeElement?.matches('#watchform input')) void openWatch(ctx, id, { notice, follow: follow - 1 });
    }, 2000);
  }
}

/** A different set of options is a different watch: create it, then retire the one that could not tell which. */
async function choose(ctx: ListContext, old: Watch, choice: Record<string, string>): Promise<void> {
  // A reference price belongs to one variant, so the person says it is this one.
  if (old.drop && !confirm(`Is your reference price of ${amount(old.drop.baseline_minor, old.currency)} for ${optionText(choice)}?`)) return;
  const buttons = modalBody().querySelectorAll<HTMLButtonElement>('[data-choice]');
  buttons.forEach((b) => (b.disabled = true));
  view++;
  const stay = staying();
  try {
    const item = await api<Item>('GET', '/items/' + old.item_id);
    const options = Object.fromEntries(Object.entries({ ...old.target.options, ...choice }).filter(([k]) => !Object.keys(item.options).some((own) => fold(own) === fold(k))));
    const made = await change<{ id: string }>('POST', '/watches', {
      item_id: old.item_id, item_revision: item.revision, currency: old.currency, max_minor: old.max_minor, drop: old.drop, interval_minutes: old.interval_minutes, options,
    });
    await change('PATCH', '/watches/' + old.id, { status: 'retired' }, old.revision).catch(() => toast('The earlier watch is still listed. Retire it from All watches.'));
    if (stay()) await openWatch(ctx, made.id);
  } catch (error) {
    if (stay()) await openWatch(ctx, old.id, { notice: messageOf(error) });
    else toast(messageOf(error));
  }
}

// ---------- A new watch ----------

const drafts = new Map<string, RuleFields & { currency: string; interval: string }>();

export async function watchItem(ctx: ListContext, itemId: string): Promise<void> {
  const mine = open('Watch price', '<p>Loading…</p>');
  let item: Item;
  let state: State;
  let existing: Watch[] = [];
  try {
    [item, state] = await Promise.all([api<Item>('GET', '/items/' + itemId), api<State>('GET', '/watching')]);
    existing = await allWatches('&item_id=' + encodeURIComponent(itemId));
  } catch (error) {
    if (!here(mine)) return;
    return failed(error, () => void watchItem(ctx, itemId));
  }
  if (!here(mine) || !state.started) return;
  reload = null;
  const interval = state.interval;
  const draft = drafts.get(itemId) ?? { currency: 'USD', interval: String(interval.default), ...ruleFields() };
  drafts.set(itemId, draft);
  byId('watching').innerHTML = `<button class="link" id="watchback">← My list</button>
    <h3>${e([item.brand, item.name].filter(Boolean).join(' · '))}</h3>
    <p>${e(optionText(item.options) || 'No options chosen yet')}. Edit the piece to change them.</p>
    ${item.url ? `<p><a class="link" href="${e(item.url)}" target="_blank" rel="noopener noreferrer">Listing ↗</a></p>` : '<p class="warn">Add a link to this piece first.</p>'}
    ${existing.map((w, n) => `<p>Already watched: ${e(optionText(w.target.options) || 'this listing')} ${e(ruleText(w))} <button class="link" data-open="${n}">Open</button></p>`).join('')}
    <form id="newwatch" novalidate><fieldset>
      <label>Currency the store charges in<input name="currency" maxlength="3" value="${e(draft.currency)}"></label>
      ${ruleInputs(draft, '')}
      <label>Check every (minutes)<input name="interval" type="number" min="${interval.minimum}" max="${interval.maximum}" value="${e(draft.interval)}"></label>
      <p class="warn" role="alert" id="watchproblem" hidden></p>
      <button class="primary wide"${item.url ? '' : ' disabled'}>Start watching</button>
    </fieldset></form>`;
  byId('watchback').onclick = () => ctx.showList();
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-open]')
    .forEach((b) => (b.onclick = () => void openWatch(ctx, existing[Number(b.dataset.open)].id)));
  const form = byId<HTMLFormElement>('newwatch');
  form.querySelectorAll('input').forEach((input) => (input.oninput = () => (draft[input.name as keyof typeof draft] = input.value)));
  const problem = (text: string) => {
    const p = byId('watchproblem');
    p.textContent = text;
    p.hidden = !text;
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const currency = draft.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) return problem('Use a three letter currency code, such as USD.');
    const rule = readRule(draft, currency);
    if (typeof rule === 'string') return problem(rule);
    const minutes = Number(draft.interval);
    if (!Number.isInteger(minutes) || minutes < interval.minimum || minutes > interval.maximum) return problem(`Use whole minutes from ${interval.minimum} to ${interval.maximum}.`);
    problem('');
    const fields = form.querySelector('fieldset')!;
    fields.disabled = true;
    const stay = staying();
    try {
      const made = await change<{ id: string }>('POST', '/watches', { item_id: item.id, item_revision: item.revision, currency, ...rule, interval_minutes: minutes });
      drafts.delete(itemId);
      void refreshMark();
      if (stay()) await openWatch(ctx, made.id);
    } catch (error) {
      fields.disabled = false;
      if (!stay()) return toast(messageOf(error));
      const existingId = error instanceof ApiError ? error.details?.watch_id : undefined;
      // The piece changed since it was read: show it again, keeping what was typed.
      if (error instanceof ApiError && error.code === 'revision_conflict') {
        await watchItem(ctx, itemId);
        toast('This piece changed elsewhere. Check it, then start the watch again.');
      } else if (existingId) await openWatch(ctx, existingId, { notice: 'This exact offer is already watched.' });
      else problem(messageOf(error));
    }
  };
}
