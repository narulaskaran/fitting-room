// The shared list's storage and commands. Every value here is made up.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { type Call, Core } from '../server/service/core.js';
import { execute } from '../server/service/operations.js';
import { ServiceError } from '../server/service/schema.js';
import { openStore } from '../server/store.js';

let keys = 0;
function lab(t: TestContext, start = true) {
  const dir = mkdtempSync(join(tmpdir(), 'list-'));
  const stores: Array<ReturnType<typeof openStore>> = [];
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // Each window is a separate connection to the same file, like a second process or a restart.
  const open = () => {
    const store = openStore(dir);
    stores.push(store);
    const core = new Core(store.db, () => Date.UTC(2030, 0, 1, 12));
    return { store, core, run: (name: string, args: unknown = {}, call: Partial<Call> = {}): any => execute(core, name, { client: 'agent-a', source: 'studio', requestId: 'key-' + ++keys, ...call }, args) };
  };
  const first = open();
  if (start) first.core.install();
  return { ...first, open };
}
const fails = (code: string, status?: number) => (error: unknown) => {
  assert.ok(error instanceof ServiceError, String(error));
  assert.equal(error.code, code);
  if (status) assert.equal(error.status, status);
  return true;
};

test('an untouched studio gets no new tables and no list', (t) => {
  const { core, store, run, open } = lab(t, false);
  const tables = () => store.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE 'svc_%'").get()!.n;
  assert.throws(() => run('search_items'), fails('not_started', 409));
  assert.throws(() => run('create_item', { name: 'Plain Tee' }), fails('not_started'));
  assert.equal(tables(), 0);
  store.put('looks', '1', { id: 1 }, 1);
  core.install();
  const instance = core.meta('instance');
  core.install();
  assert.deepEqual(core.meta('instance'), instance, 'starting twice keeps the same identity');
  assert.deepEqual(open().core.meta('instance'), instance);
  assert.deepEqual(store.get('looks', '1')!.data, { id: 1 }, 'existing records are untouched');
});

test('a lost reply is retried after another edit without repeating the change', (t) => {
  const { run, open } = lab(t);
  const { id } = run('create_item', { name: 'Plain Tee', brand: 'Sample Co', wanted: true });
  assert.equal(run('update_item', { id, liked: true }, { client: 'agent-b', expectedRevision: 1 }).revision, 2);
  const own = [{ id, owned: true, wanted: false }, { requestId: 'lost', expectedRevision: 2 }] as const;
  assert.deepEqual(run('update_item', ...own), { id, revision: 3, replayed: false });
  // Someone else edits, the process restarts, and only then does the client ask again.
  const later = open();
  assert.equal(later.run('update_item', { id, note: 'Compare the collar' }, { client: 'studio', expectedRevision: 3 }).revision, 4);
  assert.deepEqual(later.run('update_item', ...own), { id, revision: 3, replayed: true });
  const item = later.run('get_item', { id });
  assert.deepEqual([item.owned, item.wanted, item.liked, item.note, item.revision], [true, false, true, 'Compare the collar', 4]);
  assert.equal(item.activity.filter((a: any) => 'owned' in a.fields).length, 1);
});

test('a stale, missing or reused key never changes anything', (t) => {
  const { run } = lab(t);
  const { id } = run('create_item', { name: 'Plain Tee' }, { requestId: 'first' });
  run('update_item', { id, liked: true }, { expectedRevision: 1 });
  assert.throws(() => run('update_item', { id, wanted: true }, { expectedRevision: 1 }), (error) => {
    assert.deepEqual((error as ServiceError).details, { current_revision: 2 });
    return fails('revision_conflict', 412)(error);
  });
  assert.throws(() => run('update_item', { id, wanted: true }), fails('revision_required', 428));
  assert.throws(() => run('create_item', { name: 'Another Tee' }, { requestId: 'first' }), fails('key_reused', 409));
  assert.throws(() => run('create_item', { name: 'Another Tee' }, { requestId: undefined }), fails('request_key_required'));
  assert.throws(() => run('create_item', { name: 'Another Tee' }, { client: '' }), fails('client_required'));
  assert.equal(run('create_item', { name: 'Another Tee' }, { client: 'agent-b', requestId: 'first' }).replayed, false, 'keys belong to one client');
  const item = run('get_item', { id });
  assert.deepEqual([item.revision, item.wanted], [2, false]);
  assert.equal(run('update_item', { id, liked: true }, { expectedRevision: 2 }).revision, 2, 'setting the same value is not a change');
});

test('a failed command leaves nothing behind and its key can be used again', (t) => {
  const { core, run } = lab(t);
  const call: Call = { client: 'agent-a', source: 'studio', requestId: 'broken' };
  assert.throws(() => core.mutate('create_item', call, {}, () => {
    core.create('item', 'item_half', { name: 'Half' });
    core.activity('item', 'item_half', 'create', call, {}, null, 1);
    throw new Error('stopped');
  }), /stopped/);
  for (const table of ['svc_docs', 'svc_activity', 'svc_receipts']) assert.equal(core.get(`SELECT COUNT(*) n FROM ${table}`)!.n, 0, table);
  assert.equal(run('create_item', { name: 'Plain Tee' }, { requestId: 'broken' }).revision, 1);
});

test('ownership can be unknown, and fields clear only when asked', (t) => {
  const { run } = lab(t);
  const { id } = run('create_item', { name: 'Plain Tee', brand: 'Sample Co', options: { Size: 'M' } });
  assert.equal(run('get_item', { id }).owned, null);
  run('update_item', { id, owned: false }, { expectedRevision: 1 });
  run('update_item', { id, owned: null, brand: null, options: null }, { expectedRevision: 2 });
  const item = run('get_item', { id });
  assert.deepEqual([item.owned, item.brand, item.options, item.name], [null, null, {}, 'Plain Tee']);
  assert.throws(() => run('update_item', { id, name: null }, { expectedRevision: 3 }), fails('invalid_input', 400));
  assert.throws(() => run('update_item', { id, wanted: null }, { expectedRevision: 3 }), fails('invalid_input'));
});

test('unexpected input is rejected', (t) => {
  const { run } = lab(t);
  for (const bad of [
    {}, [], { name: '  ' }, { name: 'Tee', size: 'M' }, { name: 'Tee', wanted: 'yes' }, { name: 'T'.repeat(201) }, { name: 'Tee', options: { Size: 3 } }, { name: 'Tee', options: { Size: '' } },
    { name: 'Tee', category: 'hats' }, { name: 'Tee', url: 'javascript:alert(1)' }, { name: 'Tee', url: 'https://user:pw@shop.example.com/a' }, { name: 'Tee', url: 'not a link' },
    JSON.parse('{"name":"Tee","__proto__":{"liked":true}}'),
  ]) assert.throws(() => run('create_item', bad), fails('invalid_input', 400), JSON.stringify(bad));
  assert.throws(() => run('search_items', { limit: 101 }), fails('invalid_input'));
  assert.throws(() => run('get_item', { id: 'item_none' }), fails('not_found', 404));
  assert.throws(() => run('drop_tables'), fails('unknown_operation', 404));
  assert.equal(run('search_items').items.length, 0);
});

test('two option names that read the same are refused everywhere', (t) => {
  const { run } = lab(t);
  const { id } = run('create_item', { name: 'Plain Tee', options: { ' Color ': 'Blue' }, retailer_ids: { SKU: 'A1' } });
  assert.deepEqual(run('get_item', { id }).options, { ' Color ': 'Blue' }, 'the name keeps its spelling');
  assert.equal(run('search_items', { options: { color: 'blue' } }).items.length, 1);
  for (const twice of [
    { Color: 'blue', ' color ': 'green' }, { Color: 'blue', COLOR: 'blue' }, { 'Shoe size': '9', 'shoe \t size': '10' }, { Color: 'blue', 'Ｃｏｌｏｒ': 'green' },
    { 'Col\0or': 'blue' }, { '\0': 'blue' }, { ' ': 'blue' }, { '\u3000': 'blue' },
  ]) {
    const label = JSON.stringify(twice);
    assert.throws(() => run('create_item', { name: 'Other Tee', options: twice }), fails('invalid_input', 400), label);
    assert.throws(() => run('create_item', { name: 'Other Tee', retailer_ids: twice }), fails('invalid_input', 400), label);
    assert.throws(() => run('update_item', { id, liked: true, options: twice }, { requestId: 'edit', expectedRevision: 1 }), fails('invalid_input', 400), label);
    assert.throws(() => run('search_items', { options: twice }), fails('invalid_input', 400), label);
  }
  const item = run('get_item', { id });
  assert.deepEqual([item.revision, item.liked, item.options, item.activity.length], [1, false, { ' Color ': 'Blue' }, 1], 'a rejected edit changes nothing');
  assert.equal(run('search_items').items.length, 1);
  assert.equal(run('update_item', { id, options: { Color: 'Green' } }, { requestId: 'edit', expectedRevision: 1 }).revision, 2, 'the rejected key is still free');
  assert.throws(() => run('create_item', { name: 'x', options: { color: 'green' }, retailer_ids: { ' sku': 'a1' } }), fails('possible_duplicate'));
});

test('a link filter is checked whatever the list contains', (t) => {
  const { run } = lab(t);
  const bad = ['bad', '', 'javascript:alert(1)', 'https://user:pw@shop.example.com/a'];
  const check = (also: object = {}) => {
    for (const url of bad) assert.throws(() => run('search_items', { url, ...also }), fails('invalid_input', 400), url);
  };
  check();
  run('create_item', { name: 'Plain Tee', url: 'https://SHOP.example.com/p/tee?variant=1' });
  check();
  check({ q: 'nothing matches this' });
  check({ archived: 'only' });
  assert.equal(run('search_items', { url: 'https://shop.example.com/p/tee?variant=1#reviews' }).items.length, 1);
  assert.equal(run('search_items', { url: 'https://shop.example.com/p/tee?variant=2' }).items.length, 0);
});

test('likely duplicates are reported and variants stay separate', (t) => {
  const { run } = lab(t);
  const url = 'https://shop.example.com/p/tee?variant=11&country=US#reviews';
  const black = run('create_item', { name: 'Tee', brand: 'Sample Co', url, options: { Color: 'Black' }, retailer_ids: { sku: 'A1' } });
  assert.throws(() => run('create_item', { name: 'Other name', url, options: { color: ' black' } }), (error) => {
    assert.deepEqual((error as ServiceError).details, { matches: [{ id: black.id, why: 'link' }] });
    return fails('possible_duplicate', 409)(error);
  });
  assert.throws(() => run('create_item', { name: 'x', options: { Color: 'Black' }, retailer_ids: { sku: 'a1' } }), fails('possible_duplicate'));
  assert.throws(() => run('create_item', { name: ' tee ', brand: 'SAMPLE CO', options: { Color: 'Black' } }), fails('possible_duplicate'));
  const white = run('create_item', { name: 'Tee', brand: 'Sample Co', url, options: { Color: 'White' } });
  assert.notEqual(white.id, black.id);
  assert.equal(run('get_item', { id: black.id }).url, 'https://shop.example.com/p/tee?variant=11&country=US');
  assert.deepEqual(run('search_items', { options: { color: 'WHITE' } }).items.map((i: any) => i.id), [white.id]);
  assert.equal(run('create_item', { name: 'Tee', brand: 'Sample Co', options: { Color: 'White' }, allow_duplicate: true }).revision, 1);
});

test('filters combine and pages belong to one query and client', (t) => {
  const { run } = lab(t);
  for (let i = 0; i < 5; i++) run('create_item', { name: 'Tee ' + i, brand: 'Sample  Co', wanted: i % 2 === 0, ...(i === 4 ? { owned: true } : {}) });
  const names = (args: object) => run('search_items', args).items.map((i: any) => i.name);
  assert.deepEqual(names({ q: 'sample co tee', wanted: true }), ['Tee 0', 'Tee 2', 'Tee 4']);
  assert.deepEqual(names({ wanted: true, owned: 'unknown' }), ['Tee 0', 'Tee 2']);
  run('create_item', { name: 'Idea', url: '' });
  assert.deepEqual(names({ q: 'null' }), []);
  run('update_item', { id: run('search_items', { q: 'idea' }).items[0].id, archived: true }, { expectedRevision: 1 });
  const first = run('search_items', { limit: 2 });
  const second = run('search_items', { limit: 2, cursor: first.next_cursor });
  const third = run('search_items', { limit: 2, cursor: second.next_cursor });
  assert.deepEqual([...first.items, ...second.items, ...third.items].map((i) => i.name), ['Tee 0', 'Tee 1', 'Tee 2', 'Tee 3', 'Tee 4']);
  assert.equal(third.next_cursor, null);
  assert.throws(() => run('search_items', { wanted: true, cursor: first.next_cursor }), fails('invalid_cursor', 400));
  assert.throws(() => run('search_items', { cursor: first.next_cursor }, { client: 'agent-b' }), fails('invalid_cursor'));
  assert.throws(() => run('search_items', { cursor: 'zz.zz' }), fails('invalid_cursor'));
  run('update_item', { id: first.items[0].id, archived: true }, { expectedRevision: 1 });
  assert.equal(names({}).length, 4);
  assert.deepEqual(names({ archived: 'only' }), ['Tee 0', 'Idea']);
  assert.equal(names({ archived: 'any' }).length, 6);
});

test('activity and receipts name what changed without copying it', (t) => {
  const { core, run } = lab(t);
  const { id } = run('create_item', { name: 'Plain Tee', note: 'private words' });
  run('update_item', { id, note: 'other words', owned: true }, { expectedRevision: 1 });
  const { activity } = run('get_item', { id });
  assert.deepEqual(activity.map((a: any) => a.fields), [{ note: true, owned: [null, true] }, { name: true, note: true }]);
  const logs = JSON.stringify([core.all('SELECT * FROM svc_activity'), core.all('SELECT * FROM svc_receipts')]);
  assert.doesNotMatch(logs, /words|Plain Tee/);
});
