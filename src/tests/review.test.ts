// Moving older records onto the shared list, against the real server. Every value is made up.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { access, review, scratch, startStudio } from './studio.js';

const studioHeaders = { 'Content-Type': 'application/json', 'X-Studio': '1' };
const wish = (name: string, extra: object = {}) => ({ name, brand: 'Sample Co', url: '', size_hint: '', note: '', ...extra });

async function older(t: TestContext) {
  const dir = scratch(t);
  mkdirSync(join(dir, 'notes'));
  writeFileSync(join(dir, 'notes', 'list.md'), 'Made-up clothing notes');
  const base = { items: [[0, 'Sample Co', 'Plain Tee', 'M', 'liked'], [4, 'Sample Co', 'Test Trouser', '32', 'returned'], []], baseline: ['M', '32', '10'], notes: ['', '', ''], shorts: 'M' };
  writeFileSync(join(dir, 'fit.json'), JSON.stringify(base));
  const cached = {
    sizes: { tops: 'M', pants: '32', shorts: 'M', shoes: '10' }, brand_rules: [], build_notes: [], guardrails: [], style: {},
    items: [{ brand: 'sample co', name: 'plain tee', size: 'L', verdict: 'mixed', note: '', category: 'tops', shape: 'T-shirt' }],
    wishlist: [wish('Idea Jacket'), wish('Idea Jacket'), wish('Linked Shirt', { url: 'https://example.com/shirt?color=blue' }), { ...wish('Idea Boots'), brand: '' }],
    hash: createHash('sha256').update('<file name="list.md">\nMade-up clothing notes\n</file>').digest('hex'),
  };
  writeFileSync(join(dir, 'notes-profile.json'), JSON.stringify(cached));
  const studio = await startStudio(t, dir);
  const saveTryon = async (id: string, data: unknown, updated: number) =>
    assert.equal((await studio.send('PUT', '/api/store/tryons/' + id, studioHeaders, JSON.stringify({ data, updated }))).status, 200);
  await saveTryon('1', [8, 'Sample Co', 'Trial Shoe', '10', 'Fits well'], 1);
  const file = join(dir, 'list-review.json');
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  const edit = (change: (rows: any[], plan: any) => void) => {
    const plan = read();
    change(plan.rows, plan);
    writeFileSync(file, JSON.stringify(plan));
  };
  const row = (rows: any[], name: string) => rows.find((r) => r.item.name.toLowerCase() === name.toLowerCase());
  const items = async () => (await studio.send('GET', '/api/v1/items?limit=100')).json.items as any[];
  return { dir, studio, saveTryon, read, edit, row, items, file };
}

const untouched = (dir: string) => {
  const db = new DatabaseSync(join(dir, 'studio.db'), { readOnly: true });
  try {
    return !db.prepare("SELECT 1 FROM sqlite_master WHERE name LIKE 'svc_%'").get();
  } finally {
    db.close();
  }
};

test('planning only reads, and proposes without assuming ownership or fit', async (t) => {
  const { dir, read } = await older(t);
  const sources = ['fit.json', 'notes-profile.json', 'notes/list.md'].map((f) => readFileSync(join(dir, f), 'utf8'));
  const { status, text } = review(dir, 'plan');
  assert.equal(status, 0, text);
  assert.match(text, /matches the notes/);
  assert.ok(untouched(dir));
  assert.deepEqual(['fit.json', 'notes-profile.json', 'notes/list.md'].map((f) => readFileSync(join(dir, f), 'utf8')), sources);
  const { rows } = read();
  assert.deepEqual(rows.map((r: any) => [r.item.name, r.decision]), [
    ['Idea Jacket', 'create'], ['Linked Shirt', 'create'], ['Idea Boots', 'create'], ['Plain Tee', 'defer'], ['Test Trouser', 'defer'], ['plain tee', 'defer'], ['Trial Shoe', 'defer'],
  ]);
  assert.ok(rows.every((r: any) => r.item.owned === null));
  // Two sizes of one name stay apart, and the like stays with the size that was liked.
  assert.deepEqual(rows.filter((r: any) => r.item.name.toLowerCase() === 'plain tee').map((r: any) => [r.item.size_hint, r.item.liked, r.sources]), [['M', true, ['fit.json']], ['L', false, ['your notes']]]);
  assert.equal(review(dir, 'plan').status, 1, 'a waiting review is not overwritten');
});

test('applying saves the decisions once, keeps a backup and leaves sources alone', async (t) => {
  const { dir, read, edit, row, items, file } = await older(t);
  writeFileSync(join(dir, 'unrelated.key'), 'not clothing');
  writeFileSync(join(dir, 'notes', 'picture.png'), 'not a note');
  symlinkSync(join(dir, 'unrelated.key'), join(dir, 'notes', 'linked.md'));
  symlinkSync(dir, join(dir, 'notes', 'loop'));
  review(dir, 'plan');
  edit((rows) => {
    Object.assign(row(rows, 'Plain Tee'), { decision: 'create' }).item.owned = true;
    row(rows, 'Idea Boots').decision = 'skip';
    row(rows, 'Trial Shoe').decision = 'create';
  });
  const before = readFileSync(join(dir, 'fit.json'), 'utf8');
  const reviewed = readFileSync(file, 'utf8');
  const first = review(dir, 'apply');
  assert.equal(first.status, 0, first.text);
  assert.match(first.text, /^Applied: 4 added, 0 linked, 1 skipped, 2 left undecided/);
  const [backup] = readdirSync(join(dir, 'backups'));
  assert.deepEqual((readdirSync(join(dir, 'backups', backup), { recursive: true }) as string[]).sort(), ['fit.json', 'notes', 'notes-profile.json', 'notes/list.md', 'studio.db']);
  assert.equal(readFileSync(join(dir, 'fit.json'), 'utf8'), before);

  assert.equal(access(dir, 'on').status, 0, 'a reviewed studio can let agents in');
  const saved = await items();
  assert.deepEqual(saved.map((i) => [i.name, i.wanted, i.owned, i.liked]).sort(), [['Idea Jacket', true, null, false], ['Linked Shirt', true, null, false], ['Plain Tee', false, true, true], ['Trial Shoe', false, null, false]]);

  assert.match(review(dir, ['apply', '-'], { input: reviewed }).text, /^Already applied: 4 added/);
  const changed = JSON.parse(reviewed);
  changed.rows[0].decision = 'skip';
  const other = review(dir, ['apply', '-'], { input: JSON.stringify(changed) });
  assert.equal(other.status, 1);
  assert.match(other.text, /different decisions/);
  assert.equal((await items()).length, 4);

  // Replaying an old review leaves a newer waiting one alone.
  rmSync(join(dir, 'notes', 'linked.md'));
  // Only what was left undecided comes back. The skipped row stays skipped.
  assert.equal(review(dir, 'plan').status, 0);
  assert.deepEqual(read().rows.map((r: any) => [r.item.name, r.decision]), [['Test Trouser', 'defer'], ['plain tee', 'defer']]);
  const waiting = readFileSync(file, 'utf8');
  assert.equal(review(dir, ['apply', '-'], { input: reviewed }).status, 0);
  assert.equal(readFileSync(file, 'utf8'), waiting);
});

test('a change during the review, a bad row or a damaged file saves nothing', async (t) => {
  const { dir, saveTryon, edit, row, file } = await older(t);
  review(dir, 'plan');
  await saveTryon('2', [0, 'Sample Co', 'New Tee', 'M', 'liked'], 2);
  assert.match(review(dir, 'apply').text, /changed since this review/);
  assert.ok(untouched(dir));

  writeFileSync(file, '{"plan":"x","rows":[]}');
  assert.match(review(dir, 'apply').text, /changed since/);
  rmSync(file);
  review(dir, 'plan');
  // The second row is wrong, so the good first one must not be saved either.
  edit((rows) => {
    row(rows, 'Linked Shirt').item.url = 'https://user:secret@example.com/';
  });
  const bad = review(dir, 'apply');
  assert.equal(bad.status, 1);
  assert.match(bad.text, /Row \S+: url/);
  assert.match(access(dir).text, /No shared list/);
  assert.match(review(dir, 'apply', { env: { FITTING_ROOM_NOTES_DIR: join(dir, 'gone') } }).text, /changed since/);

  rmSync(file);
  const good = readFileSync(join(dir, 'fit.json'), 'utf8');
  for (const bad of ['{"items":', '{}', '[]', '{"itmes":[]}', '{"items":{}}', '{"items":[["Plain Tee"]]}', '{"items":[],"wishlist":"Plain Tee"}']) {
    writeFileSync(join(dir, 'fit.json'), bad);
    const damaged = review(dir, 'plan');
    assert.equal(damaged.status, 1, bad);
    assert.match(damaged.text, /fit\.json could not be read/, bad);
  }
  writeFileSync(join(dir, 'elsewhere.json'), good);
  rmSync(join(dir, 'fit.json'));
  symlinkSync(join(dir, 'elsewhere.json'), join(dir, 'fit.json'));
  assert.match(review(dir, 'plan').text, /fit\.json could not be read/, 'links are not followed');
  rmSync(join(dir, 'fit.json'));
  writeFileSync(join(dir, 'notes-profile.json'), '{"items":[{}],"wishlist":[]}');
  assert.match(review(dir, 'plan').text, /notes-profile\.json could not be read/);
});

test('linking only fills gaps, and the studio then reads wanted items from the list', async (t) => {
  const { dir, studio, edit, row, items, read, file } = await older(t);
  review(dir, 'plan');
  edit((rows) => rows.forEach((r) => (r.decision = r.item.name === 'Idea Jacket' ? 'create' : 'defer')));
  assert.equal(review(dir, 'apply').status, 0);
  assert.equal(access(dir, 'on').status, 0);
  const [jacket] = await items();
  // The person has since said no to both flags. An import must not turn them back on.
  const cleared = await studio.send('PATCH', '/api/v1/items/' + jacket.id, { 'Content-Type': 'application/json', 'X-Client-Id': 'a', 'Idempotency-Key': 'k', 'If-Match': '"1"' }, '{"wanted":false,"liked":false}');
  assert.equal(cleared.status, 200);
  review(dir, 'plan');
  edit((rows) => {
    rows.forEach((r) => (r.decision = 'defer'));
    const boots = row(rows, 'Idea Boots');
    Object.assign(boots, { decision: 'link', target: jacket.id });
    Object.assign(boots.item, { brand: 'Other Brand', note: 'Compare collars', owned: false, liked: true });
  });
  assert.match(review(dir, 'apply').text, /1 linked/);
  const [linked] = await items();
  assert.deepEqual([linked.name, linked.brand, linked.note, linked.owned, linked.wanted, linked.liked, linked.revision], ['Idea Jacket', 'Sample Co', 'Compare collars', false, false, false, 3]);
  assert.ok(existsSync(file) && read().rows.length);

  const profile = async () => (await studio.send('GET', '/profile', { 'X-Studio': '1' })).json;
  const shown = await profile();
  assert.deepEqual([shown.wishlistFromList, shown.wishlist], [true, []]);
});

test('variants and later records are offered separately, even after a skip', async (t) => {
  const dir = scratch(t);
  const studio = await startStudio(t, dir);
  let clock = 0;
  const save = async (collection: string, id: string, data: unknown) =>
    assert.equal((await studio.send('PUT', `/api/store/${collection}/${id}`, studioHeaders, JSON.stringify({ data, updated: ++clock }))).status, 200);
  const tryon = (id: string, size: string, color: string, verdict: string, note = '') => save('tryons', id, [0, 'Sample Co', 'Plain Tee', size, verdict, note, color, '', 1, 'Solid']);
  const file = join(dir, 'list-review.json');
  const plan = () => {
    const { status, text } = review(dir, 'plan');
    assert.equal(status, 0, text);
    return JSON.parse(readFileSync(file, 'utf8'));
  };
  const apply = (rows: any) => assert.equal(review(dir, ['apply', '-'], { input: JSON.stringify(rows) }).status, 0);

  await tryon('1', 'M', '#111111', 'liked');
  let next = plan();
  assert.deepEqual(next.rows.map((r: any) => [r.decision, r.item.liked]), [['create', true]]);
  next.rows[0].decision = 'skip';
  apply(next);
  assert.equal(plan().rows.length, 0);

  // Same name, new size, new color, and an identical repeat. None is hidden, none is assumed liked or added.
  await tryon('2', 'L', '#111111', 'Too big');
  await tryon('3', 'M', '#222222', 'Fits well');
  await tryon('4', 'M', '#111111', 'liked');
  next = plan();
  assert.deepEqual(next.rows.map((r: any) => [r.item.size_hint, r.item.liked, r.decision]), [['L', false, 'defer'], ['M', false, 'defer'], ['M', true, 'defer']]);
  apply({ ...next, rows: next.rows.map((r: any) => ({ ...r, decision: 'skip' })) });
  assert.equal(plan().rows.length, 0);

  // A fit check and the try-on it saves are one try.
  const check = { id: 9, item: { id: 0, brand: 'Sample Co', name: 'Check Tee', size: 'S', url: 'https://example.com/tee?color=red' }, garment: {}, result: { verdict: 'Fits well', summary: 'Sits well' } };
  await save('fitchecks', '9', check);
  await save('tryons', '9', [0, 'Sample Co', 'Check Tee', 'S', 'Fits well', 'Sits well', '#333333', '', 1, 'Solid']);
  next = plan();
  assert.deepEqual(next.rows.map((r: any) => [r.item.url, r.sources]), [['https://example.com/tee?color=red', ['saved try-ons', 'saved fit checks']]]);
});

test('a started list is shown without any clothing files', async (t) => {
  for (const history of [false, true]) {
    const dir = scratch(t);
    const studio = await startStudio(t, dir);
    const profile = () => studio.send('GET', '/profile', { 'X-Studio': '1' });
    assert.equal((await profile()).status, 204);
    if (history) {
      assert.equal((await studio.send('PUT', '/api/store/tryons/1', studioHeaders, JSON.stringify({ data: [0, 'Sample Co', 'Old Tee', 'M', 'liked'], updated: 1 }))).status, 200);
      assert.equal(review(dir, 'plan').status, 0);
      assert.equal(review(dir, 'apply').status, 0);
    }
    assert.equal(access(dir, 'on').status, 0);
    assert.deepEqual((await profile()).json.wishlist, []);
    const added = await studio.send('POST', '/api/v1/items', { 'Content-Type': 'application/json', 'X-Client-Id': 'a', 'Idempotency-Key': 'k' }, '{"name":"Idea Coat","wanted":true}');
    assert.equal(added.status, 201);
    const shown = (await profile()).json;
    assert.deepEqual([shown.wishlistFromList, shown.wishlist.map((w: any) => w.name)], [true, ['Idea Coat']]);
    // Nothing that would replace the studio's own defaults.
    for (const key of ['items', 'baseline', 'notes', 'shorts', 'sizes']) assert.ok(!(key in shown), key);
  }
});
