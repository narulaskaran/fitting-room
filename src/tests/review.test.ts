// Moving older records onto the shared list, against the real server. Every value is made up.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const { dir, read, row } = await older(t);
  const sources = ['fit.json', 'notes-profile.json', 'notes/list.md'].map((f) => readFileSync(join(dir, f), 'utf8'));
  const { status, text } = review(dir, 'plan');
  assert.equal(status, 0, text);
  assert.match(text, /matches the notes/);
  assert.ok(untouched(dir));
  assert.deepEqual(['fit.json', 'notes-profile.json', 'notes/list.md'].map((f) => readFileSync(join(dir, f), 'utf8')), sources);
  const { rows } = read();
  assert.deepEqual(rows.map((r: any) => [r.item.name, r.decision]), [
    ['Idea Jacket', 'create'], ['Linked Shirt', 'create'], ['Idea Boots', 'create'], ['Plain Tee', 'create'], ['Test Trouser', 'defer'], ['Trial Shoe', 'defer'],
  ]);
  assert.ok(rows.every((r: any) => r.item.owned === null));
  // Two tries of one style are one garment, with no single size to claim.
  const tee = row(rows, 'Plain Tee');
  assert.deepEqual([tee.item.liked, tee.item.size_hint, tee.sources, tee.detail], [true, null, ['fit.json', 'your notes'], 'M liked; L mixed']);
  assert.equal(review(dir, 'plan').status, 1, 'a waiting review is not overwritten');
});

test('applying saves the decisions once, keeps a backup and leaves sources alone', async (t) => {
  const { dir, read, edit, row, items, file } = await older(t);
  review(dir, 'plan');
  edit((rows) => {
    row(rows, 'Plain Tee').item.owned = true;
    row(rows, 'Idea Boots').decision = 'skip';
    row(rows, 'Trial Shoe').decision = 'create';
  });
  const before = readFileSync(join(dir, 'fit.json'), 'utf8');
  const reviewed = readFileSync(file, 'utf8');
  const first = review(dir, 'apply');
  assert.equal(first.status, 0, first.text);
  assert.match(first.text, /^Applied: 4 added, 0 linked, 1 skipped, 1 left undecided/);
  const [backup] = readdirSync(join(dir, 'backups'));
  for (const name of ['studio.db', 'fit.json', 'notes-profile.json', 'notes/list.md']) assert.ok(existsSync(join(dir, 'backups', backup, name)), name);
  assert.equal(readFileSync(join(dir, 'fit.json'), 'utf8'), before);

  assert.equal(access(dir, 'on').status, 0, 'a reviewed studio can let agents in');
  const saved = await items();
  assert.deepEqual(saved.map((i) => [i.name, i.wanted, i.owned, i.liked]).sort(), [['Idea Jacket', true, null, false], ['Linked Shirt', true, null, false], ['Plain Tee', false, true, true], ['Trial Shoe', false, null, false]]);

  assert.match(review(dir, ['apply', '-'], { input: reviewed }).text, /^Already applied: 4 added/);
  assert.equal((await items()).length, 4);

  // Only what was left undecided comes back. The skipped row stays skipped.
  assert.equal(review(dir, 'plan').status, 0);
  assert.deepEqual([read().rows.map((r: any) => r.item.name), read().reviewed_before], [['Test Trouser'], 5]);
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
  writeFileSync(join(dir, 'notes-profile.json'), '{"items":');
  const damaged = review(dir, 'plan');
  assert.equal(damaged.status, 1);
  assert.match(damaged.text, /could not be read/);
});

test('linking only fills gaps, and the studio then reads wanted items from the list', async (t) => {
  const { dir, studio, edit, row, items, read, file } = await older(t);
  review(dir, 'plan');
  edit((rows) => rows.forEach((r) => (r.decision = r.item.name === 'Idea Jacket' ? 'create' : 'defer')));
  assert.equal(review(dir, 'apply').status, 0);
  assert.equal(access(dir, 'on').status, 0);
  const [jacket] = await items();
  review(dir, 'plan');
  edit((rows) => {
    rows.forEach((r) => (r.decision = 'defer'));
    const boots = row(rows, 'Idea Boots');
    Object.assign(boots, { decision: 'link', target: jacket.id });
    Object.assign(boots.item, { brand: 'Other Brand', note: 'Compare collars', owned: false });
  });
  assert.match(review(dir, 'apply').text, /1 linked/);
  const [linked] = await items();
  assert.deepEqual([linked.name, linked.brand, linked.note, linked.owned, linked.revision], ['Idea Jacket', 'Sample Co', 'Compare collars', false, 2]);
  assert.ok(existsSync(file) && read().rows.length);

  const profile = async () => (await studio.send('GET', '/profile', { 'X-Studio': '1' })).json;
  const shown = await profile();
  assert.deepEqual([shown.wishlistFromList, shown.wishlist.map((w: any) => w.name)], [true, ['Idea Jacket']]);
});
