import assert from 'node:assert/strict';
import test from 'node:test';
import { optionsFrom, rowsOf } from '../shared/options.js';

test('option rows keep every entry exactly, or say why they cannot be saved', () => {
  const stored = { 'Fit: cut': 'Slim', Finish: 'line one\nline two', ' Padded ': 'x: y' };
  assert.deepEqual(optionsFrom(rowsOf(stored)), { options: stored, error: null });
  assert.deepEqual(optionsFrom([{ name: '', value: ' ' }, { name: 'Size', value: 'M' }]).options, { Size: 'M' });
  for (const [rows, message] of [
    [[{ name: 'Size', value: 'M' }, { name: ' size', value: 'L' }], /listed twice/],
    [[{ name: '', value: 'Blue' }], /a name/],
    [[{ name: 'Color', value: '' }], /a value/],
    [[{ name: '__proto__', value: 'x' }], /cannot be used/],
    [[{ name: 'n'.repeat(61), value: 'x' }], /60/],
  ] as const) {
    const result = optionsFrom([...rows]);
    assert.equal(result.options, null);
    assert.match(result.error!, message);
  }
});
