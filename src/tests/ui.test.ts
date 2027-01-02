// The list in a real browser, against the real server. Every value is made up.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { configure } from '../server/service/webhooks.js';
import { openBrowser } from './browser.js';
import { URL_ } from './pages.js';
import { lab, MINUTE } from './watching.js';
import { access, scratch, startStudio } from './studio.js';

const chromium = process.env.FITTING_ROOM_CHROMIUM;
const skip = chromium ? false : 'set FITTING_ROOM_CHROMIUM to run';

// Holds or loses the reply to the next change, after the studio has already handled it.
const network = `(() => {
  const real = window.fetch;
  window.net = { next: null, sent: [], release: null, down: false };
  window.fetch = async (url, options) => {
    if (net.down && String(url) === '/api/studio/list') throw new TypeError('offline');
    const change = String(url).startsWith('/api/studio/items') && options?.method && options.method !== 'GET';
    if (!change) return real(url, options);
    net.sent.push({ key: options.headers['Idempotency-Key'], body: options.body });
    const mode = net.next;
    net.next = null;
    const reply = await real(url, options);
    if (mode === 'lose') throw new TypeError('lost');
    if (mode === 'hold') await new Promise((done) => (net.release = done));
    return reply;
  };
})()`;

test('slow and lost replies neither lose edits nor save twice', { skip, timeout: 90_000 }, async (t) => {
  const dir = scratch(t);
  const studio = await startStudio(t, dir);
  assert.equal(access(dir, 'on').status, 0);
  const agent = async (method: string, path: string, body?: object) => {
    const headers = { 'Content-Type': 'application/json', 'X-Client-Id': 'agent-a', 'Idempotency-Key': 'k' + Math.random().toString(36).slice(2) };
    return (await studio.send(method, '/api/v1' + path, headers, body && JSON.stringify(body))).json;
  };
  const odd = { 'Fit: cut': 'Slim', Finish: 'line one\nline two', 'Two  spaces': 'a: b' };
  await agent('POST', '/items', { name: 'Odd\nTee', brand: 'Sample Co', options: odd, note: 'first\n\nsecond' });
  const items = async () => (await agent('GET', '/items?limit=100')).items as any[];

  const page = await openBrowser(t, chromium!);
  await page.go(`http://127.0.0.1:${studio.port}/`);
  await page.until('!!document.querySelector("#aistatus")?.textContent');
  await page.js(network);
  const openList = async () => {
    await page.click('#shortlist');
    await page.click('[data-view="list"]');
    await page.has('#listsearch');
  };

  // Liking a piece leaves its awkward names, options and note exactly as they were.
  await openList();
  await page.click('[data-edit]');
  await page.click('[data-flag="liked"]');
  await page.click('#itemform button.primary');
  await page.see('Saved to your list').catch(() => {});
  await page.has('#listsearch');
  let [tee] = await items();
  assert.deepEqual([tee.liked, tee.name, tee.options, tee.note, tee.revision], [true, 'Odd\nTee', odd, 'first\n\nsecond', 2]);

  // A repeated option name blocks both saving and archiving, and the typing is kept.
  await page.click('[data-edit]');
  await page.click('#addoption');
  await page.type('[data-row="3"][data-part="name"]', 'fit:  CUT');
  await page.type('[data-row="3"][data-part="value"]', 'Loose');
  await page.click('#itemform button.primary');
  await page.see('is listed twice');
  await page.click('#archive');
  await page.see('is listed twice');
  assert.equal(await page.js('document.querySelector(\'[data-row="3"][data-part="value"]\').value'), 'Loose');
  assert.deepEqual((await items()).map((i) => [i.revision, i.archived]), [[2, false]]);
  await page.click('[data-remove="3"]');

  // A change made elsewhere meanwhile is kept, and so is what was typed here.
  await page.type('[data-field="size_hint"]', 'M or L');
  const theirs = await studio.send('PATCH', '/api/v1/items/' + tee.id, { 'Content-Type': 'application/json', 'X-Client-Id': 'agent-a', 'Idempotency-Key': 'theirs', 'If-Match': '"2"' }, '{"wanted":true}');
  assert.equal(theirs.status, 200);
  await page.click('#itemform button.primary');
  await page.see('changed elsewhere');
  assert.deepEqual(await page.js('[document.querySelector(\'[data-field="size_hint"]\').value, document.querySelector(\'[data-flag="wanted"]\').checked]'), ['M or L', true]);

  // While a save is slow the editor is shut, and its answer does not pull the person back.
  await page.type('[data-field="brand"]', 'Other Co');
  await page.js('net.next = "hold"');
  await page.click('#itemform button.primary');
  await page.until('!!net.release');
  assert.deepEqual(await page.js('[document.querySelector("#itemform fieldset").disabled, document.querySelector("#backlist").disabled, document.querySelector("#archive").disabled]'), [true, true, true]);
  await page.click('#dismiss');
  await page.click('#profile');
  const elsewhere = await page.js<string>('document.querySelector("#title").textContent');
  await page.js('net.release()');
  await sleep(500);
  assert.equal(await page.js('document.querySelector("#title").textContent'), elsewhere);
  await page.click('#dismiss');
  assert.equal((await items())[0].brand, 'Other Co');

  // The override is repeated exactly after its reply is lost, so only one extra piece exists.
  await openList();
  await page.click('#addname');
  await page.type('[data-field="name"]', 'Dup Coat');
  await page.click('#itemform button.primary');
  await page.see('Dup Coat');
  await page.has('#addname');
  await page.click('#addname');
  await page.type('[data-field="name"]', 'Dup Coat');
  await page.click('#itemform button.primary');
  await page.has('#anyway');
  await page.js('net.sent.length = 0, net.next = "lose"');
  await page.click('#anyway');
  await page.see('Your changes are still here');
  await page.click('#itemform button.primary');
  await page.has('#addname');
  const sent = await page.js<Array<{ key: string; body: string }>>('net.sent');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);
  assert.match(sent[0].body, /allow_duplicate/);
  assert.equal((await items()).filter((i) => i.name === 'Dup Coat').length, 2);
  assert.deepEqual(page.errors, []);
});

test('an unanswered list check shows a warning, not an old wishlist', { skip, timeout: 60_000 }, async (t) => {
  const dir = scratch(t);
  const studio = await startStudio(t, dir);
  writeFileSync(join(dir, 'fit.json'), JSON.stringify({ items: [], wishlist: [{ name: 'Old Wish', brand: 'Sample Co', url: '', size_hint: '', note: '' }] }));
  const page = await openBrowser(t, chromium!);
  await page.go(`http://127.0.0.1:${studio.port}/`);
  await page.until('!!document.querySelector("#aistatus")?.textContent');
  await page.js(network);
  await page.js('net.down = true');
  await page.click('#shortlist');
  await page.has('#retrywishes');
  assert.ok(!(await page.js<string>('document.querySelector("#modal").innerText')).includes('Old Wish'));
  await page.js('net.down = false');
  await page.click('#retrywishes');
  await page.see('Old Wish');
  assert.deepEqual(page.errors, []);
});

test('the studio names the watches an edit would pause and asks first', { skip, timeout: 90_000 }, async (t) => {
  const dir = scratch(t);
  const studio = await startStudio(t, dir);
  assert.equal(access(dir, 'on').status, 0);
  const agent = async (method: string, path: string, body?: object, extra: Record<string, string> = {}) => {
    const headers = { 'Content-Type': 'application/json', 'X-Client-Id': 'agent-a', 'Idempotency-Key': 'k' + Math.random().toString(36).slice(2), ...extra };
    return (await studio.send(method, '/api/v1' + path, headers, body && JSON.stringify(body))).json;
  };
  // A private address, so the checker never leaves this computer.
  const item = await agent('POST', '/items', { name: 'Plain Tee', url: 'http://127.0.0.1/p/tee', options: { Size: 'M' } });
  const watch = await agent('POST', '/watches', { item_id: item.id, item_revision: 1, currency: 'USD', max_minor: 7500 });
  const state = async () => {
    const [i, w] = [await agent('GET', '/items/' + item.id), await agent('GET', '/watches/' + watch.id)];
    return [i.archived, w.status, w.paused_reason];
  };

  const page = await openBrowser(t, chromium!);
  await page.go(`http://127.0.0.1:${studio.port}/`);
  await page.until('!!document.querySelector("#aistatus")?.textContent');
  await page.click('#shortlist');
  await page.click('[data-view="list"]');
  await page.click('[data-edit]');
  await page.click('#archive');
  await page.see('pauses price checks');
  await page.see('75.00');
  assert.deepEqual(await state(), [false, 'pending', null]);
  // An agent changes the watch while the question is open, so the answer is asked again.
  const theirs = await agent('PATCH', '/watches/' + watch.id, { max_minor: 6000 }, { 'If-Match': '"1"' });
  assert.equal(theirs.revision, 2);
  await page.click('#pausesave');
  await page.see('60.00');
  assert.deepEqual(await state(), [false, 'pending', null]);
  await page.click('#pausesave');
  await page.has('#listsearch');
  assert.deepEqual(await state(), [true, 'paused', 'item_archived']);
});

test('watches can be started, confirmed, edited, paused and retired on the website', { skip, timeout: 90_000 }, async (t) => {
  const dir = scratch(t);
  const studio = await startStudio(t, dir, true, { FITTING_ROOM_WATCHES: '0' });
  const page = await openBrowser(t, chromium!);
  await page.go(`http://127.0.0.1:${studio.port}/`);
  await page.until('!!document.querySelector("#aistatus")?.textContent');
  assert.equal(await page.js('document.querySelector("#watchalert").hidden'), true);
  await page.click('#shortlist');
  await page.click('[data-view="watches"]');
  await page.see('Add a piece with a link');
  await page.click('[data-view="list"]');
  await page.click('#addname');
  await page.type('[data-field="name"]', 'Plain <b>Tee</b>');
  await page.type('[data-field="url"]', 'http://127.0.0.1/p/tee');
  await page.click('#itemform button.primary');

  await page.click('[data-watch]');
  await page.click('#newwatch button.primary');
  await page.see('Enter the most you would pay');
  await page.type('#newwatch [name="cap"]', '50.005');
  await page.click('#newwatch button.primary');
  await page.see('Enter the most you would pay');
  await page.type('#newwatch [name="cap"]', '50.50');
  await page.click('#newwatch button.primary');
  await page.has('#watchform');
  await page.see('Plain <b>Tee</b>');
  const watches = async () => (await studio.send('GET', '/api/studio/watches', { 'X-Studio': '1' })).json.watches as any[];
  const [made] = await watches();
  assert.deepEqual([made.max_minor, made.currency, made.interval_minutes], [5050, 'USD', 360]);

  // A change made elsewhere is not overwritten, and what was typed here stays.
  await page.type('#watchform [name="interval"]', '120');
  assert.equal(access(dir, 'on').status, 0);
  const theirs = await studio.send('PATCH', '/api/v1/watches/' + made.id, { 'Content-Type': 'application/json', 'X-Client-Id': 'agent-a', 'Idempotency-Key': 'theirs', 'If-Match': '"1"' }, '{"max_minor":4000}');
  assert.equal(theirs.status, 200);
  await page.click('#watchform button.primary');
  await page.see('changed elsewhere');
  assert.equal(await page.js('document.querySelector(\'#watchform [name="interval"]\').value'), '120');
  assert.equal(await page.js('document.querySelector(\'#watchform [name="cap"]\').value'), '40.00');
  await page.click('#watchform button.primary');
  await page.see('every 120 min');
  assert.deepEqual((await watches()).map((w) => [w.max_minor, w.interval_minutes]), [[4000, 120]]);

  // A drop needs its reference, and clearing the cap leaves only the drop.
  await page.type('#watchform [name="pct"]', '20');
  await page.click('#watchform button.primary');
  await page.until('document.querySelector("#toast").textContent.includes("reference price")');
  await page.type('#watchform [name="baseline"]', '60');
  await page.type('#watchform [name="source"]', 'Sample listing');
  await page.type('#watchform [name="date"]', '2020-01-02');
  await page.type('#watchform [name="cap"]', '');
  await page.click('#watchform button.primary');
  await page.see('at least 20% below $60.00');
  assert.deepEqual((await watches()).map((w) => [w.max_minor, w.drop]), [[null, { baseline_minor: 6000, bps: 2000, source: 'Sample listing', date: '2020-01-02' }]]);

  await page.click('[data-do="pause"]');
  await page.has('[data-do="resume"]');
  await page.click('[data-do="resume"]');
  await page.has('[data-do="pause"]');
  await page.click('[data-do="retire"]');
  await page.see('This watch is retired');
  await page.click('#watchback');
  await page.see('No price watches yet');
  assert.deepEqual(page.errors, []);
});

test('alerts, failures and delivery trouble show on the website until dealt with', { skip, timeout: 90_000 }, async (t) => {
  const dir = scratch(t);
  const studio = await startStudio(t, dir, true, { FITTING_ROOM_WATCHES: '0' });
  const seed = lab(t, { file: join(dir, 'studio.db'), from: Date.now() - 22 * 20 * MINUTE });
  const id = await seed.active({ interval_minutes: 15 });
  for (let i = 0; i < 22; i++) {
    seed.store.price = String(70 - i) + '.00';
    await seed.advance(20);
  }
  // One more drop, after a destination was chosen, that never got through.
  configure(seed.core, () => Buffer.alloc(32, 1), 'https://hooks.example.com/in');
  seed.store.price = '20.00';
  await seed.advance(20);
  seed.core.run("UPDATE svc_deliveries SET state='exhausted', attempts=5, last_error='http_500'");
  // A listing with two variants that fit, so a person has to say which.
  const loose = seed.run('create_item', { name: 'Loose Tee', url: URL_ }).id as string;
  seed.run('create_watch', { item_id: loose, item_revision: 1, currency: 'USD', max_minor: 5000 });
  await seed.advance(0);

  const page = await openBrowser(t, chromium!);
  await page.go(`http://127.0.0.1:${studio.port}/`);
  await page.until('!document.querySelector("#watchalert").hidden');
  assert.match(await page.js<string>('document.querySelector("#watchalert").title'), /new alerts.*not running/);
  await page.click('#watchalert');
  await page.see('Price checks are turned off');
  await page.see('have not been delivered');
  await page.see('Not delivered (http 500)');
  await page.see('Not sent: no webhook was set up');
  await page.has('#olderalerts');
  const rows = () => page.js<number>('document.querySelectorAll("#alerts .row").length');
  assert.equal(await rows(), 20);
  await page.click('#olderalerts');
  await page.until('document.querySelectorAll("#alerts .row").length > 20');
  assert.equal(await rows(), seed.run('list_alerts', { limit: 100 }).alerts.length);
  // Seen alerts no longer count, but checks that are not running still do.
  await page.until('!document.querySelector("#watchalert").title.includes("new alert")');
  assert.equal(await page.js('document.querySelector("#watchalert").hidden'), false);

  await page.click(`[data-manage="${id}"]`);
  await page.see('Variant 11');
  await page.see('at or below $75.00, checked every');

  await page.click('#watchback');
  await page.see('Loose Tee');
  const pending = await page.js<string>('[...document.querySelectorAll("#watching .row")].find((r) => r.innerText.includes("Loose Tee")).querySelector("[data-manage]").dataset.manage');
  await page.click(`[data-manage="${pending}"]`);
  await page.see('Choose the one to watch');
  await page.js('[...document.querySelectorAll("[data-choice]")].find((b) => b.innerText.includes("White")).click()');
  await page.until(`(document.querySelector("#watchform")?.dataset.watch ?? "${pending}") !== "${pending}"`);
  await page.see('color: White');
  assert.equal(seed.watch(pending).status, 'retired');
  assert.deepEqual(page.errors, []);
});
