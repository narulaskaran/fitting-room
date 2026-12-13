// Comparisons use only user-entered dimensions. All stored lengths are inches.
export const fields = [
  [
    ['Chest width', 'Shoulders', 'Length'],
    ['Chest', 'Waist', 'Height'],
  ],
  [
    ['Waist width', 'Inseam', 'Thigh width'],
    ['Waist', 'Hip', 'Inseam'],
  ],
  [
    ['Length', 'Width'],
    ['Foot length', 'Foot width'],
  ],
];
export const letters = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];
export function labels(id, selected = '') {
  if (id >= 8) return Array.from({ length: 21 }, (_, i) => String(6 + i / 2));
  if (id < 4 || id === 7) return letters;
  const inseam = selected.split('×')[1] || '34';
  return Array.from({ length: 21 }, (_, i) => i + 26 + '×' + inseam);
}
export const clean = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export function evaluate(rows, target, mode) {
  return rows.map(({ name, values }) => {
    let n = 0,
      miss = 0,
      delta = 0;
    const results = target.map((v, i) => {
      const lo = values[i]?.[0],
        hi = values[i]?.[1];
      if (!(v > 0) || !(lo > 0) || (mode && !(hi >= lo))) return null;
      n++;
      const diff = mode ? (v < lo ? v - lo : v > hi ? v - hi : 0) : lo - v;
      if (Math.abs(diff) > 1e-6) miss++;
      delta += Math.abs(diff);
      return diff;
    });
    return { name, n, miss, delta, results };
  });
}
export function measured(item, group) {
  const c = item.chart;
  if (!c) return {};
  const names = fields[group][c.mode];
  const refs = JSON.parse(localStorage.getItem('measurements-v1') || '{}');
  const source = refs[c.mode ? 'body' : 'favorite' + item.id] || {};
  const targets = names.map((n) => source[n]);
  const rows = c.rows[c.mode];
  const all = evaluate(rows, targets, c.mode);
  const i = rows.findIndex((r) => r.name.toLowerCase() === item.size.toLowerCase());
  const ranked = all.filter((r) => r.name && r.n === names.length).sort((a, b) => a.delta - b.delta);
  const best = ranked.filter((r) => (c.mode ? !r.miss : r.delta === ranked[0].delta));
  const summary = best.length
    ? best.map((r) => r.name).join(' or ') + (c.mode ? ' within the body chart' : ' closest to your favorite')
    : ranked.length
      ? 'No complete match in the chart'
      : '';
  if (i < 0 || !all[i].n) return { summary };
  const info = all[i];
  const relative = info.results.map((d, k) => (d == null ? null : d / targets[k]));
  const delta = info.results
    .map((d, k) => {
      if (d == null) return '';
      const amount = Number((d * (c.unit === 'cm' ? 2.54 : 1)).toFixed(2));
      if (c.mode)
        return (
          names[k] +
          (amount === 0 ? ' in range' : ' ' + Math.abs(amount) + c.unit + (amount > 0 ? ' above' : ' below'))
        );
      return names[k] + ' ' + (amount > 0 ? '+' : '') + amount + c.unit;
    })
    .filter(Boolean)
    .join(' · ');
  return { summary, delta: item.size + ' · ' + delta, relative: c.mode ? null : relative };
}

export function advice(item, group, profile) {
  const ref = profile.items[item.ref];
  if (ref && ref[0] === item.id) {
    const size = ref[3],
      same = size === item.size;
    const confirmed = ref[4] === 'Fits well' && same;
    return [
      confirmed
        ? 'Confirmed fit · ' + size
        : !same && size !== 'Unknown'
          ? 'Different size · ' + item.size
          : ref[1] + ' · ' + ref[4],
      ref[2] +
        '. ' +
        (size === 'Unknown'
          ? 'Size unconfirmed. '
          : same
            ? 'Recorded size ' + size + '. '
            : 'History for ' + size + ' · ' + ref[4] + '. No verdict for ' + item.size + '. ') +
        ref[5],
    ];
  }
  let note = item.id === 7 ? profile.shorts : profile.notes[group];
  if (group === 0 && item.id === 2 && profile.teeTip) note = profile.teeTip;
  if (group === 0 && item.size === 'S' && profile.smallTip) note = profile.smallTip;
  return [
    'Starting point · ' + (item.id === 7 ? profile.defaults?.[2] || 'Shorts' : profile.baseline[group]),
    note,
  ];
}

export function chart(item, group, ui) {
  const { body, save } = ui;
  const chart = structuredClone(item.chart || { mode: 1, rows: [], unit: 'in' });
  const defaults = labels(item.id, item.size),
    at = defaults.indexOf(item.size);
  for (const mode of [0, 1]) {
    chart.rows[mode] ??= defaults
      .slice(
        Math.max(0, Math.min(at - 1, defaults.length - 3)),
        Math.max(3, Math.min(at + 2, defaults.length)),
      )
      .map((name) => ({ name, values: [] }));
  }
  const refs = JSON.parse(localStorage.getItem('measurements-v1') || '{}');
  const key = () => (chart.mode ? 'body' : 'favorite' + item.id);
  const factor = () => (chart.unit === 'cm' ? 2.54 : 1);
  const show = (x) => (x ? Number((x * factor()).toFixed(2)) : '');
  const names = () => fields[group][chart.mode];
  const rows = () => chart.rows[chart.mode];
  const targets = () => names().map((name) => refs[key()]?.[name]);
  const input = (v, id, desc, placeholder = '—') =>
    `<input type="number" inputmode="decimal" aria-label="${clean(desc)}" min="0.01" max="400" step="any" placeholder="${placeholder}" data-measure="${id}" value="${show(v)}">`;
  function draw() {
    const m = chart.mode;
    body.innerHTML = `<div class="between"><div class="segments"><button id="bodymode" class="${m ? 'on' : ''}">Body chart</button><button id="flatmode" class="${!m ? 'on' : ''}">Item measurements</button></div>
    <button id="unit" class="outline">${chart.unit} ⇄</button></div>
    <p>${m ? 'Enter your measurements and the body ranges on the retailer’s size chart. Single value? Repeat it in both boxes.' : 'Lay a favorite piece flat. Use flat widths, not circumference. Match the same points on the listing. For matching size labels, width and length ratios adjust the 3D preview within a limited range.'} Leave unknowns blank.</p>
    <h3>${m ? 'Your body' : 'Your favorite piece'} · ${chart.unit}</h3>
    <div class="three">${names()
      .map((n, i) => `<label>${n}${input(targets()[i], 'ref,' + i, n)}</label>`)
      .join('')}</div>
    <h3>Store sizes · ${chart.unit}</h3>
    ${rows()
      .map(
        (
          row,
          j,
        ) => `<div class="rowitem"><div class="between"><input aria-label="Size label" style="width:94px" maxlength="15" data-name="${j}" value="${clean(row.name)}"><button data-remove="${j}">Remove</button></div>
    <div class="three">${names()
      .map(
        (n, i) =>
          `<label>${n}${input(row.values[i]?.[0], [j, i, 0], row.name + ' ' + n, m ? 'Min' : '—')}${m ? input(row.values[i]?.[1], [j, i, 1], row.name + ' ' + n + ' maximum', 'Max') : ''}</label>`,
      )
      .join('')}</div></div>`,
      )
      .join('')}
    <button id="addrow" class="link">+ Add size</button><div id="results" class="notice"></div>
    <small>Measurements stay in this browser. Save the look to keep its chart. The model is an approximate preview.</small><button id="keep" class="wide primary">Keep comparison</button>`;
    body.querySelector('#bodymode').onclick = () => {
      chart.mode = 1;
      draw();
    };
    body.querySelector('#flatmode').onclick = () => {
      chart.mode = 0;
      draw();
    };
    body.querySelector('#unit').onclick = () => {
      chart.unit = chart.unit === 'cm' ? 'in' : 'cm';
      draw();
    };
    body.querySelector('#addrow').onclick = () => {
      rows().push({ name: '', values: [] });
      draw();
    };
    body.querySelectorAll('[data-remove]').forEach(
      (b) =>
        (b.onclick = () => {
          rows().splice(+b.dataset.remove, 1);
          draw();
        }),
    );
    body.querySelectorAll('input').forEach(
      (el) =>
        (el.oninput = () => {
          if (el.dataset.name !== undefined) rows()[+el.dataset.name].name = el.value.trim();
          else {
            const [j, i, k] = el.dataset.measure.split(',');
            const v = el.validity.valid && +el.value > 0 ? +el.value / factor() : null;
            if (j === 'ref') {
              refs[key()] ??= {};
              refs[key()][names()[i]] = v;
            } else {
              rows()[j].values[i] ??= [];
              rows()[j].values[i][k] = v;
            }
          }
          result();
        }),
    );
    body.querySelector('#keep').onclick = () => {
      localStorage.setItem('measurements-v1', JSON.stringify(refs));
      item.chart = chart;
      save();
    };
    result();
  }
  function result() {
    const all = evaluate(rows(), targets(), chart.mode);
    const valid = all.filter((r) => r.name && r.n);
    const full = valid.filter((r) => r.n === names().length).sort((a, b) => a.delta - b.delta);
    const best = full[0];
    let title = 'Enter matching values to compare';
    if (valid.length) title = 'Partial comparison · check missing fields';
    if (best)
      title = chart.mode
        ? best.miss
          ? 'No complete match'
          : full
              .filter((r) => !r.miss)
              .map((r) => r.name)
              .join(' or ') + ' within chart'
        : full
            .filter((r) => Math.abs(r.delta - best.delta) < 1e-6)
            .map((r) => r.name)
            .join(' or ') + ' closest to your reference';
    const warning = chart.mode && rows().some((r) => r.values.some((v) => v?.[1] && v[0] > v[1]));
    const previewable = valid.filter(
      (r) =>
        labels(item.id, r.name).includes(r.name) &&
        (!r.name.includes('×') || /×(2[6-9]|3[0-8])$/.test(r.name)) &&
        r.name !== item.size,
    );
    body.querySelector('#results').innerHTML =
      `<h3>${clean(title)}</h3>${warning ? '<p>Minimum exceeds maximum. That range is excluded.</p>' : ''}
      ${valid.map((r) => `<p><b>${clean(r.name)}</b> · ${r.results.map((v, i) => (v == null ? names()[i] + ' ?' : names()[i] + ' ' + (Math.abs(v) < 1e-6 ? (chart.mode ? 'in range' : 'same') : chart.mode ? show(Math.abs(v)) + chart.unit + (v > 0 ? ' above' : ' below') : (v > 0 ? '+' : '') + show(v) + chart.unit))).join(' · ')}</p>`).join('')}
      <small>${chart.mode ? 'Above or below refers to your body relative to the size range.' : 'Differences are listing minus favorite. Closest uses total absolute difference.'} Only complete rows qualify for a match.</small>
      <div class="between">${previewable.map((r) => `<button data-wear="${clean(r.name)}" class="link">Try ${clean(r.name)}</button>`).join('')}</div>`;
    body.querySelectorAll('[data-wear]').forEach(
      (b) =>
        (b.onclick = () => {
          item.size = b.dataset.wear;
          body.querySelector('#keep').click();
        }),
    );
  }
  draw();
}
