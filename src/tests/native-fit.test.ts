// Moving sizing records into the database, and what changes afterwards. Every value is made up.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Core } from '../server/service/core.js';
import { contextOf } from '../server/service/fit.js';
import { openStore } from '../server/store.js';
import { openBrowser } from './browser.js';
import { access, fitReview, scratch, startStudio } from './studio.js';

const chromium = process.env.FITTING_ROOM_CHROMIUM;
const skip = chromium ? false : 'set FITTING_ROOM_CHROMIUM to run';

const chart = {
  name: 'Plain Tee', brand: 'Sample Co', url: 'https://shop.example.com/p/tee', shape: 2, sizes: ['S', 'M', 'L'], charts: [], fitNotes: [],
  images: [], colors: [], colorName: '', colorHex: '', material: '', price: '', currency: '', pic: null, savedAt: 1, updatedAt: 1,
};

const base = {
  source: 'Sample file',
  baseline: ['M', '32×32', '10'],
  sizes: { tops: 'M', pants: '32×32', shorts: '32', shoes: '10' },
  shorts: 'A note about shorts',
  notes: ['Tops note', 'Pants note', 'Shoes note'],
  teeTip: 'A tip',
  items: [
    [2, 'Sample Co', 'Plain Tee', 'M', 'Fits well', 'soft', '#111111', 'sku-1', 1, 'Solid', 'Sample file'],
    [],
    [2, 'Sample Co', 'Plain Tee', 'L', 'mixed', 'second colour'],
    [12, 'Other Co', 'Plain Belt', '32', 'liked', ''],
  ],
};
const cache = {
  sizes: { tops: 'L', pants: '', shorts: '', shoes: '' },
  brand_rules: [{ brand: 'Sample Co', category: 'tops', rule: 'Runs small', confidence: 'medium', size: '' }],
  items: [
    { brand: 'Sample Co', name: 'Plain Tee', category: 'tops', shape: 'T-shirt', size: 'XL', verdict: 'disliked', note: 'from notes' },
    { brand: 'Third Co', name: 'Plain Coat', category: 'tops', shape: 'T-shirt', size: 'M', verdict: 'returned', note: 'private summary' },
  ],
  build_notes: ['Made-up build note'], wishlist: [], guardrails: [], hash: 'an-older-hash',
  style: { colors: [], fabrics_like: [], fabrics_avoid: [], cuts_like: [], cuts_avoid: [], price_ranges: { tops: '', bottoms: '', shoes: '', outerwear: '' }, stores: [] },
};

/** A studio with older files, a started list and one saved try-on. */
async function studio(t: TestContext) {
  const dir = scratch(t);
  const env = { FITTING_ROOM_NOTES: '1' };
  let server = await startStudio(t, dir, true, env);
  assert.equal(access(dir, 'on').status, 0);
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    server.send(method, path, { 'Content-Type': 'application/json', ...headers }, body === undefined ? undefined : JSON.stringify(body));
  const agent = async (method: string, path: string, body?: object, revision?: number) =>
    send(method, '/api/v1' + path, body, { 'X-Client-Id': 'agent-a', 'Idempotency-Key': 'k' + Math.random().toString(36).slice(2), ...(revision ? { 'If-Match': `"${revision}"` } : {}) });
  const put = (collection: string, id: string, data: unknown, expected?: number, extra: object = {}) =>
    send('PUT', `/api/store/${collection}/${id}`, { data, updated: Math.max(Date.now(), (expected ?? 0) + 1), expected, ...extra }, { 'X-Studio': '1' });
  const item = (await agent('POST', '/items', { name: 'Plain Tee', url: chart.url })).json.id as string;
  // The studio reads the cached notes when it starts.
  writeFileSync(join(dir, 'fit.json'), JSON.stringify(base));
  writeFileSync(join(dir, 'notes-profile.json'), JSON.stringify(cache));
  await server.stop();
  server = await startStudio(t, dir, true, env);
  assert.equal((await put('tryons', 'try-1', [4, 'Sample Co', 'Plain Chino', '32×32', 'liked', 'studio words'])).status, 200);
  assert.equal((await put('products', encodeURIComponent(chart.url), chart)).status, 200);
  const profile = async () => (await send('GET', '/profile', undefined, { 'X-Studio': '1' })).json;
  const plan = () => JSON.parse(readFileSync(join(dir, 'fit-review.json'), 'utf8'));
  const save = (next: unknown) => writeFileSync(join(dir, 'fit-review.json'), JSON.stringify(next));
  const apply = () => fitReview(dir, 'apply');
  const move = () => {
    assert.equal(fitReview(dir, 'plan').status, 0);
    const result = fitReview(dir, ['apply', '-'], { input: JSON.stringify({ ...plan(), approved: true }) });
    assert.equal(result.status, 0, result.text);
  };
  return { dir, server, send, agent, put, item, profile, plan, save, apply, move };
}

test('nothing moves until the owner approves what they saw', async (t) => {
  const s = await studio(t);
  assert.equal((await s.agent('GET', '/sizing')).status, 409);
  assert.equal(fitReview(s.dir, 'plan').status, 0);
  const plan = s.plan();
  assert.deepEqual(plan.sources.map((x: { state: string }) => x.state)[1], 'cached only: the note files are gone');
  const questions = plan.questions.join('\n');
  assert.match(questions, /Usual tops: fit.json says M, your notes say L/);
  assert.match(questions, /Sample Co Plain Tee: your notes say size XL, disliked/);
  assert.match(questions, /Third Co Plain Coat: "returned"/);
  assert.equal(plan.proposed.items.length, 5);

  assert.match(s.apply().text, /Set "approved" to true/);
  s.save({ ...plan, approved: true, proposed: { ...plan.proposed, items: plan.proposed.items.slice(1) } });
  assert.match(s.apply().text, /Keep every row/);
  s.save({ ...plan, approved: true, proposed: { ...plan.proposed, brand_rules: [{ brand: 'Sample Co' }] } });
  assert.match(s.apply().text, /brand rule needs/);

  // An edit that changes a suggestion is shown first and approved again.
  const edited = structuredClone(plan.proposed);
  edited.items[0] = [];
  edited.items[2] = [2, 'Sample Co', 'Plain Tee', 'S', 'Fits well', ''];
  s.save({ ...plan, approved: true, proposed: edited });
  assert.match(s.apply().text, /change 1 suggestion/);
  assert.equal(s.plan().approved, false);
  assert.equal(s.plan().differences[0].listing, 'Plain Tee');
  assert.equal((await s.agent('GET', '/sizing')).status, 409, 'still nothing moved');

  // A record saved since the plan makes it stale.
  assert.equal((await s.put('tryons', 'try-2', [2, 'Sample Co', 'New Tee', 'M', 'liked'])).status, 200);
  s.save({ ...s.plan(), approved: true });
  assert.match(s.apply().text, /records changed/);
  assert.equal(existsSync(join(s.dir, 'backups')), false);

  writeFileSync(join(s.dir, 'fit.json'), '{');
  assert.match(fitReview(s.dir, 'apply').text, /could not be read/);
});

test('notes that are turned off do not move', async (t) => {
  const s = await studio(t);
  assert.equal(fitReview(s.dir, 'plan', { env: { FITTING_ROOM_NOTES: '0' } }).status, 0);
  assert.equal(s.plan().proposed.items.length, 4);
  assert.deepEqual(s.plan().proposed.brand_rules ?? [], []);
});

test('after the move the studio shows the same records, and old writes are refused', async (t) => {
  const s = await studio(t);
  const before = await s.profile();
  s.move();
  const after = await s.profile();
  for (const key of ['items', 'baseline', 'shorts', 'notes', 'teeTip', 'source', 'baseCount', 'brand_rules']) assert.deepEqual(after[key], before[key], key);
  // A size the studio already showed as usual becomes one agents can read too.
  assert.deepEqual(after.sizes, { tops: 'L', pants: '32×32', shorts: '', shoes: '10' });
  assert.equal(after.notesEnabled, false);
  assert.equal(readdirSync(join(s.dir, 'backups')).length, 1);
  assert.match(s.apply().text, /already moved/);

  assert.equal((await s.send('POST', '/api/notes', undefined, { 'X-Studio': '1' })).status, 409);
  const old = { tryons: [{ id: 'late', data: [2, 'Sample Co', 'Late Tee', 'M', 'liked'], updated: Date.now() }] };
  assert.equal((await s.send('POST', '/api/store/import', old, { 'X-Studio': '1' })).status, 409);
  assert.equal((await s.send('POST', '/api/store/import', { looks: [{ id: '1', data: { id: 1 }, updated: 1 }] }, { 'X-Studio': '1' })).status, 204);
  // A later clock does not beat a version the page never saw.
  assert.equal((await s.put('tryons', 'try-1', [], undefined)).status, 409);
  assert.equal((await s.put('tryons', 'try-1', [], 5)).status, 409);

  // Editing the files no longer changes anything.
  writeFileSync(join(s.dir, 'fit.json'), JSON.stringify({ ...base, baseline: ['XXL', '40×30', '12'], items: [] }));
  assert.deepEqual((await s.profile()).items, after.items);
});

test('agents and the studio read and correct one set of records', async (t) => {
  const s = await studio(t);
  s.move();
  const fits = async (query = '') => (await s.agent('GET', '/fits?limit=100' + query)).json.records as any[];
  const all = await fits();
  assert.deepEqual(all.map((r) => [r.name, r.origin]), [
    ['Plain Tee', 'imported'], ['Plain Tee', 'imported'], ['Plain Belt', 'imported'], ['Plain Coat', 'imported'], ['Plain Chino', 'studio'],
  ]);
  assert.equal(all[2].category, 'other');
  assert.doesNotMatch(JSON.stringify(all), /private summary|studio words|soft/, 'only words written for agents are shown');

  // A try-on saved in the studio appears once, and a correction reaches the studio.
  const added = await s.put('tryons', 'try-2', [0, 'Sample Co', 'Plain Henley', 'M', 'liked', ''], 0);
  assert.equal(added.status, 200);
  const henley = (await fits('&brand=sample%20co')).find((r) => r.name === 'Plain Henley');
  const corrected = await s.agent('POST', `/fits/${henley.id}/corrections`, { size: 'L', verdict: 'mixed', note: 'tight at the neck' }, henley.revision);
  assert.equal(corrected.status, 201, corrected.text);
  const row = (await s.send('GET', '/api/store/tryons', undefined, { 'X-Studio': '1' })).json.find((r: { id: string }) => r.id === 'try-2');
  assert.deepEqual(row.data.slice(0, 6), [0, 'Sample Co', 'Plain Henley', 'L', 'mixed', 'tight at the neck']);
  assert.equal((await s.put('tryons', 'try-2', [], added.json.updated)).status, 409, 'the page had not seen the correction');
  assert.equal((await s.put('tryons', 'try-2', [], row.updated)).status, 200);
  assert.equal((await fits('&brand=Sample%20Co')).some((r) => r.name === 'Plain Henley'), false);
  assert.equal((await s.agent('POST', `/fits/${henley.id}/corrections`, { size: 'M' }, corrected.json.revision + 1)).status, 409);

  const count = (await s.profile()).items.length;
  const made = await s.agent('POST', '/fits', { brand: 'Sample Co', category: 'shoes', name: 'Plain Shoe', size: '10', verdict: 'liked', date: '2029-02-28' });
  assert.equal(made.status, 201);
  assert.equal((await s.profile()).items.length, count + 1);
  assert.equal((await s.agent('POST', '/fits', { brand: 'Sample Co', category: 'shoes', name: 'x', size: '10', verdict: 'liked', date: '2029-02-30' })).status, 400);

  const rule = (await s.agent('GET', '/rules')).json.records[0];
  assert.equal((await s.agent('POST', '/rules', { brand: 'sample co', category: 'tops', rule: 'Another', confidence: 'low' })).json.error.code, 'duplicate_rule');
  assert.equal((await s.agent('PATCH', '/rules/' + rule.id, { active: false }, rule.revision)).status, 200);
  assert.equal((await s.profile()).brand_rules.length, 0);

  assert.equal((await s.put('fitchecks', '7', { id: 7, item: {}, garment: {}, result: {} }, 0, { tryon: { id: 'try-check', data: [2, 'Sample Co', 'Checked Tee', 'M', 'Fits well'], updated: Date.now() } })).status, 200);
  assert.equal((await fits()).filter((r) => r.name === 'Checked Tee').length, 1);

  // The studio's own model is told the same approved records, without switched-off rules.
  const store = openStore(s.dir);
  const context = contextOf(new Core(store.db));
  store.close();
  assert.deepEqual(context.brand_rules, []);
  assert.deepEqual(context.build_notes, ['Made-up build note']);
  assert.ok(context.items.some((i) => i.name === 'Checked Tee'));
  assert.equal(context.items.some((i) => i.name === 'Plain Henley'), false, 'a deleted try-on is not context');
});

test('sizing shares labels and suggestions but never measurements', async (t) => {
  const s = await studio(t);
  assert.equal((await s.put('settings', 'measurements', { body: { Chest: 40.25 }, pref: 'regular' })).status, 200);
  s.move();
  const sizing = (await s.agent('GET', '/sizing')).json;
  assert.deepEqual(sizing, { revision: 1, tops: 'L', pants: '32×32', shorts: '', shoes: '10', preference: 'regular' });
  const changed = await s.agent('PATCH', '/sizing', { tops: 'M', preference: 'relaxed' }, 1);
  assert.equal(changed.status, 200);
  assert.equal((await s.agent('PATCH', '/sizing', { tops: 'S' }, 1)).status, 412);
  assert.deepEqual((await s.profile()).baseline, ['M', '32×32', '10']);
  const stored = (await s.send('GET', '/api/store/settings', undefined, { 'X-Studio': '1' })).json[0];
  assert.deepEqual(stored.data, { body: { Chest: 40.25 }, pref: 'relaxed' });
  const suggestion = await s.agent('GET', `/items/${s.item}/recommendation`);
  assert.equal(suggestion.status, 200, suggestion.text);
  assert.deepEqual(Object.keys(suggestion.json).sort(), ['alternate', 'confidence', 'method', 'missing', 'size']);
  assert.equal(suggestion.json.size, 'M');
  assert.doesNotMatch(suggestion.text + JSON.stringify(sizing), /40\.25/);
  const rpc = await s.send('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Accept: 'application/json' });
  assert.ok(rpc.json.result.tools.some((x: { name: string }) => x.name === 'correct_fit'));
  assert.equal((await s.agent('GET', '/capabilities')).json.features.fit, true);
});

test('the page saves try-ons after the move and asks for a reload when it is behind', { skip, timeout: 90_000 }, async (t) => {
  const s = await studio(t);
  s.move();
  const page = await openBrowser(t, chromium!);
  await page.go(`http://127.0.0.1:${s.server.port}/`);
  await page.until('!!document.querySelector("#aistatus")?.textContent');
  await page.click('#profile');
  await page.has('#reviewdraft');
  await page.click('#dismiss');
  const record = async (name: string) => {
    await page.click('#logfit');
    await page.type('#brand', 'Sample Co');
    await page.type('#model', name);
    await page.click('#contents form button.primary');
  };
  const fits = async () => (await s.agent('GET', '/fits?limit=100')).json.records as any[];
  await record('Page Tee');
  await page.until('document.querySelector("#toast").textContent.includes("Added to My fit")');
  for (let i = 0; i < 50 && !(await fits()).some((r) => r.name === 'Page Tee'); i++) await new Promise((done) => setTimeout(done, 100));
  assert.equal((await fits()).filter((r) => r.name === 'Page Tee').length, 1);

  // Deleting it after an agent corrected it must not undo the correction.
  const mine = (await fits()).find((r) => r.name === 'Page Tee');
  assert.equal((await s.agent('POST', `/fits/${mine.id}/corrections`, { size: 'S' }, mine.revision)).status, 201);
  await page.click('#profile');
  await page.until('!!document.querySelector("[data-forget]")');
  await page.js('[...document.querySelectorAll("[data-forget]")].at(-1).click()');
  await page.until('document.querySelector("#toast").textContent.includes("Reload")');
  assert.equal((await fits()).find((r) => r.id === mine.id).size, 'S');
  assert.deepEqual(page.errors, []);
});
