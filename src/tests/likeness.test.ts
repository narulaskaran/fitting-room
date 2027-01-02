// Likeness controls and landmark fitting. Every number is made up or the mannequin's own.
import assert from 'node:assert/strict';
import test from 'node:test';
import { controls, displace, fitLandmarks, guides, LIMIT, type Likeness, type Point, type Pose, withoutFace } from '../shared/likeness.js';

const H = 1000;
/** A pair of points `share` of the reference height apart, level at `y`. */
const pair = (share: number, y: number): Point[] => [{ x: 500 - (share * H) / 2, y }, { x: 500 + (share * H) / 2, y }];
const body = (change: { neck?: number; shoulders?: number } = {}): Point[] => [
  { x: 500, y: 0 }, { x: 500, y: H }, ...pair(change.shoulders ?? 0.23, 195), ...pair(0.178, 400), ...pair(0.19, 480),
  ...pair(change.neck ?? 0.058, 161), { x: 500, y: 130 }, { x: 500, y: 170 },
];

test('the mannequin marked on its own photo needs no change', () => {
  const found = fitLandmarks('body', body());
  assert.deepEqual(found.silhouette, { shoulders: 0, waist: 0, hip: 0 });
  assert.deepEqual(found.likeness, { neckWidth: 0, neckLength: 0, slope: 0 });
  assert.deepEqual(found.limited, []);
  const face = fitLandmarks('face', [{ x: 500, y: 0 }, { x: 500, y: H }, ...pair(0.645, 400), ...pair(0.645 * 0.8, 750), ...pair(0.645 * 0.43, 500), ...pair(0.645 * 0.34, 780)]);
  assert.ok(Object.values(face.likeness).every((v) => v === 0), JSON.stringify(face));
});

test('wide and narrow necks move the right way and say when the mannequin cannot match', () => {
  assert.equal(fitLandmarks('body', body({ neck: 0.062 })).likeness.neckWidth, 0.069);
  const narrow = fitLandmarks('body', body({ neck: 0.04 }));
  assert.equal(narrow.likeness.neckWidth, -LIMIT);
  assert.deepEqual(narrow.limited, ['neck width']);
});

test('a poor capture says what to retake', () => {
  const retake = (pose: Pose, points: Point[], why: RegExp) => assert.throws(() => fitLandmarks(pose, points), why);
  retake('body', [], /Mark every point/);
  retake('body', body().map((p) => ({ x: p.x, y: p.y / 20 })), /too small/);
  const tilted = body();
  tilted[3].y += 200;
  retake('body', tilted, /level/);
  retake('body', body({ shoulders: 0.6 }), /shoulder width/);
  assert.equal(guides.body.length, body().length);
});

test('the jaw, neck, shoulders and collar move as one surface', () => {
  assert.deepEqual(displace(0.04, 1.55, 0.08, {}), [0, 0, 0]);
  for (const sign of [-1, 1]) {
    const all = Object.fromEntries(controls.map((k) => [k, sign * LIMIT])) as Likeness;
    for (let y = 1.1; y < 1.76; y += 0.0005) {
      for (const [x, z] of [[0, 0.09], [0.03, 0.08], [0.055, 0], [0.1, -0.05], [0.19, 0]]) {
        const a = displace(x, y, z, all);
        const b = displace(x + 0.0005, y + 0.0005, z + 0.0005, all);
        assert.ok(a.every((v, i) => Math.abs(v - b[i]) < 0.0006 && Math.abs(v) < 0.05), `jump at ${x} ${y} ${z}: ${a} ${b}`);
      }
    }
  }
  // Below the shoulders nothing moves, and left stays the mirror of right.
  assert.ok(displace(0.15, 0.9, 0.1, { neckWidth: LIMIT, upperBack: LIMIT, slope: LIMIT }).every((v) => Math.abs(v) < 0.0001));
  const left = displace(-0.04, 1.55, 0.08, { jaw: 0.1, eyeSpacing: 0.1 });
  const right = displace(0.04, 1.55, 0.08, { jaw: 0.1, eyeSpacing: 0.1 });
  assert.deepEqual([-left[0], left[1], left[2]], right);
  // Facial proportions have depth.
  assert.ok(displace(0, 1.601, 0.1, { nose: 0.1 })[2] > 0.002);
  assert.ok(displace(0.03, 1.631, 0.1, { eyeSpacing: 0 })[2] < -0.002);
  assert.deepEqual(withoutFace({ jaw: 0.1, neckWidth: 0.1 }), { neckWidth: 0.1 });
});
