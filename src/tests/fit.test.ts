import assert from 'node:assert/strict';
import test from 'node:test';
import { advice, evaluate, labels, measured } from '../client/fit.js';
import type { LookItem, ProfileData } from '../shared/types.js';

test('ranges are inclusive and distinguish above, below, missing and reversed bounds', () => {
  const [r] = evaluate(
    [{ name: 'A', values: [[20, 22], [15, 20], [5, 9], [2, 1], [2], [5, 7]] }],
    [22, 23, 4, 1, 1, null],
    1,
  );
  assert.deepEqual(r.results, [0, 3, -1, null, null, null]);
  assert.equal(r.n, 3);
  assert.equal(r.miss, 2);
});

test('incomplete comparisons never become a best match', () => {
  (globalThis as unknown as { localStorage: Pick<Storage, 'getItem'> }).localStorage = {
    getItem: () => JSON.stringify({ favorite1: { 'Chest width': 20, Shoulders: 18, Length: 25 } }),
  };
  const item: Pick<LookItem, 'id' | 'size' | 'chart'> = {
    id: 1,
    size: 'M',
    chart: {
      mode: 0,
      unit: 'in',
      rows: [
        [
          { name: 'M', values: [[21], [18], [27]] },
          { name: 'L', values: [[20]] },
        ],
        [],
      ],
    },
  };
  const result = measured(item, 0);
  assert.deepEqual(result.relative, [0.05, 0, 0.08]);
  assert.equal(result.summary, 'M closest to your favorite');
  item.chart!.rows[0].shift();
  assert.equal(measured(item, 0).summary, '');
});

test('a verdict is specific to an item and size', () => {
  const profile: Pick<ProfileData, 'items' | 'baseline' | 'notes' | 'shorts'> = {
    items: [[1, 'Example', 'Knit', 'M', 'Fits well', '']],
    baseline: ['varies'],
    notes: ['check'],
    shorts: '',
  };
  const item = { id: 1, size: 'M', ref: 0 };
  assert.match(advice(item, 0, profile)[0], /Confirmed/);
  assert.doesNotMatch(advice({ ...item, size: 'L' }, 0, profile)[0], /Confirmed|Fits well/);
  assert.doesNotMatch(advice({ ...item, id: 3 }, 0, profile)[0], /Confirmed/);
});

test('pants retain selected inseam', () => assert.ok(labels(5, '30×32').includes('30×32')));
