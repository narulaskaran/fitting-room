import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMeasure,
  normalizeChart,
  previewSize,
  recommend,
  guessShape,
  bodyModel,
  learnedEase,
  itemChart,
  shapeFromBody,
} from './public/sizing.js';
import { tables, tableToChart, textCharts, isPublicAddress, checkUrl, decode } from './product.mjs';

test('measurements parse ranges, fractions and entities', () => {
  assert.deepEqual(parseMeasure('38-40'), [38, 40]);
  assert.deepEqual(parseMeasure('38 – 40'), [38, 40]);
  assert.deepEqual(parseMeasure('32⅞'), [32.875, 32.875]);
  assert.deepEqual(parseMeasure('32 7/8'), [32.875, 32.875]);
  assert.deepEqual(parseMeasure(decode('34&frac12;')), [34.5, 34.5]);
  assert.equal(parseMeasure('—'), null);
});

test('single-value body charts become ranges and centimetres become inches', () => {
  const c = normalizeChart({
    kind: 'body',
    columns: ['Chest (cm)'],
    rows: [
      { size: 'S', values: ['91'] },
      { size: 'M', values: ['97'] },
      { size: 'L', values: ['102'] },
    ],
  });
  assert.equal(c.columns[0].unit, 'cm');
  const [m] = c.rows.filter((r) => r.size === 'M');
  assert.ok(m.values[0][0] < 38.2 && m.values[0][1] > 38.2);
});

test('flat garment widths are doubled to circumferences', () => {
  const c = normalizeChart({
    kind: 'garment',
    columns: ['Chest (flat)', 'Length'],
    rows: [
      { size: 'M', values: ['21', '29'] },
      { size: 'L', values: ['22', '30'] },
    ],
  });
  assert.deepEqual(c.rows[0].values[0], [42, 42]);
  assert.deepEqual(c.rows[0].values[1], [29, 29]);
});

const html = `<p>Garment Size Chart</p><table><tr><th>Size</th><th>Chest</th><th>Length</th></tr>
<tr><td>38&thinsp;&ndash;&thinsp;S</td><td>41</td><td>29&frac58;</td></tr>
<tr><td>40&thinsp;&ndash;&thinsp;M</td><td>43</td><td>30&frac38;</td></tr></table>
<p>Body Size Chart</p><table><tr><th>Size</th><th>S</th><th>M</th><th>L</th></tr>
<tr><td>Chest (in)</td><td>38</td><td>40</td><td>42</td></tr><tr><td>Waist (in)</td><td>32</td><td>34</td><td>36</td></tr></table>`;

test('size tables are found in pages, including transposed ones', () => {
  const [garment, bodyChart] = tables(html).map(tableToChart);
  assert.equal(garment.kind, 'garment');
  assert.deepEqual(garment.rows[1].values[1], [30.38, 30.38]);
  assert.equal(bodyChart.kind, 'body');
  assert.deepEqual(
    bodyChart.rows.map((r) => r.size),
    ['S', 'M', 'L'],
  );
  assert.equal(bodyChart.columns[1].key, 'waist');
});

test('pasted text charts are read', () => {
  const [c] = textCharts('Size guide\nSize\tChest\tWaist\nS\t35-37\t29-31\nM\t38-40\t32-34\nL\t41-43\t35-37');
  assert.equal(c.rows.length, 3);
  assert.deepEqual(c.rows[1].values[0], [38, 40]);
});

test('store labels map to preview sizes', () => {
  assert.equal(previewSize('40 – M', 0), 'M');
  assert.equal(previewSize('X-Large', 2), 'XL');
  assert.equal(previewSize('W32 L30', 5), '32×30');
  assert.equal(previewSize('33', 6, '31'), '33×31');
  assert.equal(previewSize('10.5', 8), '10.5');
});

const product = {
  brand: 'Acme',
  sizes: ['S', 'M', 'L'],
  charts: [
    normalizeChart({
      kind: 'body',
      columns: ['Chest'],
      rows: [
        { size: 'S', values: ['35-37'] },
        { size: 'M', values: ['38-40'] },
        { size: 'L', values: ['41-43'] },
      ],
    }),
  ],
};

test('a body chart suggests the size whose range contains the wearer', () => {
  const r = recommend({ product, id: 1, body: { chest: 39 } });
  assert.equal(r.size, 'M');
  assert.equal(r.confidence, 'high');
  assert.equal(r.preview, 'M');
});

test('missing measurements are requested rather than guessed', () => {
  const r = recommend({ product, id: 1, body: {} });
  assert.equal(r.size, null);
  assert.deepEqual(r.missing, ['chest']);
  assert.ok(!r.reasons.some((x) => /No store size chart/.test(x)));
});

test('between sizes, listing notes and preference decide', () => {
  const between = { chest: 40.5 };
  assert.equal(recommend({ product, id: 1, body: between, pref: 'relaxed' }).size, 'L');
  assert.equal(recommend({ product, id: 1, body: between, pref: 'fitted' }).size, 'M');
  assert.equal(
    recommend({ product: { ...product, fitNotes: ['This style runs small.'] }, id: 1, body: between }).size,
    'L',
  );
});

test('shoes and waist sizes work without a chart', () => {
  assert.equal(
    recommend({ product: { sizes: ['9', '9.5', '10', '10.5'] }, id: 8, body: { foot: 10.5 } }).size,
    '9.5',
  );
  assert.equal(
    recommend({ product: { sizes: ['30', '32', '34'] }, id: 6, body: { waist: 32.4 } }).size,
    '32',
  );
});

test('fit history for the same brand informs a chartless suggestion', () => {
  const r = recommend({
    product: { brand: 'Acme Clothing', sizes: ['M', 'L'] },
    id: 2,
    body: {},
    history: [[1, 'Acme', 'Tee', 'L', 'Fits well', '']],
  });
  assert.equal(r.size, 'L');
  assert.equal(r.method, 'fit history');
});

test('fit checks refine body estimates and the preferred ease', () => {
  const checks = [
    {
      garment: { chest: 43 },
      result: {
        estimates: [{ measure: 'chest', value: 41, low: 40, high: 42 }],
        areas: [{ area: 'chest', fit: 'good' }],
      },
    },
    {
      garment: { chest: 44 },
      result: {
        estimates: [{ measure: 'chest', value: 41.5, low: 41, high: 42 }],
        areas: [{ area: 'chest', fit: 'good' }],
      },
    },
  ];
  const model = bodyModel({}, checks);
  assert.ok(model.values.chest > 41 && model.values.chest < 41.5);
  assert.equal(model.sources.chest, 'fit checks');
  assert.equal(bodyModel({ chest: 39 }, checks).values.chest, 39);
  assert.equal(learnedEase(checks, { chest: 41 }).chest, 2.5);
  const garment = {
    charts: [
      normalizeChart({
        kind: 'garment',
        columns: ['Chest'],
        rows: [
          { size: 'M', values: ['42'] },
          { size: 'L', values: ['44'] },
          { size: 'XL', values: ['46'] },
        ],
      }),
    ],
  };
  assert.equal(
    recommend({ product: garment, id: 1, body: { chest: 41 }, learned: { chest: 2.5 } }).size,
    'L',
  );
  assert.equal(recommend({ product: garment, id: 1, body: { chest: 41 }, learned: { chest: 5 } }).size, 'XL');
});

test('charts convert to the per-item comparison format', () => {
  const c = itemChart(product.charts, 1);
  assert.equal(c.mode, 1);
  assert.deepEqual(c.rows[1][1], { name: 'M', values: [[38, 40], [], []] });
});

test('shapes are guessed from product names', () => {
  assert.equal(guessShape('The California Shirt in Washed Indigo Slub'), 3);
  assert.equal(guessShape('Organic Cotton Crew Tee'), 2);
  assert.equal(guessShape('Slim Selvedge Jean'), 6);
  assert.equal(guessShape("Men's Dasher NZ Runner"), 8);
  assert.equal(guessShape('Merino Crewneck Sweater'), 1);
  assert.equal(guessShape('Baggy Chino Shorts'), 7);
});

test('3D proportions follow measurements within limits', () => {
  const s = shapeFromBody({ chest: 43, waist: 50, height: 70 });
  assert.equal(s.height, 1);
  assert.ok(s.chest > 1.09 && s.chest < 1.11);
  assert.equal(s.waist, 1.15);
});

test('only public web addresses can be fetched', () => {
  assert.equal(isPublicAddress('8.8.8.8'), true);
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '192.168.1.1',
    '172.20.0.1',
    '169.254.169.254',
    '100.100.1.1',
    '::1',
    'fd00::1',
    '::ffff:127.0.0.1',
  ])
    assert.equal(isPublicAddress(ip), false, ip);
  assert.throws(() => checkUrl('file:///etc/passwd'));
  assert.throws(() => checkUrl('http://127.0.0.1/'));
  assert.throws(() => checkUrl('https://example.com:8443/'));
});
