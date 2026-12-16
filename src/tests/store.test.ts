import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { InvalidRecord, openStore, type StudioStore } from '../server/store.js';

function setup(t: TestContext): StudioStore {
  const dir = mkdtempSync(join(tmpdir(), 'studio-'));
  const store = openStore(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(statSync(join(dir, 'studio.db')).mode & 0o777, 0o600);
  return store;
}

test('latest write wins and returns the stored record', (t) => {
  const store = setup(t);
  const id = 'https://example.com/item?q=sample';
  store.put('products', id, 'first', 1);
  const latest = store.put('products', id, 'second', 2);
  assert.deepEqual(latest, { id, data: 'second', updated: 2 });
  assert.deepEqual(store.put('products', id, 'late', 1), latest);
  assert.deepEqual(store.list('products'), [latest]);
  store.remove('products', id);
  assert.equal(store.get('products', id), undefined);
});

test('creates a missing private data directory', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-'));
  const nested = join(dir, 'data');
  const store = openStore(nested);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(statSync(join(nested, 'studio.db')).mode & 0o777, 0o600);
});

test('imports merge origins and preserve server copies on ties', (t) => {
  const store = setup(t);
  const row = (id: string, data: string, updated = 0) => ({ id, data, updated });
  store.importMany({ looks: [row('a', 'first'), row('b', 'old', 1)] });
  store.importMany({ looks: [row('a', 'duplicate'), row('b', 'new', 2), row('c', 'third')] });
  assert.deepEqual(store.list('looks'), [row('a', 'first'), row('b', 'new', 2), row('c', 'third')]);
  assert.throws(() => store.importMany({ looks: [row('d', 'fourth')], unknown: [] }), InvalidRecord);
  assert.equal(store.get('looks', 'd'), undefined);
});

test('rejects invalid collections, ids, timestamps and oversized UTF-8 JSON', (t) => {
  const store = setup(t);
  assert.throws(() => store.list('unknown'), InvalidRecord);
  for (const id of [undefined, 123, '', 'x'.repeat(513)]) {
    assert.throws(() => store.put('settings', id, {}, 0), InvalidRecord);
  }
  assert.throws(() => store.put('settings', 'sample', {}, 1.5), InvalidRecord);
  assert.throws(() => store.put('settings', 'sample', 'é'.repeat(1024 * 1024), 0), InvalidRecord);
});
