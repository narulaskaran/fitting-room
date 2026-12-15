// Size-chart normalization and size recommendations. Pure functions shared by
// the server (product extraction) and the browser (live suggestions).
// All normalized lengths are inches.

export const styles = [
  'Knit polo',
  'Crewneck',
  'T-shirt',
  'Polo',
  'Trousers',
  'Chinos',
  'Jeans',
  'Shorts',
  'Court',
  'Suede',
  'Black sole',
  'Two-tone',
];
export const letters = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];
export const groupOf = (id) => Math.floor(id / 4);

// Body measurement keys and the labels used in local storage.
export const bodyFields = {
  height: 'Height',
  chest: 'Chest',
  waist: 'Waist',
  hip: 'Hip',
  inseam: 'Inseam',
  foot: 'Foot length',
  footWidth: 'Foot width',
};
// What a suggestion needs for each group, most important first.
export const needs = [['chest', 'waist', 'height'], ['waist', 'hip', 'inseam'], ['foot']];

const fractions = {
  '¼': 0.25,
  '½': 0.5,
  '¾': 0.75,
  '⅛': 0.125,
  '⅜': 0.375,
  '⅝': 0.625,
  '⅞': 0.875,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
};

// "38-40", "38 – 40", "32⅞", "32 7/8", "38 to 40", "40.5" → [lo, hi]
export function parseMeasure(text) {
  const s = String(text ?? '')
    .replace(/[⁄∕]/g, '/')
    .replace(/(\d)\s*([¼½¾⅛⅜⅝⅞⅓⅔])/g, (_, d, f) => d + (fractions[f] + '').slice(1))
    .replace(/^([¼½¾⅛⅜⅝⅞⅓⅔])/, (f) => String(fractions[f]))
    .replace(/(\d+)\s+(\d)\/(\d{1,2})\b/g, (_, w, n, d) => String(+w + n / d))
    .replace(/,(\d)/g, '.$1');
  const nums = [...s.matchAll(/\d+(?:\.\d+)?/g)].map((m) => +m[0]);
  if (!nums.length) return null;
  const ranged = /\d\s*(?:-|–|—|to|~)\s*\d/i.test(s);
  if (ranged && nums.length >= 2 && nums[1] >= nums[0]) return [nums[0], nums[1]];
  return [nums[0], nums[0]];
}

const columnRules = [
  ['footWidth', /foot\s*width|width.*foot/i],
  ['foot', /foot|heel.?to.?toe|mondopoint|insole/i],
  ['inseam', /inseam|inside\s*leg|leg\s*length|\binside\b/i],
  ['shoulders', /shoulder/i],
  ['sleeve', /sleeve|\barm\b/i],
  ['thigh', /thigh/i],
  ['rise', /\brise\b/i],
  ['neck', /neck|collar/i],
  ['chest', /chest|bust|pit.?to.?pit|\bp2p\b|body\s*width/i],
  ['hip', /\bhips?\b|seat/i],
  ['waist', /waist/i],
  ['height', /height|\btall\b/i],
  ['weight', /weight/i],
  ['length', /length|\blong\b|\bhem\b/i],
];
export function columnKey(label) {
  for (const [key, re] of columnRules) if (re.test(label)) return key;
  return null;
}

// Treat a header as a size column when it names sizes, or when nothing else matches.
const sizeHeader = /^(size|sizes|us|us size|label|tag|alpha|men'?s?|women'?s?)\b/i;
export const looksLikeSize = (s) =>
  /^(xxs|xs|s|m|l|xl|xxl|xxxl|[2-6]xl|small|medium|large|x-?large|xx-?large|one size)\b/i.test(s.trim()) ||
  /^\d{1,2}(\.5)?(\s*(x|×|\/)\s*\d{2})?$/.test(s.trim()) ||
  /^w?\d{2}\s*(l\d{2})?$/i.test(s.trim()) ||
  /\b(XS|S|M|L|XL|XXL|[2-4]XL)\b/.test(s);

// Bring an extracted chart to inches with [lo, hi] ranges per column.
export function normalizeChart(raw) {
  const columns = (raw.columns || []).map((label) => ({ label: String(label), key: columnKey(label) }));
  let rows = (raw.rows || [])
    .filter((r) => r && String(r.size || '').trim())
    .map((r) => ({
      size: String(r.size).trim(),
      values: columns.map((_, i) => parseMeasure(r.values?.[i])),
    }));
  if (!rows.length || !columns.some((c) => c.key && c.key !== 'weight')) return null;
  const title = String(raw.title || '');
  const context = title + ' ' + columns.map((c) => c.label).join(' ');
  const garment =
    raw.kind === 'garment' ||
    (raw.kind !== 'body' && /garment|product|item|flat|laid|finished|measurements? of the/i.test(context));
  // Units: explicit label wins, then magnitudes typical of centimetres.
  const metric = (i) => {
    const label = columns[i].label + ' ' + title;
    if (/\bcm\b|centi/i.test(columns[i].label)) return true;
    if (/\b(in|inch|inches)\b|"/i.test(columns[i].label)) return false;
    if (raw.unit === 'cm' || /\bcm\b/i.test(title)) return true;
    if (raw.unit === 'in' || /\binch/i.test(label)) return false;
    const vals = rows.map((r) => r.values[i]?.[1]).filter(Boolean);
    const max = Math.max(...vals);
    const key = columns[i].key;
    const limit = { height: 90, chest: 70, waist: 62, hip: 70, inseam: 45, foot: 15, length: 50, sleeve: 45 }[
      key
    ];
    return limit ? max > limit : false;
  };
  columns.forEach((c, i) => {
    c.unit = metric(i) ? 'cm' : 'in';
    if (c.key === 'weight') return;
    // Foot "length" columns in cm are common; US/EU size columns are not lengths.
    const k = c.unit === 'cm' ? 1 / 2.54 : 1;
    for (const r of rows)
      if (r.values[i]) r.values[i] = r.values[i].map((v) => Math.round(v * k * 100) / 100);
    // Flat garment widths become circumferences so they compare with body sizes.
    if (garment && ['chest', 'waist', 'hip', 'thigh'].includes(c.key)) {
      const flat =
        /flat|half|pit|width|across/i.test(c.label) ||
        rows.every((r) => !r.values[i] || r.values[i][1] < (c.key === 'thigh' ? 16 : 28));
      if (flat) for (const r of rows) if (r.values[i]) r.values[i] = r.values[i].map((v) => v * 2);
      c.flat = flat;
    }
  });
  // Body charts with single values: split the difference between neighbouring sizes.
  if (!garment)
    columns.forEach((c, i) => {
      if (!c.key || c.key === 'weight') return;
      const vals = rows.map((r) => r.values[i]);
      if (!vals.every((v) => v && v[0] === v[1]) || vals.length < 2) return;
      const mid = vals.map((v) => v[0]);
      if (mid.some((v, j) => j && v < mid[j - 1])) return;
      rows.forEach((r, j) => {
        const prev = j ? (mid[j - 1] + mid[j]) / 2 : mid[j] - (mid[j + 1] - mid[j]) / 2;
        const next = j < mid.length - 1 ? (mid[j] + mid[j + 1]) / 2 : mid[j] + (mid[j] - mid[j - 1]) / 2;
        r.values[i] = [Math.round(prev * 100) / 100, Math.round(next * 100) / 100];
      });
      c.estimated = true;
    });
  rows = rows.filter((r) => r.values.some(Boolean));
  if (!rows.length) return null;
  return { title: title.slice(0, 80), kind: garment ? 'garment' : 'body', columns, rows };
}

// Map a store's label to the label the 3D preview understands.
export function previewSize(label, id, inseam) {
  const s = String(label || '').toUpperCase();
  if (id >= 8) {
    const m = s.match(/(\d{1,2}(?:\.5)?)/);
    const n = m && +m[1];
    return n >= 6 && n <= 16 ? String(n) : null;
  }
  if (id < 4 || id === 7) {
    const words = {
      'X-SMALL': 'XS',
      'EXTRA SMALL': 'XS',
      SMALL: 'S',
      MEDIUM: 'M',
      'XX-LARGE': 'XXL',
      'X-LARGE': 'XL',
      'EXTRA LARGE': 'XL',
      LARGE: 'L',
      '2XL': 'XXL',
      XXXL: '3XL',
    };
    for (const [w, l] of Object.entries(words)) if (s.includes(w)) return l;
    const m = s.match(/\b(3XL|XXL|XL|XS|S|M|L)\b/);
    if (m) return m[1];
    // Waist-sized shorts
    if (id === 7) {
      const w = s.match(/(?<!\d)(2[6-9]|3\d|4[0-6])(?![\d.])/);
      if (w) return letters[Math.max(0, Math.min(6, Math.round((+w[1] - 27) / 3)))];
    }
    return null;
  }
  const w = s.match(/(?<!\d)(2[6-9]|3\d|4[0-6])(?![\d.])/);
  if (!w) {
    const l = previewSize(label, 0);
    const waist = l && { XS: 28, S: 30, M: 32, L: 34, XL: 36, XXL: 38, '3XL': 40 }[l];
    return waist ? waist + '×' + (inseam || 32) : null;
  }
  const len = s.match(/(?:X|×|\/|L)\s*(2[6-9]|3[0-8])\b/);
  return w[1] + '×' + (len ? len[1] : inseam || 32);
}

// Generic menswear body ranges for stores without a chart. Clearly an estimate.
const generic = {
  tops: [
    ['XS', [32, 34], [26, 28]],
    ['S', [35, 37], [28, 30]],
    ['M', [38, 40], [31, 33]],
    ['L', [41, 43], [34, 36]],
    ['XL', [44, 46], [37, 39]],
    ['XXL', [47, 49], [40, 42]],
    ['3XL', [50, 52], [43, 45]],
  ],
};
export function genericChart(group) {
  if (group === 2) return null;
  return {
    title: 'Typical menswear sizing',
    kind: 'body',
    generic: true,
    columns: [
      { label: 'Chest', key: 'chest', unit: 'in' },
      { label: 'Waist', key: 'waist', unit: 'in' },
    ],
    rows: generic.tops.map(([size, chest, waist]) => ({ size, values: [chest, waist] })),
  };
}

const distance = (v, [lo, hi]) => (v < lo ? lo - v : v > hi ? v - hi : 0);
const fmt = (n) => (Math.round(n * 10) / 10).toString();
const ease = { 0: { fitted: 2.5, regular: 4, relaxed: 6 }, 1: { fitted: 0, regular: 1, relaxed: 2 } };
const weights = [
  { chest: 3, waist: 1, height: 0.3, neck: 1, hip: 0.5 },
  { waist: 3, hip: 1.5, inseam: 0, thigh: 0.5 },
  { foot: 3, footWidth: 0.5 },
];

// Fit notes in the listing that nudge a size up or down.
export function noteBias(notes = []) {
  const text = notes.join(' ').toLowerCase();
  if (/runs? (small|short|tight|narrow)|size up|order (a|one) size up|snug fit/.test(text)) return 1;
  if (/runs? (large|big|long|generous)|size down|order (a|one) size down|roomy/.test(text)) return -1;
  return 0;
}

function rankBody(chart, body, group) {
  const w = weights[group];
  return chart.rows.map((row) => {
    let score = 0,
      used = 0,
      inside = 0;
    const parts = [];
    chart.columns.forEach((c, i) => {
      const v = body[c.key];
      const range = row.values[i];
      if (!range || !(v > 0) || !w[c.key]) return;
      const d = distance(v, range);
      score += d * w[c.key];
      used++;
      if (!d) inside++;
      parts.push({ key: c.key, label: c.label, d, range, v, signed: v < range[0] ? -d : d });
    });
    return { size: row.size, score, used, inside, parts };
  });
}

function rankGarment(chart, body, group, pref, favorite, learned = {}) {
  return chart.rows.map((row) => {
    let score = 0,
      used = 0;
    const parts = [];
    chart.columns.forEach((c, i) => {
      const g = row.values[i]?.[0];
      if (!(g > 0)) return;
      if (favorite && favorite[c.key] > 0) {
        const d = g - favorite[c.key];
        score += Math.abs(d) * (c.key === 'chest' || c.key === 'waist' ? 2 : 1);
        used++;
        parts.push({ key: c.key, label: c.label, room: d, favorite: true });
        return;
      }
      if (favorite) return;
      const v = body[c.key];
      if (!(v > 0)) return;
      if (c.key === 'chest' && group === 0) {
        const room = g - v;
        score += Math.abs(room - (learned.chest ?? ease[0][pref])) * 2 + (room < 0 ? 6 : 0);
        used++;
        parts.push({ key: c.key, label: c.label, room });
      } else if (c.key === 'waist' && group === 1) {
        const room = g - v;
        score += Math.abs(room - (learned.waist ?? ease[1][pref])) * 3 + (room < -0.5 ? 6 : 0);
        used++;
        parts.push({ key: c.key, label: c.label, room });
      } else if (c.key === 'hip' && group === 1) {
        const room = g - v;
        score += room < 1 ? (1 - room) * 1.5 : 0;
        used++;
        parts.push({ key: c.key, label: c.label, room });
      }
    });
    return { size: row.size, score, used, inside: 0, parts };
  });
}

function nearestBy(list, value, pref, step) {
  if (!list.length) return null;
  const target = pref === 'relaxed' ? value + step / 2 : pref === 'fitted' ? value - step / 4 : value;
  return list.reduce((a, b) => (Math.abs(b.n - target) < Math.abs(a.n - target) ? b : a));
}

/**
 * Suggest a size for one product.
 * product: { charts, sizes, fitNotes, brand }, body: inches keyed by bodyFields,
 * favorite: flat favorite-garment measurements keyed like chart columns (optional),
 * history: [[id, brand, name, size, verdict, note], ...]
 */
export function recommend({
  product,
  id,
  body = {},
  pref = 'regular',
  favorite = null,
  history = [],
  brandRules = [],
  baseline = [],
  learned = {},
}) {
  const group = groupOf(id);
  const charts = (product.charts || []).filter(Boolean);
  const sizes = product.sizes || [];
  const reasons = [];
  const missing = needs[group].slice(0, 1).filter((k) => !(body[k] > 0));
  const bias = noteBias(product.fitNotes);
  const normalize = (value) =>
    String(value || '')
      .toLowerCase()
      .replace(/\s/g, '')
      .replaceAll('×', 'x');
  const brand = normalize(product.brand);
  const category = (shape) => (shape === 7 ? 'shorts' : ['tops', 'pants', 'shoes'][groupOf(shape)]);
  const matches = (r) => brand && normalize(r.brand) === brand && r.category === category(id);
  const rules = brandRules.filter(matches);
  const past = history.filter(
    (r) => r && matches({ brand: r[1], category: category(r[0]) }) && normalize(r[4]) !== 'unconfirmed',
  );
  for (const r of rules) reasons.push(`${r.brand} · ${r.confidence} confidence: ${r.rule}`);
  const result = {
    reasons,
    missing,
    method: null,
    size: null,
    preview: null,
    confidence: 'low',
    alternate: null,
    ranking: [],
  };

  const finish = (size, extra = {}) => {
    Object.assign(result, extra, { size });
    result.preview = size
      ? previewSize(size, id, body.inseam ? String(Math.round(body.inseam)) : undefined)
      : null;
    for (const r of past) {
      const same = result.size && String(r[3]).toLowerCase() === String(result.size).toLowerCase();
      reasons.push(
        `Your history: ${r[1]} ${r[2]} ${r[3] && r[3] !== 'Unknown' ? 'in ' + r[3] : '(size unknown)'} · ${r[4]}${same ? ' (same size)' : ''}`,
      );
    }
    if (bias > 0) reasons.push('The listing says it runs small or suggests sizing up.');
    if (bias < 0) reasons.push('The listing says it runs large or suggests sizing down.');
    return result;
  };

  const ordered = (list) => {
    const index = (s) => {
      const p = previewSize(s, id) || s;
      const li = letters.indexOf(p);
      return li >= 0 ? li : parseFloat(p) || 0;
    };
    return list.slice().sort((a, b) => index(a.size) - index(b.size));
  };

  // 1. Body chart from the store
  const bodyChart = charts.find((c) => c.kind === 'body');
  const garmentChart = charts.find((c) => c.kind === 'garment');
  const pick = (ranked, method, chart) => {
    const usable = ordered(ranked.filter((r) => r.used));
    if (!usable.length) return false;
    const best = Math.min(...usable.map((r) => r.score));
    let ties = usable.filter((r) => r.score - best < 0.25);
    // Between two sizes: listing notes first, then the wearer's preference
    let choice = ties[0];
    if (ties.length > 1) {
      const dir = bias || (pref === 'relaxed' ? 1 : pref === 'fitted' ? -1 : 0);
      choice = dir > 0 ? ties[ties.length - 1] : dir < 0 ? ties[0] : ties[Math.floor((ties.length - 1) / 2)];
    } else if (bias && best > 0) {
      const i = usable.indexOf(choice);
      const next = usable[i + bias];
      if (next && next.score - best < 1.5) choice = next;
    }
    const i = usable.indexOf(choice);
    const neighbours = [usable[i - 1], usable[i + 1]].filter((r) => r && r.score - choice.score < 1);
    const alternate = neighbours.sort((a, b) => a.score - b.score)[0] || null;
    const confidence =
      method === 'generic'
        ? 'low'
        : choice.score === 0 && choice.used >= 1
          ? alternate
            ? 'medium'
            : 'high'
          : choice.score < 2
            ? 'medium'
            : 'low';
    result.ranking = usable.map((r) => ({
      size: r.size,
      score: Math.round(r.score * 100) / 100,
      parts: r.parts,
    }));
    for (const p of choice.parts) {
      if ('room' in p) {
        reasons.push(
          p.favorite
            ? `${p.label}: ${p.room === 0 ? 'same as' : fmt(Math.abs(p.room)) + 'in ' + (p.room > 0 ? 'more than' : 'less than')} your favorite`
            : `${p.label}: about ${fmt(p.room)}in of room over your ${fmt(body[p.key])}in ${bodyFields[p.key]?.toLowerCase() || p.key}`,
        );
      } else {
        reasons.push(
          p.d === 0
            ? `Your ${bodyFields[p.key]?.toLowerCase() || p.key} ${fmt(p.v)}in is within ${fmt(p.range[0])}–${fmt(p.range[1])}in`
            : `Your ${bodyFields[p.key]?.toLowerCase() || p.key} ${fmt(p.v)}in is ${fmt(p.d)}in ${p.signed > 0 ? 'above' : 'below'} the ${fmt(p.range[0])}–${fmt(p.range[1])}in range`,
        );
      }
    }
    if (alternate)
      reasons.push(
        `${alternate.size} is also close. ${pref === 'fitted' ? 'You prefer a closer fit.' : pref === 'relaxed' ? 'You prefer a relaxed fit.' : 'Pick by the fit you prefer.'}`,
      );
    finish(choice.size, { method, confidence, alternate: alternate?.size || null, chart: chart.title });
    return true;
  };

  if (
    favorite &&
    garmentChart &&
    pick(rankGarment(garmentChart, body, group, pref, favorite), 'your favorite piece', garmentChart)
  )
    return result;
  if (bodyChart && pick(rankBody(bodyChart, body, group), 'store body chart', bodyChart)) {
    if (garmentChart && body.chest > 0 && group === 0) {
      const i = garmentChart.columns.findIndex((c) => c.key === 'chest');
      const row = garmentChart.rows.find(
        (r) =>
          r.size === result.size ||
          (previewSize(r.size, id) && previewSize(r.size, id) === previewSize(result.size, id)),
      );
      if (i >= 0 && row?.values[i])
        reasons.push(
          `Garment chest ${fmt(row.values[i][0])}in · about ${fmt(row.values[i][0] - body.chest)}in of room`,
        );
    }
    return result;
  }
  if (
    garmentChart &&
    pick(rankGarment(garmentChart, body, group, pref, null, learned), 'garment measurements', garmentChart)
  ) {
    if (learned.chest != null || learned.waist != null)
      reasons.push('Uses the room you liked in earlier fit checks.');
    return result;
  }

  // 2. No usable chart. Waist sizes and shoe sizes follow simple conventions.
  if (group === 1 && body.waist > 0) {
    const waists = sizes
      .map((s) => ({ size: s, n: +(String(s).match(/(?<!\d)(2[6-9]|3\d|4[0-6])(?![\d.])/)?.[1] || NaN) }))
      .filter((s) => s.n > 0);
    if (waists.length) {
      const best = nearestBy(waists, body.waist + (bias > 0 ? 1 : bias < 0 ? -1 : 0), pref, 2);
      reasons.push(
        `Waist sizes usually match your ${fmt(body.waist)}in natural waist. No store chart was found.`,
      );
      if (body.inseam > 0) reasons.push(`Choose an inseam near ${Math.round(body.inseam)}in.`);
      return finish(best.size, { method: 'waist size', confidence: 'medium' });
    }
  }
  if (group === 2 && body.foot > 0) {
    const us = Math.round((3 * body.foot - 22 + (bias > 0 ? 0.5 : bias < 0 ? -0.5 : 0)) * 2) / 2;
    const avail = sizes
      .map((s) => ({ size: s, n: parseFloat(String(s).match(/\d+(\.5)?/)?.[0]) }))
      .filter((s) => s.n > 0);
    const best = avail.length ? nearestBy(avail, us, pref, 0.5) : { size: String(us) };
    reasons.push(
      `A ${fmt(body.foot)}in foot is about a US men's ${us} on the Brannock scale. No store chart was found.`,
    );
    return finish(best.size, { method: 'foot length', confidence: 'medium' });
  }
  // An exact try-on can override a general rule. A single other style cannot.
  const labels = sizes.length ? sizes : (bodyChart || garmentChart)?.rows.map((r) => r.size) || [];
  const pants = (s) => normalize(s).match(/^w?(\d{2})(?:(?:x|\/|l)(\d{2}))?$/);
  const available = (size) => {
    if (!size || normalize(size) === 'unknown') return null;
    if (!labels.length) return size;
    const exact = labels.find((s) => normalize(s) === normalize(size));
    if (exact) return exact;
    if (group === 1 && id !== 7) {
      const parts = pants(size);
      if (!parts) return null;
      const sameWaist = labels.filter((s) => pants(s)?.[1] === parts[1]);
      return sameWaist.find((s) => pants(s)[2] === parts[2]) || sameWaist.find((s) => !pants(s)[2]);
    }
    const key = previewSize(size, id);
    return key && labels.find((s) => previewSize(s, id) === key);
  };
  const good = past.filter((r) => ['fitswell', 'liked'].includes(normalize(r[4])) && available(r[3]));
  const exact = good.findLast((r) => r[2] && normalize(r[2]) === normalize(product.name));
  if (exact) return finish(available(exact[3]), { method: 'fit history', confidence: 'medium' });
  const rule = rules.find((r) => available(r.size));
  if (rule) return finish(available(rule.size), { method: 'brand rule', confidence: rule.confidence });
  if (
    new Set(good.map((r) => normalize(r[2]))).size >= 2 &&
    new Set(good.map((r) => normalize(r[3]))).size === 1
  )
    return finish(available(good[0][3]), { method: 'fit history', confidence: 'medium' });
  const usual = baseline[category(id)] ?? (id === 7 ? null : baseline[group]);
  if (missing.length && usual) {
    const candidates = usual.split(/\s*[-–—]\s*/).map((label) => {
      if (group === 1 && id !== 7) {
        const pair = label.split(',')[0].trim();
        return pants(pair) ? pair : previewSize(pair, 0);
      }
      return previewSize(label, id);
    });
    const [size, alternate = null] = [...new Set(candidates.map(available).filter(Boolean))];
    if (size) {
      const key = missing[0],
        field = bodyFields[key].toLowerCase();
      reasons.unshift(
        `Your usual ${category(id)} size is ${usual}. Add your ${field} for a ${charts.length ? 'chart-based pick' : 'closer estimate'}.`,
      );
      if (garmentChart && alternate) {
        const col = garmentChart.columns.findIndex((c) => c.key === key);
        const value = (label) => garmentChart.rows.find((r) => available(r.size) === label)?.values[col]?.[0];
        const a = value(size),
          b = value(alternate);
        if (a && b)
          reasons.splice(
            1,
            0,
            `${alternate} measures ${fmt(b)} in at the ${field} vs ${fmt(a)} in for ${size}.`,
          );
      }
      const inseam = group === 1 && pants(candidates[0])?.[2];
      const suggestion = finish(size, { method: 'usual size', alternate });
      if (inseam && !body.inseam) suggestion.preview = previewSize(size, id, inseam);
      return suggestion;
    }
  }
  // 4. Generic chart for letter sizes
  const g = genericChart(group);
  if (g && (group === 0 || id === 7) && (!sizes.length || sizes.some((s) => previewSize(s, 0)))) {
    const ok = !charts.length && pick(rankBody(g, body, id === 7 ? 1 : 0), 'generic', g);
    if (ok) {
      reasons.unshift('No store size chart was found. This uses typical menswear ranges; check the listing.');
      // Prefer the store's own label for the generic letter.
      const match = sizes.find((s) => previewSize(s, 0) === result.size);
      if (match) result.size = match;
      return result;
    }
  }
  return finish(null, { method: null });
}

// Convert extracted charts to the per-item comparison format used by fit.js.
export function itemChart(charts, id) {
  const group = groupOf(id);
  if (group === 2) return null;
  const want = [
    [
      ['chest', 'shoulders', 'length'],
      ['chest', 'waist', 'height'],
    ],
    [
      ['waist', 'inseam', 'thigh'],
      ['waist', 'hip', 'inseam'],
    ],
  ][group];
  const out = { mode: 1, unit: 'in', rows: [[], []] };
  let any = false;
  for (const mode of [0, 1]) {
    const chart = (charts || []).find((c) => c.kind === (mode ? 'body' : 'garment'));
    if (!chart) continue;
    out.rows[mode] = chart.rows.map((row) => ({
      name: previewSize(row.size, id) || row.size,
      values: want[mode].map((key) => {
        const i = chart.columns.findIndex((c) => c.key === key);
        const v = i >= 0 && row.values[i];
        if (!v) return [];
        // Garment comparisons in fit.js use flat widths.
        const half = !mode && ['chest', 'waist', 'thigh'].includes(key);
        return mode ? [v[0], v[1]] : [half ? v[0] / 2 : v[0]];
      }),
    }));
    any = true;
  }
  if (!any) return null;
  out.mode = out.rows[1].length ? 1 : 0;
  return out;
}

const shapeRules = [
  [11, /two.?tone/],
  [9, /suede/],
  [10, /black sole|gum sole|lug sole/],
  [8, /sneaker|trainer|shoe|runner|court|loafer|boot|derby|oxford shoe|plimsoll/],
  [7, /\bshorts?\b|trunks/],
  [6, /jean|denim/],
  [5, /chino|khaki/],
  [4, /trouser|\bpants?\b|slacks|jogger|sweatpant|cargo/],
  [0, /(knit|sweater).{0,20}polo|polo.{0,20}(knit|sweater)/],
  [3, /polo|rugby/],
  [1, /crew.?neck|sweater|sweatshirt|jumper|cardigan|hoodie|pullover|knitwear|merino/],
  [2, /t-?shirt|\btees?\b|tank|henley|long.?sleeve/],
  [3, /shirt|oxford|overshirt|flannel|button|jacket|blazer|chore coat|camp collar/],
];
export function guessShape(text) {
  const s = String(text || '').toLowerCase();
  for (const [id, re] of shapeRules) if (re.test(s)) return id;
  return null;
}

// ---------- Learning from fit checks ----------
// A fit check: { garment: { chest, waist, ... } inches for the worn size, result: { areas, estimates, shape } }

// Blend entered measurements with estimates from fit checks. Entered values win.
export function bodyModel(entered = {}, checks = []) {
  const estimates = {};
  for (const c of checks)
    for (const e of c.result?.estimates || []) {
      if (!(e.value > 0)) continue;
      const spread = Math.max(0.5, (e.high || e.value) - (e.low || e.value));
      const slot = (estimates[e.measure] ??= { sum: 0, weight: 0, n: 0, low: Infinity, high: 0 });
      slot.sum += e.value / spread;
      slot.weight += 1 / spread;
      slot.n++;
      slot.low = Math.min(slot.low, e.low || e.value);
      slot.high = Math.max(slot.high, e.high || e.value);
    }
  const values = {},
    sources = {};
  for (const [k, v] of Object.entries(estimates)) {
    v.value = Math.round((v.sum / v.weight) * 10) / 10;
    delete v.sum;
    delete v.weight;
  }
  for (const k of Object.keys(bodyFields)) {
    if (entered[k] > 0) {
      values[k] = entered[k];
      sources[k] = 'entered';
    } else if (estimates[k]) {
      values[k] = estimates[k].value;
      sources[k] = 'fit checks';
    }
  }
  return { values, sources, estimates };
}

// The ease the owner liked: garment minus body where an area was judged good.
export function learnedEase(checks = [], body = {}) {
  const out = {};
  for (const [key, area] of [
    ['chest', 'chest'],
    ['waist', 'waist'],
  ]) {
    const rooms = [];
    for (const c of checks) {
      const g = c.garment?.[key];
      const fit = c.result?.areas?.find((a) => a.area === area)?.fit;
      if (!(g > 0) || !(body[key] > 0) || !fit) continue;
      const room = g - body[key];
      // Snug or relaxed checks bracket the preference without defining it.
      if (fit === 'good') rooms.push(room);
      else if (fit === 'snug' || fit === 'too tight') rooms.push(room + 1.5);
      else if (fit === 'relaxed' || fit === 'too loose') rooms.push(room - 1.5);
    }
    if (rooms.length) out[key] = Math.round((rooms.reduce((a, b) => a + b, 0) / rooms.length) * 10) / 10;
  }
  return out;
}

// Proportions for the generic mannequin from measurements. 1 means unchanged.
export const mannequin = { height: 70, chest: 39, waist: 33, hip: 39 };
export const neutralShape = { height: 1, shoulders: 1, chest: 1, waist: 1, hip: 1 };
const clampShape = (v) => Math.round(Math.max(0.85, Math.min(1.15, v || 1)) * 1000) / 1000;
export function shapeFromBody(body = {}) {
  const r = (k) => (body[k] > 0 ? body[k] / mannequin[k] : 1);
  return {
    height: clampShape(r('height')),
    shoulders: clampShape(Math.sqrt(r('chest'))),
    chest: clampShape(r('chest')),
    waist: clampShape(r('waist')),
    hip: clampShape(r('hip')),
  };
}
export function cleanShape(s = {}) {
  return Object.fromEntries(Object.keys(neutralShape).map((k) => [k, clampShape(s[k])]));
}
