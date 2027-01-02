// Price watches end to end with a fake clock and made-up store pages.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { Checker } from '../server/service/checker.js';
import { startList } from '../server/service/access.js';
import { type Call, Core, type Row } from '../server/service/core.js';
import { findOffer, type Target, UnknownOffer } from '../server/service/offers.js';
import { execute } from '../server/service/operations.js';
import { claimDue, readiness, settle } from '../server/service/watches.js';
import { group, page, URL_, variant } from './pages.js';
import { access, scratch, startStudio } from './studio.js';

const MINUTE = 60_000;
let keys = 0;

function lab(t: TestContext) {
  const db = new DatabaseSync(join(scratch(t), 'studio.db'));
  t.after(() => db.close());
  let time = Date.UTC(2030, 0, 1);
  const core = new Core(db, () => time);
  startList(core, () => []);
  const store = { price: '80.00', stock: 'InStock', fail: '', requests: 0 };
  const source = async (target: Target) => {
    store.requests++;
    if (store.fail) throw new UnknownOffer(store.fail as 'blocked');
    return findOffer(page(group([variant('11', 'Black', 'M', store.price, store.stock, store.price ? {} : { price: null }), variant('13', 'White', 'M', '1.00')])), URL_, target);
  };
  let checker = new Checker(core, source);
  const call = (extra: Partial<Call> = {}): Call => ({ client: 'agent-a', source: 'http', requestId: 'k' + ++keys, ...extra });
  const run = (name: string, args: Row = {}, extra: Partial<Call> = {}) => execute(core, name, call(extra), args) as any;
  const item = run('create_item', { name: 'Plain Tee', url: URL_, options: { Color: 'Black', Size: 'M' } }).id as string;
  const create = (extra: Row = {}) => run('create_watch', { item_id: item, item_revision: run('get_item', { id: item }).revision, currency: 'USD', max_minor: 7500, ...extra });
  const advance = async (minutes: number) => {
    time += minutes * MINUTE;
    checker.tick();
    await checker.idle();
  };
  const watch = (id: string) => run('get_watch', { id });
  const edit = (id: string, args: Row) => run('update_watch', { id, ...args }, { expectedRevision: watch(id).revision });
  /** A confirmed watch that has already run its first active check. */
  const active = async (extra: Row = {}) => {
    const { id } = create(extra);
    await advance(0);
    edit(id, { confirm: { product_id: 'g1', variant_id: '11' } });
    await advance(0);
    return id as string;
  };
  const events = (type: string, after = 0) => (run('list_alerts', { after }).alerts as any[]).filter((a) => a.type === type);
  const alerts = (after = 0) => events('price.qualified', after);
  const incidents = () => events('watch.degraded');
  return { core, store, run, item, create, advance, watch, edit, active, alerts, incidents, source, restart: () => (checker = new Checker(new Core(db, () => time), source)) };
}

test('nothing is requested without a watch, and nothing alerts before the variant is confirmed', async (t) => {
  const { store, create, advance, watch, edit, alerts } = lab(t);
  await advance(1000);
  assert.equal(store.requests, 0);
  store.price = '50.00';
  const { id, job_id } = create();
  assert.match(job_id, /^job_/);
  await advance(0);
  assert.deepEqual([watch(id).status, watch(id).health, watch(id).discovered.variant_id], ['pending', 'needs_confirmation', '11']);
  assert.equal(alerts().length, 0);
  assert.throws(() => edit(id, { confirm: { product_id: 'g1', variant_id: '13' } }), { code: 'discovery_changed' });
  edit(id, { confirm: { product_id: 'g1', variant_id: '11' } });
  await advance(0);
  assert.deepEqual([watch(id).status, watch(id).health, watch(id).target.variant_id], ['active', 'ok', '11']);
  assert.equal(alerts().length, 1, 'the first active check already qualifies');
});

test('a supplied product id with complete options starts without a confirmation', async (t) => {
  const { create, advance, watch } = lab(t);
  const { id } = create({ product_id: 'g1' });
  await advance(0);
  assert.deepEqual([watch(id).status, watch(id).revision], ['active', 2]);
});

test('a cheaper sibling never alerts, and only a lower price or a new period alerts again', async (t) => {
  const { store, advance, active, watch, alerts, restart } = lab(t);
  const id = await active();
  assert.equal(alerts().length, 0, 'the white one costs 1.00 and does not count');
  const at = async (price: string, stock = 'InStock') => {
    Object.assign(store, { price, stock });
    await advance(400);
    return alerts().length;
  };
  assert.equal(await at('75.01'), 0);
  assert.equal(await at('75.00'), 1);
  assert.equal(await at('75.00'), 1);
  assert.equal(await at('70.00'), 2);
  assert.equal(await at('74.00'), 2, 'higher than the alerted price is not news');
  restart();
  assert.equal(await at('70.00'), 2, 'a restart remembers');
  store.fail = 'blocked';
  assert.equal(await at('60.00'), 2);
  assert.equal(watch(id).last_verified.price_minor, 7000, 'unknown keeps the last proof');
  store.fail = '';
  assert.equal(await at('70.00'), 2, 'an unknown does not end the period');
  assert.equal(await at('70.00', 'OutOfStock'), 2);
  assert.equal(alerts().filter((a) => a.current).length, 0);
  assert.equal(await at('70.00'), 3);
  assert.equal(await at('90.00'), 3);
  assert.equal(await at('70.00'), 4);
  assert.deepEqual(alerts(alerts()[2].sequence).map((a) => [a.data.price_minor, a.current]), [[7000, true]]);
});

test('frequency, limit, pause and resume are revision checked and keep what was already alerted', async (t) => {
  const { store, run, advance, active, watch, edit, alerts } = lab(t);
  store.price = '70.00';
  const id = await active({ interval_minutes: 60 });
  assert.equal(alerts().length, 1);
  assert.throws(() => run('update_watch', { id, interval_minutes: 30 }, { expectedRevision: 1 }), { code: 'revision_conflict' });
  assert.throws(() => edit(id, { interval_minutes: 5 }), (e: any) => e.code === 'invalid_input' && /15 to 43200/.test(e.message));
  const before = Date.parse(watch(id).last_attempt_at);
  edit(id, { interval_minutes: 720 });
  assert.equal(Date.parse(watch(id).next_check_at), before + 720 * MINUTE);
  let requests = store.requests;
  await advance(100);
  assert.equal(store.requests, requests);
  edit(id, { status: 'paused' });
  await advance(5000);
  assert.deepEqual([store.requests, watch(id).health, watch(id).next_check_at], [requests, 'paused', null]);
  edit(id, { status: 'active' });
  assert.equal(watch(id).health, 'ok', 'paused time is not staleness');
  await advance(0);
  assert.equal(alerts().length, 1, 'resuming does not repeat an alert');
  edit(id, { max_minor: 6000 });
  assert.equal(alerts()[0].current, false);
  await advance(0);
  edit(id, { max_minor: 7500 });
  await advance(0);
  assert.equal(alerts().length, 2, 'a changed limit needs a fresh check, then alerts for a new period');
  edit(id, { status: 'retired' });
  assert.equal(run('list_watches').watches.length, 0);
  assert.throws(() => edit(id, { status: 'active' }), { code: 'watch_retired' });
});

test('checks by hand are limited and overlapping requests share one job', async (t) => {
  const { run, advance, active, store } = lab(t);
  const id = await active();
  assert.throws(() => run('check_watch', { id }), { code: 'checked_recently' });
  await advance(2);
  const first = run('check_watch', { id }).job_id;
  assert.equal(run('check_watch', { id }).job_id, first);
  const requests = store.requests;
  await advance(0);
  assert.equal(store.requests, requests + 1);
});

test('late, dead and repeated failures are handled', async (t) => {
  const { core, store, advance, active, watch, edit, run, alerts, restart, source } = lab(t);
  const id = await active();
  store.price = '50.00';
  // A result that arrives after the watch was paused is thrown away.
  await advance(1);
  run('check_watch', { id });
  const [late] = claimDue(core, new Set(), 1);
  const offer = await source(late.watch.data.target);
  edit(id, { status: 'paused' });
  assert.equal(settle(core, late, { offer }), 'discarded');
  assert.equal(alerts().length, 0);
  // A worker that dies mid-check is counted and the watch runs again.
  edit(id, { status: 'active' });
  assert.equal(claimDue(core, new Set(), 1).length, 1);
  restart();
  await advance(3);
  assert.deepEqual([watch(id).health, alerts().length], ['ok', 1]);
  assert.equal(watch(id).attempts.some((a: any) => a.reason === 'interrupted'), true);

  store.fail = 'blocked';
  await advance(400);
  assert.deepEqual([watch(id).health, watch(id).consecutive_failures, watch(id).failure.reason], ['failing', 1, 'blocked']);
  await advance(400);
  await advance(900);
  assert.equal(watch(id).health, 'needs_attention');
  store.fail = '';
  await advance(1500);
  assert.deepEqual([watch(id).health, watch(id).failure], ['ok', null]);
});

test('unclear stock neither alerts nor ends a period', async (t) => {
  const { store, advance, active, watch, alerts } = lab(t);
  store.price = '70.00';
  const id = await active();
  for (const stock of ['OnlineOnly', 'InStoreOnly', 'PreOrder']) {
    store.stock = stock;
    await advance(1500);
    assert.deepEqual([watch(id).failure.reason, alerts().length, alerts()[0].current], ['stock_missing', 1, true], stock);
  }
  store.stock = 'InStock';
  await advance(1500);
  assert.equal(alerts().length, 1);
});

test('a store that asks for fewer requests is left alone, however the check is asked for', async (t) => {
  const { core, store, run, advance, active, watch, edit } = lab(t);
  const id = await active({ interval_minutes: 15 });
  const checker = new Checker(core, async () => {
    store.requests++;
    throw new UnknownOffer('rate_limited', { retryAfter: 300 * MINUTE });
  });
  await advance(2);
  run('check_watch', { id });
  checker.tick();
  await checker.idle();
  const requests = store.requests;
  const until = core.now() + 300 * MINUTE;
  assert.equal(Date.parse(watch(id).next_check_at) >= until, true);
  await advance(2);
  assert.throws(() => run('check_watch', { id }), { code: 'store_asked_to_wait' });
  // Edits that queue a check at once still wait, across a restart too.
  edit(id, { max_minor: 6000 });
  edit(id, { status: 'paused' });
  edit(id, { status: 'active' });
  await advance(100);
  assert.deepEqual([store.requests, Date.parse(watch(id).next_check_at)], [requests, until]);
  await advance(200);
  assert.equal(store.requests, requests + 1);
});

test('a claim that cannot be saved leaves no store blocked', async (t) => {
  const { core, create } = lab(t);
  create();
  core.db.exec("CREATE TRIGGER broken BEFORE UPDATE ON svc_attempts BEGIN SELECT RAISE(ABORT, 'broken'); END");
  const busy = new Set<string>();
  assert.throws(() => claimDue(core, busy, 1), /broken/);
  assert.equal(busy.size, 0);
  core.db.exec('DROP TRIGGER broken');
  assert.equal(claimDue(core, busy, 1).length, 1);
  assert.deepEqual([...busy], ['shop.example.com']);
});

test('trouble opens one incident, and one verified check closes it', async (t) => {
  const { core, store, advance, active, watch, edit, incidents } = lab(t);
  const id = await active();
  store.fail = 'blocked';
  await advance(400);
  assert.equal(incidents().length, 0, 'one failure inside two intervals is not yet an incident');
  await advance(400);
  assert.equal(incidents().length, 1, 'two intervals without a verified check are');
  await advance(900);
  await advance(1500);
  await advance(1500);
  assert.deepEqual(incidents().map((a) => [a.current, a.data.reason]), [[true, 'blocked']]);
  // Changing the limit, pausing and resuming neither close it nor open another.
  edit(id, { max_minor: 7000 });
  edit(id, { status: 'paused' });
  assert.equal(readiness(core, true).status, 'idle');
  edit(id, { status: 'active' });
  await advance(0);
  assert.deepEqual([incidents().length, incidents()[0].current, watch(id).health], [1, true, 'needs_attention']);
  store.fail = '';
  await advance(1500);
  assert.deepEqual([incidents()[0].current, incidents()[0].ended_reason, watch(id).health], [false, 'recovered', 'ok']);
  store.fail = 'not_found';
  for (let i = 0; i < 3; i++) await advance(1500);
  assert.equal(incidents().length, 2);
  edit(id, { status: 'retired' });
  assert.equal(incidents()[1].current, false);
});

test('a watch nobody checked is reported, and readiness never vouches for a stopped checker', async (t) => {
  const { core, advance, active, incidents, source } = lab(t);
  assert.deepEqual(readiness(core, true), { status: 'idle', heartbeat_at: null, watches: 0, needs_attention: 0 });
  await active();
  assert.deepEqual([readiness(core, true).status, readiness(core, false).status], ['ok', 'off']);
  let later = core.now() + 6 * MINUTE;
  const quiet = new Core(core.db, () => later);
  assert.equal(readiness(quiet, true).status, 'stale', 'no heartbeat for five minutes');
  later = core.now() + 800 * MINUTE;
  assert.deepEqual([readiness(quiet, true).status, readiness(quiet, true).needs_attention], ['stale', 1]);
  // The server comes back: the gap is reported once, then the check clears it.
  const back = new Checker(quiet, source);
  back.tick();
  back.tick();
  await back.idle();
  assert.deepEqual(incidents().map((a) => [a.data.reason, a.ended_reason]), [['overdue', 'recovered']]);
  assert.deepEqual([readiness(quiet, true).status, readiness(quiet, true).needs_attention], ['ok', 0]);
  await advance(0);
});

test('an incident dates the last verification, not the last price', async (t) => {
  const { store, advance, active, watch, incidents } = lab(t);
  const id = await active();
  const priced = watch(id).last_verified.at;
  Object.assign(store, { price: '', stock: 'SoldOut' });
  await advance(400);
  const soldOut = watch(id).last_verified.stock_at;
  assert.notEqual(soldOut, priced);
  store.fail = 'blocked';
  for (let i = 0; i < 3; i++) await advance(1500);
  assert.equal(incidents()[0].data.last_verified_at, soldOut);
});

test('a first watch is not called stale before the checker has had its turn', (t) => {
  const { core, create } = lab(t);
  create();
  const at = (minutes: number) => readiness(new Core(core.db, () => core.now() + minutes * MINUTE), true);
  assert.deepEqual([readiness(core, true).status, readiness(core, true).heartbeat_at, at(5).status, at(6).status], ['ok', null, 'ok', 'stale']);
});

test('the health probe answers with agent access off and is absent from the demo', async (t) => {
  const studio = await startStudio(t, scratch(t));
  const reply = await studio.send('GET', '/api/v1/health');
  assert.deepEqual([reply.status, reply.json], [200, { status: 'idle', heartbeat_at: null, watches: 0, needs_attention: 0 }]);
  assert.equal((await studio.send('GET', '/api/v1/health', { Origin: 'https://example.com' })).status, 403);
  assert.equal((await studio.send('POST', '/api/v1/health')).status, 405);
  assert.equal((await studio.send('GET', '/api/v1/items')).status, 403);
  const demo = await startStudio(t, scratch(t), false);
  assert.equal((await demo.send('GET', '/api/v1/health')).status, 404);
});

test('a stopped checker cannot look healthy', async (t) => {
  const { core, active, watch } = lab(t);
  const id = await active();
  const later = new Core(core.db, () => core.now() + 800 * MINUTE);
  assert.equal((execute(later, 'get_watch', { client: 'a', source: 'http' }, { id }) as any).health, 'needs_attention');
  assert.equal(watch(id).health, 'ok');
});

test('changing an item pauses its watches, and agents must have read them', async (t) => {
  const { run, item, create, advance, active, watch, edit } = lab(t);
  const id = await active();
  assert.throws(() => create(), { code: 'duplicate_watch' });
  const update = (args: Row, extra: Partial<Call> = {}) => run('update_item', { id: item, ...args }, { expectedRevision: run('get_item', { id: item }).revision, ...extra });
  update({ owned: true, wanted: false });
  assert.equal(watch(id).status, 'active', 'acquiring keeps the watch unless asked');
  assert.throws(() => update({ pause_watches: true }), { code: 'watch_revisions_required' });
  assert.throws(() => update({ pause_watches: true, watch_revisions: { [id]: 1 } }), { code: 'revision_conflict' });
  update({ pause_watches: true, watch_revisions: { [id]: watch(id).revision } });
  assert.deepEqual([watch(id).status, watch(id).paused_reason], ['paused', 'requested']);
  edit(id, { status: 'active' });
  await advance(0);
  update({ options: { Color: 'Black', Size: 'L' }, watch_revisions: { [id]: watch(id).revision } });
  assert.equal(watch(id).paused_reason, 'item_changed');
  assert.throws(() => edit(id, { status: 'active' }), { code: 'item_mismatch' });
  update({ options: { Color: 'Black', Size: 'M' } });
  edit(id, { status: 'active' });
  // The studio is held to the same rule, and an agent's edit in between makes its answer stale.
  const studio = { source: 'studio', client: 'studio' } as const;
  let seen: Record<string, number> = {};
  assert.throws(() => update({ archived: true }, studio), (e: any) => {
    seen = e.details.watches;
    assert.deepEqual(e.details.affected, [{ id, options: { Color: 'Black', Size: 'M' }, currency: 'USD', max_minor: 7500 }]);
    return e.code === 'watch_revisions_required';
  });
  edit(id, { max_minor: 7000 });
  assert.throws(() => update({ archived: true, watch_revisions: seen }, studio), { code: 'revision_conflict' });
  assert.deepEqual([watch(id).status, run('get_item', { id: item }).archived], ['active', false], 'a refused change saves nothing');
  update({ archived: true, watch_revisions: { [id]: watch(id).revision } }, studio);
  assert.equal(watch(id).paused_reason, 'item_archived');
  update({ archived: false });
  assert.equal(watch(id).status, 'paused');
});

test('the server runs checks itself and refuses private addresses', async (t) => {
  const dir = scratch(t);
  const studio = await startStudio(t, dir);
  assert.equal(access(dir, 'on').status, 0);
  const post = (path: string, body: object) => studio.send('POST', '/api/v1' + path, { 'Content-Type': 'application/json', 'X-Client-Id': 'a', 'Idempotency-Key': 'w' + ++keys }, JSON.stringify(body));
  const item = (await post('/items', { name: 'Plain Tee', url: 'http://127.0.0.1/p/tee' })).json;
  const made = await post('/watches', { item_id: item.id, item_revision: 1, currency: 'USD', max_minor: 100 });
  assert.equal(made.status, 201);
  let watch: any;
  for (let i = 0; i < 100 && !watch?.failure; i++) {
    await new Promise((done) => setTimeout(done, 100));
    watch = (await studio.send('GET', '/api/v1/watches/' + made.json.id)).json;
  }
  assert.equal(watch.failure.reason, 'unreachable');
  assert.deepEqual((await studio.send('GET', '/api/v1/alerts')).json, { alerts: [], last_sequence: 0 });
  assert.equal((await studio.send('GET', '/api/studio/watches', { 'X-Studio': '1' })).status, 404, 'the studio pages have no watch controls yet');
});
