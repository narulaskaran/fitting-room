import assert from 'node:assert/strict';
import test from 'node:test';
import { faceOffset, previewShape } from '../shared/weight.js';
import { fitContext, mergeProfile } from '../server/notes.js';
import { checkUrl, decode, extractListing, isPublicAddress, readProduct, tables, tableToChart, textCharts } from '../server/product.js';
import {
  bodyModel,
  guessShape,
  itemChart,
  learnedEase,
  normalizeChart,
  parseMeasure,
  previewSize,
  recommend,
  shapeFromBody,
  type FitCheckInput,
  type RecommendInput,
} from '../shared/sizing.js';
import type { BrandRule, NotesItem } from '../shared/types.js';

test('rejects storefront redirects and title-only shells at product URLs', async () => {
  const title = '<title>Sample Co Clothing</title>';
  const banner = '<meta property="og:image" content="/banner.jpg">';
  await assert.rejects(extractListing(title + banner, 'https://example.com/'), /specific product/);
  await assert.rejects(extractListing(title, 'https://example.com/items/tee'), /specific product/);
});

test('accepts lightweight listings, structured listings without photos and pasted details', async () => {
  const url = 'https://example.com/items/tee';
  const html = '<title>Plain Tee</title><meta property="og:image" content="/tee.jpg">';
  assert.equal((await extractListing(html, url)).name, 'Plain Tee');
  const structured = '<script type="application/ld+json">{"@type":"Product","name":"Plain Tee"}</script>';
  assert.equal((await extractListing(structured, url)).name, 'Plain Tee');
  assert.deepEqual((await readProduct(url, { text: 'Plain Tee' })).sources, ['pasted text']);
});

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
  })!;
  assert.equal(c.columns[0].unit, 'cm');
  const [m] = c.rows.filter((r) => r.size === 'M');
  assert.ok(m.values[0]![0] < 38.2 && m.values[0]![1] > 38.2);
});

test('flat garment widths are doubled to circumferences', () => {
  const c = normalizeChart({
    kind: 'garment',
    columns: ['Chest (flat)', 'Length'],
    rows: [
      { size: 'M', values: ['21', '29'] },
      { size: 'L', values: ['22', '30'] },
    ],
  })!;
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
  assert.equal(garment!.kind, 'garment');
  assert.deepEqual(garment!.rows[1].values[1], [30.38, 30.38]);
  assert.equal(bodyChart!.kind, 'body');
  assert.deepEqual(
    bodyChart!.rows.map((r) => r.size),
    ['S', 'M', 'L'],
  );
  assert.equal(bodyChart!.columns[1].key, 'waist');
});

test('pasted text charts are read', () => {
  const [c] = textCharts('Size guide\nSize\tChest\tWaist\nS\t35-37\t29-31\nM\t38-40\t32-34\nL\t41-43\t35-37');
  assert.equal(c.rows.length, 3);
  assert.deepEqual(c.rows[1].values[0], [38, 40]);
});

test('pasted Markdown charts skip the alignment row', () => {
  const [chart] = textCharts('| Size | Chest | Waist |\n| :--- | ---: | --- |\n| S | 36 | 30 |\n| M | 38 | 31-33 |');
  assert.deepEqual(chart.rows.map((row) => row.size), ['S', 'M']);
  assert.deepEqual(chart.rows[1].values[1], [31, 33]);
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

test('fit history for the same item informs a chartless suggestion', () => {
  const r = recommend({
    product: { brand: 'Acme', name: 'Tee', sizes: ['M', 'L'] },
    id: 2,
    body: {},
    history: [[1, 'Acme', 'Tee', 'L', 'Fits well', '']],
  });
  assert.equal(r.size, 'L');
  assert.equal(r.method, 'fit history');
});

test('fit checks refine body estimates and the preferred ease', () => {
  const checks: FitCheckInput[] = [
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
  assert.ok(model.values.chest! > 41 && model.values.chest! < 41.5);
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
  const c = itemChart(product.charts, 1)!;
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
    // The same host written as hex, and forms that tunnel or translate to one.
    '::ffff:7f00:1',
    '::ffff:0:127.0.0.1',
    '::7f00:1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '2001::1',
    '2001:0:1::1',
    '2001:0000:1::1',
    '2001:db8::1',
    'fe80::1',
    'ff02::1',
  ]) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  assert.equal(isPublicAddress('2001:4860:4860::8888'), true);
  assert.throws(() => checkUrl('http://[::ffff:7f00:1]/'));
  assert.throws(() => checkUrl('file:///etc/passwd'));
  assert.throws(() => checkUrl('http://127.0.0.1/'));
  assert.throws(() => checkUrl('https://example.com:8443/'));
});

test('only explicit rules for this brand and category can select an available label', () => {
  const rule: BrandRule = {
    brand: 'Test Co',
    category: 'pants',
    rule: 'Prefer long',
    size: '30×32',
    confidence: 'medium',
  };
  const input: RecommendInput = { id: 5, product: { brand: 'testco', sizes: ['30x32'] }, brandRules: [rule] };
  const result = recommend(input);
  assert.equal(result.size, '30x32');
  assert.equal(result.confidence, 'medium');
  assert.match(result.reasons.join(' '), /Prefer long/);
  for (const change of [
    { brand: 'Test' },
    { category: 'shorts' as const },
    { size: '32×34' },
    { size: '' },
  ]) {
    assert.equal(recommend({ ...input, brandRules: [{ ...rule, ...change }] }).size, null);
  }
});

test('one-off and unconfirmed history cannot set a general size', () => {
  const input: RecommendInput = {
    product: { brand: 'Test' },
    id: 2,
    history: [
      [2, 'Test', 'First', 'M', 'liked'],
      [1, 'Test', 'Second', 'M', 'unconfirmed'],
    ],
  };
  assert.equal(recommend(input).size, null);
  assert.equal(recommend(input).reasons.length, 1);
  (input.history![1] as unknown as string[])[4] = 'Fits well';
  assert.equal(recommend(input).size, 'M');
});

test('Notes merge preserves original history and scopes fit context to confirmed same-brand records', () => {
  const base = { items: [[1, 'Sample Co', 'Plain Tee', 'M', 'Fits well']] as RecommendInput['history'] };
  const first: NotesItem = {
    brand: 'SampleCo',
    name: 'plain TEE',
    category: 'tops',
    shape: 'T-shirt',
    size: 'M',
    verdict: 'liked',
    note: '',
  };
  const notes = {
    sizes: {},
    brand_rules: [
      { brand: 'SampleCo', category: 'tops' as const, rule: '', confidence: 'medium' as const, size: '' },
      { brand: 'Another', category: 'tops' as const, rule: '', confidence: 'medium' as const, size: '' },
    ],
    items: [first, { ...first, name: 'New', verdict: 'unconfirmed' as const }, { ...first, brand: 'Another' }],
  };
  const result = mergeProfile(base, notes, 'Notes');
  assert.equal(base.items!.length, 1);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[1][10], 'Notes');
  assert.equal(result.items[0][4], 'Fits well');
  const prior = fitContext(notes, 'sample co');
  assert.deepEqual(prior.items, [first]);
  assert.equal(prior.brand_rules.length, 1);
});

test('usual size matches store labels and compares garment measurements without a body profile', () => {
  const chart = normalizeChart({
    kind: 'garment',
    columns: ['Chest'],
    rows: [
      { size: '38 – S', values: ['39'] },
      { size: '40 – M', values: ['42'] },
    ],
  });
  const input: RecommendInput = {
    id: 2,
    baseline: ['S–M'],
    product: { sizes: ['M - 40', 'S - 38'], charts: [chart] },
  };
  const r = recommend(input);
  assert.equal(r.method, 'usual size');
  assert.equal(r.confidence, 'low');
  assert.equal(r.size, 'S - 38');
  assert.equal(r.alternate, 'M - 40');
  assert.match(r.reasons[0], /Add your chest/);
  assert.match(r.reasons[1], /42 in.*39 in/);
  input.product.sizes = ['M - 40'];
  assert.equal(recommend(input).size, 'M - 40');
  input.product.sizes = ['XS'];
  assert.equal(recommend(input).size, null);
});

test('usual sizes use exact inseams before waist-only labels and strip shoe prefixes', () => {
  const baseline = ['S', '30×32', 'M 9.5'];
  const pick = (id: number, sizes: string[]) => recommend({ id, baseline, product: { sizes } }).size;
  assert.equal(pick(5, ['30', 'W30 L30', 'W30 L32']), 'W30 L32');
  assert.equal(pick(5, ['30x30', '30']), '30');
  assert.equal(recommend({ id: 5, baseline: ['', '30×36'], product: { sizes: ['30'] } }).preview, '30×36');
  assert.equal(recommend({ id: 5, baseline: ['', 'Sample pants'], product: {} }).size, null);
  assert.equal(pick(5, ['30x30']), null);
  assert.equal(pick(8, ['9', '9.5']), '9.5');
});

test('exact fit, rule and consistent brand history take precedence over usual size', () => {
  const input: RecommendInput = {
    id: 2,
    product: { brand: 'Example', name: 'First' },
    baseline: ['XS'],
    history: [
      [2, 'Example', 'First', 'M', 'liked'],
      [2, 'Example', 'Other', 'M', 'liked'],
    ],
    brandRules: [{ brand: 'Example', category: 'tops', size: 'S', confidence: 'medium', rule: 'Size down' }],
  };
  assert.equal(recommend(input).size, 'M');
  input.product.name = 'New';
  assert.equal(recommend(input).size, 'S');
  input.brandRules![0].size = '';
  assert.equal(recommend(input).size, 'M');
  input.history!.pop();
  assert.equal(recommend(input).size, 'XS');
});


test('weight preview is relative, bounded and preserves the saved shape and height', () => {
  const base = Object.freeze({ height: 1.05, shoulders: 1.02, chest: 1, waist: 0.96, hip: 1 });
  assert.deepEqual(previewShape(base, 100, 100), base);
  assert.deepEqual(previewShape(base, 0, 100), base);
  assert.deepEqual(previewShape(base, 100, NaN), base);
  const larger = previewShape(base, 100, 125);
  const smaller = previewShape(base, 100, 75);
  assert.equal(larger.height, base.height);
  assert.equal(smaller.height, base.height);
  for (const key of ['shoulders', 'chest', 'waist', 'hip'] as const) {
    assert.ok(smaller[key] < base[key] && base[key] < larger[key]);
  }
  assert.deepEqual(previewShape(base, 100, 300), larger);
  assert.deepEqual(previewShape(base, 100, 1), smaller);
  assert.deepEqual(previewShape(base, 80, 100), larger);
});

test('face preview leaves the upper head, nose, smile and neck base fixed', () => {
  for (const [x, y, z] of [[0.8, 0.6, 0.8], [0, 0.4, 1], [0.3, 0.27, 0.89], [0.9, 0.3, 0.2]]) {
    assert.ok(faceOffset(x, y, z).every((d) => d === 0));
  }
  assert.ok(faceOffset(0.8, 0, 0.8, true).every((d) => d === 0));
});

test('facial volume is symmetric with distinct cheek, jaw and neck motion', () => {
  for (const y of [0.3, 0.15]) {
    const [dx, dy, dz] = faceOffset(0.75, y, 0.8);
    assert.ok(dx > 0 && dz > 0);
    assert.deepEqual(faceOffset(-0.75, y, 0.8), [-dx, dy, dz]);
  }
  assert.ok(faceOffset(0, 0.05, 0.72)[1] < 0);
  assert.ok(faceOffset(0, 0.6, 1, true)[2] > 0);
});
