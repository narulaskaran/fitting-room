// Signed notifications: what is sent, retried, held and dropped. Every value is made up.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { Checker } from '../server/service/checker.js';
import { Core } from '../server/service/core.js';
import { readiness, sweep } from '../server/service/watches.js';
import { checkDestination, configure, type Post, post, privateAddress, remove, retry, rotate, Sender, sendTest, sign, status } from '../server/service/webhooks.js';
import { access, scratch, startStudio, webhook } from './studio.js';
import { lab, MINUTE } from './watching.js';

const KEY = () => Buffer.alloc(32, 7);

/** The check a receiver does, written without the sender's code. */
const verifies = (secret: string, h: Record<string, string | string[] | undefined>, body: string): boolean =>
  String(h['webhook-signature']).split(' ').includes('v1,' + createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`${h['webhook-id']}.${h['webhook-timestamp']}.${body}`).digest('base64'));

function notified(t: TestContext) {
  const studio = lab(t);
  const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const receiver = { status: 200 };
  const send: Post = async (url, headers, body) => (seen.push({ url, headers, body }), receiver.status);
  const sender = new Sender(studio.core, KEY, send);
  const secret = configure(studio.core, KEY, 'https://hooks.example.com/in');
  const sent = async () => {
    await sender.tick();
    return seen.map((s) => JSON.parse(s.body));
  };
  /** A confirmed watch whose first active check already qualifies. */
  const alerted = async () => {
    studio.store.price = '70.00';
    return studio.active({ interval_minutes: 60 });
  };
  const delivery = () => studio.alerts().at(-1).delivery;
  /** Moves the clock without running a check. */
  const later = (minutes: number) => new Sender(new Core(studio.core.db, () => studio.core.now() + minutes * MINUTE), KEY, send).tick();
  return { ...studio, seen, receiver, sender, secret, sent, alerted, delivery, later };
}

test('the documented signature verifies and an altered body does not', () => {
  const secret = 'whsec_' + Buffer.from('sample-key-for-documentation-32b').toString('base64');
  const body = '{"version":1,"id":"evt_sample","type":"webhook.test","timestamp":"2030-01-01T12:00:00.000Z","data":{}}';
  assert.equal(sign(secret, 'evt_sample', 1893499200, body), 'v1,4pcbFOIzTElD4UJquYvG0oCgJlFBGSdfmo2b7tf34Ss=');
  const headers = { 'webhook-id': 'evt_sample', 'webhook-timestamp': '1893499200', 'webhook-signature': sign(secret, 'evt_sample', 1893499200, body) };
  assert.equal(verifies(secret, headers, body), true);
  assert.equal(verifies(secret, headers, body.replace('{}', '{"a":1}')), false);
});

test('a price notice says only what is needed, and retries it unchanged until it is accepted', async (t) => {
  const { core, seen, receiver, sender, secret, alerted, delivery, later } = notified(t);
  receiver.status = 500;
  const id = await alerted();
  await sender.tick();
  await sender.tick();
  assert.equal(seen.length, 1, 'a retry waits');
  assert.deepEqual([delivery().state, delivery().attempts, delivery().last_error], ['pending', 1, 'HTTP 500']);
  const { data, ...envelope } = JSON.parse(seen[0].body);
  assert.deepEqual(Object.keys(envelope), ['version', 'id', 'type', 'timestamp']);
  assert.deepEqual(Object.keys(data), ['watch_id', 'revision', 'price_minor', 'currency', 'observed_at']);
  assert.deepEqual([data.watch_id, data.price_minor, data.revision], [id, 7000, 2]);
  assert.equal(seen[0].body.includes('Black') || seen[0].body.includes('example.com'), false);
  assert.equal(JSON.stringify(core.meta('webhook')).includes(secret.slice(6)), false, 'the secret is not stored in the clear');
  receiver.status = 204;
  await later(2);
  assert.deepEqual([seen.length, seen[1].body, seen[1].headers['webhook-id']], [2, seen[0].body, seen[0].headers['webhook-id']]);
  assert.notEqual(seen[1].headers['webhook-signature'], seen[0].headers['webhook-signature']);
  assert.equal(seen.every((s) => verifies(secret, s.headers, s.body)), true);
  assert.equal(delivery().state, 'delivered');
});

test('retries end after a day and the alert stays', async (t) => {
  const { core, store, receiver, sender, advance, alerted, delivery, seen } = notified(t);
  receiver.status = 503;
  await alerted();
  for (let i = 0; i < 40; i++) {
    await sender.tick();
    await advance(60);
  }
  assert.equal(['exhausted', 'expired'].includes(delivery().state), true);
  assert.equal(seen.length >= 7 && seen.length <= 9, true, String(seen.length));
  assert.equal(new Set(seen.map((s) => s.headers['webhook-id'])).size, 1);
  assert.equal(store.price, '70.00');
  assert.equal(core.all('SELECT * FROM svc_events').length, 1);
});

test('a price is held while it cannot be vouched for, and dropped once it is wrong', async (t) => {
  const { store, sender, advance, active, edit, alerts, sent, delivery, later } = notified(t);
  store.price = '70.00';
  const id = await active({ interval_minutes: 60 });
  store.fail = 'blocked';
  await advance(70);
  assert.equal((await sent()).length, 0, 'a failed check holds it');
  store.fail = '';
  store.price = '71.00';
  await advance(130);
  assert.equal((await sent()).length, 0, 'another price is not the one announced');
  store.price = '70.00';
  await advance(70);
  assert.equal((await sent()).length, 1);

  // Each of these makes a queued notice wrong.
  const drop = async (reason: string, change: () => unknown) => {
    store.price = '90.00';
    await advance(70);
    store.price = '70.00';
    await advance(70);
    await change();
    assert.deepEqual([delivery().state, delivery().last_error], ['cancelled', reason], reason);
  };
  await drop('above_limit', async () => {
    store.price = '90.00';
    await advance(70);
  });
  await drop('sold_out', async () => {
    store.stock = 'SoldOut';
    await advance(70);
    store.stock = 'InStock';
  });
  await drop('limit_changed', () => edit(id, { max_minor: 6000 }));
  edit(id, { max_minor: 7500 });
  await advance(70);
  await drop('watch_paused', () => edit(id, { status: 'paused' }));
  await sender.tick();
  await later(100);
  assert.equal(alerts().length > 4, true);
  assert.equal((await sent()).length, 1);
});

test('a price is not sent once its check is overdue', async (t) => {
  const { seen, alerted, later } = notified(t);
  await alerted();
  await later(90);
  assert.equal(seen.length, 0);
});

test('a gap noticed at startup waits for the first check, and is not sent if that check succeeds', async (t) => {
  const { core, store, source, sent, incidents, advance, active } = notified(t);
  await active({ interval_minutes: 60 });
  let time = core.now() + 800 * MINUTE;
  const back = new Core(core.db, () => time);
  const seen: string[] = [];
  const sender = new Sender(back, KEY, async (_u, _h, body) => (seen.push(body), 200));
  const checker = new Checker(back, source);
  checker.tick();
  await sender.tick();
  assert.equal(seen.length, 0);
  await checker.idle();
  await sender.tick();
  assert.deepEqual([seen.length, incidents()[0].delivery.state, incidents()[0].delivery.last_error], [0, 'cancelled', 'recovered']);
  // The same gap with a check that fails is told at once.
  store.fail = 'blocked';
  time += 800 * MINUTE;
  const next = new Checker(back, source);
  next.tick();
  await sender.tick();
  assert.equal(seen.length, 0);
  await next.idle();
  await sender.tick();
  assert.equal(seen.length, 1);
  const { data } = JSON.parse(seen[0]);
  assert.deepEqual(Object.keys(data), ['watch_id', 'incident_id', 'reason', 'last_verified_at']);
  await advance(0);
  assert.equal((await sent()).length, 0, 'delivered once');
});

test('a gap is still told when no check settles in time', async (t) => {
  const { core, active } = notified(t);
  await active({ interval_minutes: 60 });
  let time = core.now() + 800 * MINUTE;
  const back = new Core(core.db, () => time);
  const seen: string[] = [];
  const sender = new Sender(back, KEY, async (_u, _h, body) => (seen.push(JSON.parse(body).type), 200));
  // Opened at startup, with no check having run yet.
  sweep(back);
  await sender.tick();
  time += 5 * MINUTE;
  await sender.tick();
  assert.deepEqual(seen, ['watch.degraded']);
});

test('a notice dropped by a pause returns on a fresh failure, once and unchanged', async (t) => {
  const { core, store, receiver, seen, sender, advance, active, edit, incidents, later } = notified(t);
  const id = await active({ interval_minutes: 60 });
  receiver.status = 500;
  store.fail = 'blocked';
  for (let i = 0; i < 3; i++) await advance(300);
  await sender.tick();
  assert.equal(seen.length, 1);
  edit(id, { status: 'paused' });
  assert.equal(incidents()[0].delivery.state, 'cancelled');
  receiver.status = 200;
  edit(id, { status: 'active' });
  await sender.tick();
  assert.equal(seen.length, 1, 'resuming alone sends nothing');
  await advance(0);
  await sender.tick();
  assert.deepEqual([seen.length, seen[1].body, incidents()[0].delivery.state], [2, seen[0].body, 'delivered']);
  // Once accepted, later pauses and failures never send it again.
  edit(id, { status: 'paused' });
  edit(id, { status: 'active' });
  await advance(0);
  await later(10);
  assert.equal(seen.length, 2);
  store.fail = '';
  await advance(1500);
  await sender.tick();
  assert.equal(seen.length, 2, 'recovery sends nothing');

  // A dropped notice is not carried to a new destination, and recovery does not revive one.
  receiver.status = 500;
  store.fail = 'blocked';
  for (let i = 0; i < 3; i++) await advance(300);
  await sender.tick();
  edit(id, { status: 'paused' });
  configure(core, KEY, 'https://hooks.example.com/other');
  edit(id, { status: 'active' });
  await advance(0);
  await sender.tick();
  assert.equal(seen.length, 3);
});

test('a notice accepted while its watch was being paused is not sent again', async (t) => {
  const { core, store, advance, active, edit, incidents } = notified(t);
  const id = await active({ interval_minutes: 60 });
  store.fail = 'blocked';
  for (let i = 0; i < 3; i++) await advance(300);
  let calls = 0;
  const sender = new Sender(core, KEY, async () => {
    calls++;
    edit(id, { status: 'paused' });
    return 200;
  });
  await sender.tick();
  assert.equal(incidents()[0].delivery.state, 'delivered');
  edit(id, { status: 'active' });
  await advance(0);
  await sender.tick();
  assert.equal(calls, 1);
});

test('the pinned address is private, however it is written', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.0.9', '192.168.1.5', '100.100.1.1', '::1', 'fd12::1', '::ffff:10.0.0.1', '::ffff:c0a8:105']) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '::ffff:8.8.8.8', '::ffff:808:808', '2606:4700::1111', '169.254.169.254', '::ffff:a9fe:a9fe', 'fe80::1', '100.100.100.200', 'fd00:ec2::254', 'fd20:ce::254', '0.0.0.0', '::', 'hooks.example.com']) {
    assert.equal(privateAddress(ip), false, ip);
  }
  for (const url of ['http://8.8.8.8/in', 'http://[::ffff:8.8.8.8]/in', 'http://169.254.169.254/latest', 'https://8.8.8.8/in']) {
    assert.throws(() => checkDestination(url, url), { code: 'invalid_input' }, url);
    process.env.FITTING_ROOM_WEBHOOK_PRIVATE_URL = url;
    try {
      await assert.rejects(post(url, {}, '{}'), url);
    } finally {
      delete process.env.FITTING_ROOM_WEBHOOK_PRIVATE_URL;
    }
  }
});

test('a new destination hears nothing old, and off means off', async (t) => {
  const { core, store, receiver, seen, sender, alerted, sent, alerts, later } = notified(t);
  receiver.status = 500;
  await alerted();
  await sender.tick();
  const secret = configure(core, KEY, 'https://hooks.example.com/other');
  receiver.status = 200;
  await later(10);
  assert.equal(seen.length, 1);
  const id = sendTest(core);
  assert.equal((await sent()).length, 2);
  assert.deepEqual([seen[1].url, JSON.parse(seen[1].body).type, JSON.parse(seen[1].body).data], ['https://hooks.example.com/other', 'webhook.test', {}]);
  assert.equal(verifies(secret, seen[1].headers, seen[1].body), true);
  assert.deepEqual(status(core).recent.map((r) => [r.event_id, r.state]), [[id, 'delivered']]);
  assert.equal(alerts().some((a: any) => a.id === id), false, 'a test is not an alert');
  remove(core);
  assert.deepEqual(status(core), { url: null, recent: [], outstanding: [], last_attempt: null });
  assert.throws(() => sendTest(core), { code: 'not_configured' });
  assert.equal(store.price, '70.00');
});

test('destinations are public https, except the one pinned private address', async () => {
  for (const url of ['http://hooks.example.com/', 'https://user:pw@hooks.example.com/', 'ftp://hooks.example.com/', 'https://127.0.0.1/', 'https://[::1]/', 'https://10.0.0.1/', 'nonsense']) {
    assert.throws(() => checkDestination(url, undefined), { code: 'invalid_input' }, url);
  }
  const pinned = 'http://receiver.internal:9000/in';
  assert.equal(checkDestination(pinned, pinned).private, true);
  assert.throws(() => checkDestination('http://receiver.internal:9000/other', pinned), { code: 'invalid_input' });
  await assert.rejects(post('https://169.254.169.254/latest', {}, '{}'));
});

test('the owner sets a destination by command and the running studio delivers to it', async (t) => {
  const got: Array<{ headers: Record<string, any>; body: string }> = [];
  const receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      got.push({ headers: req.headers, body });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((done) => receiver.listen(0, '127.0.0.1', done));
  t.after(() => receiver.close());
  const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/in`;
  const env = { FITTING_ROOM_WEBHOOK_PRIVATE_URL: url };
  const dir = scratch(t);
  await startStudio(t, dir, true, env);
  assert.match(webhook(dir, ['set', url], { env }).text, /shared list/);
  assert.equal(access(dir, 'on').status, 0);
  assert.equal(webhook(dir, ['set', url]).status, 1, 'plain http is refused unless pinned');
  const set = webhook(dir, ['set', url], { env });
  assert.equal(set.status, 0, set.text);
  const secret = set.text.match(/whsec_\S+/)![0];
  assert.match(webhook(dir, ['test'], { env }).text, /queued/);
  for (let i = 0; i < 150 && !got.length; i++) await new Promise((done) => setTimeout(done, 100));
  assert.equal(verifies(secret, got[0].headers, got[0].body), true);
  let report = '';
  for (let i = 0; i < 50 && !/delivered/.test(report); i++) report = webhook(dir, ['status'], { env }).text;
  assert.match(report, /delivered/);
  assert.equal(report.includes(secret), false);
  assert.match(webhook(dir, ['rotate'], { env }).text, /whsec_/);
  assert.match(webhook(dir, ['status'], { env }).text, /previous secret also signs/);
  assert.match(webhook(dir, ['retry', 'evt_missing'], { env }).text, /No delivery with that ID/);
  assert.equal(webhook(dir, ['retry'], { env }).status, 1);
  // A lost or different key changes nothing, and no key is made in its place.
  const keyFile = join(dir, 'webhook.key');
  const saved = readFileSync(keyFile, 'utf8');
  const stored = () => {
    const db = new DatabaseSync(join(dir, 'studio.db'), { readOnly: true });
    try {
      return db.prepare("SELECT value FROM svc_meta WHERE key='webhook'").get()!.value;
    } finally {
      db.close();
    }
  };
  const before = stored();
  rmSync(keyFile);
  for (const extra of [{}, { FITTING_ROOM_WEBHOOK_KEY: Buffer.alloc(32, 9).toString('base64') }] as Array<Record<string, string>>) {
    const refused = webhook(dir, ['rotate'], { env: { ...env, ...extra } });
    assert.deepEqual([refused.status, /nothing was changed/.test(refused.text), /whsec_/.test(refused.text)], [1, true, false], refused.text);
  }
  assert.deepEqual([stored(), existsSync(keyFile)], [before, false]);
  writeFileSync(keyFile, saved, { mode: 0o600 });
  assert.match(webhook(dir, ['rotate'], { env }).text, /whsec_/);
  assert.match(webhook(dir, ['off'], { env }).text, /off/);
});

test('a rotated secret signs alongside the old one for a day, and the queue survives', async (t) => {
  const { core, seen, receiver, secret, alerted, later, delivery } = notified(t);
  receiver.status = 500;
  await alerted();
  await later(0);
  const next = rotate(core, KEY).secret;
  await later(2);
  assert.equal(seen.length, 2);
  assert.deepEqual([verifies(secret, seen[1].headers, seen[1].body), verifies(next, seen[1].headers, seen[1].body), seen[1].body], [true, true, seen[0].body]);
  assert.equal(status(core).previous_until !== undefined, true);
  assert.equal(delivery().attempts, 2);
  const tomorrow = new Core(core.db, () => core.now() + 25 * 60 * MINUTE);
  sendTest(tomorrow);
  receiver.status = 200;
  await new Sender(tomorrow, KEY, async (url, headers, body) => (seen.push({ url, headers, body }), 200)).tick();
  const last = seen.at(-1)!;
  assert.deepEqual([verifies(secret, last.headers, last.body), verifies(next, last.headers, last.body)], [false, true]);
  assert.equal(status(tomorrow).previous_until, undefined);
});

test('a delivery that ran out of time can be sent again only while it is true', async (t) => {
  const { core, store, receiver, seen, sender, advance, alerted, alerts, edit, delivery } = notified(t);
  receiver.status = 503;
  const watch = await alerted();
  const id = () => alerts().at(-1).id as string;
  const health = () => (({ delivery, last_delivery }) => [delivery, last_delivery])(readiness(core, true));
  assert.deepEqual(health(), ['clear', null], 'nothing has failed yet');
  await sender.tick();
  assert.deepEqual(health(), ['outstanding', 'failed']);
  assert.throws(() => retry(core, id()), { code: 'not_retryable' });
  const runOut = async () => {
    for (let i = 0; i < 30; i++) {
      await advance(60);
      await sender.tick();
    }
    assert.equal(['exhausted', 'expired'].includes(delivery().state), true, delivery().state);
  };
  await runOut();
  receiver.status = 200;
  retry(core, id());
  assert.deepEqual(health(), ['outstanding', 'failed'], 'queued again is not delivered');
  // Newer messages getting through show the connection works without hiding the one still owed.
  for (let i = 0; i < 12; i++) {
    core.run("UPDATE svc_deliveries SET next_at=? WHERE event_id=?", core.now() + 3_600_000, id());
    sendTest(core);
    await sender.tick();
  }
  assert.deepEqual(health(), ['outstanding', 'accepted']);
  assert.deepEqual([status(core).recent.some((r) => r.event_id === id()), status(core).outstanding.map((r) => r.event_id)], [false, [id()]]);
  core.run("UPDATE svc_deliveries SET next_at=? WHERE event_id=?", core.now(), id());
  let during: unknown[] = [];
  await new Sender(core, KEY, async (_u, headers, body) => {
    during = health();
    seen.push({ url: '', headers, body });
    return 200;
  }).tick();
  assert.equal(during[0], 'outstanding', 'still owed while it is being sent');
  assert.deepEqual([delivery().state, new Set(seen.filter((s) => JSON.parse(s.body).type !== 'webhook.test').map((s) => s.headers['webhook-id'])).size, health()], ['delivered', 1, ['clear', 'accepted']]);

  store.price = '60.00';
  receiver.status = 503;
  await advance(60);
  await sender.tick();
  await runOut();
  edit(watch, { status: 'paused' });
  assert.throws(() => retry(core, id()), { code: 'no_longer_true' });
  edit(watch, { status: 'active' });
  const later = new Core(core.db, () => core.now() + 8 * 24 * 60 * MINUTE);
  assert.throws(() => retry(later, id()), { code: 'too_old' });
  store.price = '90.00';
  await advance(60);
  assert.throws(() => retry(core, id()), { code: 'no_longer_true' });
  assert.throws(() => retry(core, 'evt_missing'), { code: 'not_found' });
  configure(core, KEY, 'https://hooks.example.com/other');
  assert.throws(() => retry(core, id()), { code: 'not_found' }, 'nothing old goes to a new destination');
});

test('the example receiver verifies, stores once and refuses the rest', async (t) => {
  const dir = scratch(t);
  const secret = 'whsec_' + Buffer.alloc(32, 3).toString('base64');
  // A studio on the real clock, so the receiver can judge its timestamps.
  const real = new Core(notified(t).core.db);
  const theirs = configure(real, KEY, 'https://hooks.example.com/in');
  const child = spawn(process.execPath, [resolve('examples/receiver.mjs')], { env: { PATH: process.env.PATH, PORT: '0', INBOX: join(dir, 'inbox.db'), WEBHOOK_SECRET: `${secret} ${theirs}` }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  for (let i = 0; i < 100 && !out.includes('Listening'); i++) await new Promise((done) => setTimeout(done, 50));
  const url = out.match(/http:\/\/\S+/)![0];
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ version: 1, id: 'evt_one', type: 'webhook.test', timestamp: new Date().toISOString(), data: {} });
  const deliver = async (text = body, { id = 'evt_one', at = now, key = secret, signed = text } = {}) =>
    (await fetch(url, { method: 'POST', body: text, headers: { 'webhook-id': id, 'webhook-timestamp': String(at), 'webhook-signature': 'v1,AAAA ' + sign(key, id, at, signed) } })).status;
  assert.deepEqual([await deliver(), await deliver()], [204, 204]);
  assert.equal(await deliver(body, { signed: body + ' ' }), 401, 'an altered body');
  assert.equal(await deliver(body, { at: now - 600 }), 401, 'a stale timestamp');
  assert.equal(await deliver(body, { key: 'whsec_' + Buffer.alloc(32, 4).toString('base64') }), 401);
  assert.equal(await deliver(body, { id: 'evt_two' }), 400, 'the header and body must agree');
  assert.equal(await deliver('x'.repeat(20_000)), 413);
  const inbox = new DatabaseSync(join(dir, 'inbox.db'));
  t.after(() => inbox.close());
  assert.deepEqual(inbox.prepare('SELECT id FROM inbox').all().map((r) => r.id), ['evt_one']);
  assert.equal(out.match(/Test received/g)!.length, 1);
  // What the studio's own sender puts on the wire is accepted as it is.
  sendTest(real);
  let answered = 0;
  await new Sender(real, KEY, async (_url, headers, sent) => (answered = (await fetch(url, { method: 'POST', headers, body: sent })).status)).tick();
  assert.equal(answered, 204);
  assert.equal(inbox.prepare('SELECT COUNT(*) n FROM inbox').get()!.n, 2);
});

test('the example receiver finishes after a restart what it had only stored, in a private place', async (t) => {
  const home = scratch(t);
  const secret = 'whsec_' + Buffer.alloc(32, 3).toString('base64');
  const start = async () => {
    const child = spawn(process.execPath, [resolve('examples/receiver.mjs')], { env: { PATH: process.env.PATH, HOME: home, PORT: '0', WEBHOOK_SECRET: secret }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    for (let i = 0; i < 100 && !out.includes('Listening'); i++) await new Promise((done) => setTimeout(done, 50));
    const stop = async () => {
      child.kill();
      await new Promise((done) => child.once('exit', done));
    };
    return { out: () => out, stop };
  };
  await (await start()).stop();
  const folder = join(home, '.local', 'share', 'fitting-room-receiver');
  const file = join(folder, 'inbox.db');
  assert.deepEqual([statSync(folder).mode & 0o777, statSync(file).mode & 0o777], [0o700, 0o600]);
  // Stored, then stopped before it could be delivered.
  const inbox = new DatabaseSync(file);
  t.after(() => inbox.close());
  inbox.prepare('INSERT INTO inbox (id,received,body) VALUES (?,?,?)').run('evt_left', Date.now(), JSON.stringify({ version: 1, id: 'evt_left', type: 'webhook.test', data: {} }));
  const again = await start();
  t.after(again.stop);
  for (let i = 0; i < 100 && !again.out().includes('evt_left'); i++) await new Promise((done) => setTimeout(done, 50));
  assert.match(again.out(), /Test received\. \(evt_left\)/);
  assert.equal(inbox.prepare('SELECT handled FROM inbox').get()!.handled !== null, true);
});
