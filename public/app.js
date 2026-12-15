import { show, frame, capture, ready, reshape, isDemo } from './viewer.js';
import { clean, advice, labels, chart, measured } from './fit.js';
import {
  recommend,
  itemChart,
  previewSize,
  bodyFields,
  needs,
  groupOf,
  bodyModel,
  learnedEase,
  shapeFromBody,
  cleanShape,
  neutralShape,
} from './sizing.js';
const $ = (id) => document.getElementById(id);
const icons = {
  hanger: 'M9 6a3 3 0 1 1 4.2 2.75Q12 9.2 12 11L2 17a1.3 1.3 0 0 0 .7 2.4h18.6A1.3 1.3 0 0 0 22 17l-10-6',
  ruler: 'M3 15 15 3l6 6L9 21zM6 12l2 2m1-5 3 3m0-6 2 2',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  compare: 'M9 4H4v16h5zm6 0h5v16h-5z',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  expand: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  spin: 'M7 16C-2 13 2 7 12 7s14 6 4 9H10m4-4-4 4 4 4',
  cube: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10',
  focus: 'M3 8V4h4m10 0h4v4M3 16v4h4m10 0h4v-4M7 18c0-4 10-4 10 0M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  reset: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  tee: 'M8 3 2 6l2 6 3-1v10h10V11l3 1 2-6-6-3a4 4 0 0 1-8 0z',
  pants: 'M6 3h12l2 18h-6l-2-12-2 12H4zM6 6h12',
  shoe: 'M3 10q1 2 5 1l3-4 4 5 6 3v4H3zM3 16h18m-7-5-2 2m5 0-1 1',
  close: 'M6 6l12 12M18 6 6 18',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  bag: 'M5 8h14l-1 13H6zM9 8V6a3 3 0 0 1 6 0v2',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1m2 4a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
};
const icon = (id) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[id]}"/></svg>`;
document.querySelectorAll('[data-icon]').forEach((el) => {
  el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
  if (el.title) el.setAttribute('aria-label', el.title);
});
const profile = {
  items: [],
  baseline: ['Sample top', 'Sample pants', 'Sample shoes'],
  notes: Array(3).fill('Try a size, then compare the store chart with your measurements.'),
  shorts: 'Compare waist and length with a pair you like.',
};
Object.assign(
  profile,
  await fetch('/profile', { headers: { 'X-Studio': '1' } })
    .then((r) => (r.status === 200 ? r.json() : null))
    .catch(() => null),
);
const styles = [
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
const colors = {
  Pine: '#284736',
  Ivory: '#eedfca',
  Ink: '#242425',
  Navy: '#23334c',
  Stone: '#bdab90',
  Slate: '#51575c',
  Indigo: '#304460',
  Oxblood: '#743039',
  Cocoa: '#553e30',
  White: '#faf9f6',
};
const defaults = [
  'Pine',
  'Ivory',
  'Slate',
  'Navy',
  'Ink',
  'Stone',
  'Indigo',
  'Navy',
  'White',
  'Stone',
  'Ink',
  'Navy',
];
const make = (id) => ({
  id,
  color: colors[defaults[id]],
  pattern: 'Solid',
  cut: 1,
  length: 0,
  size: (profile.defaults || ['M', '32×32', 'M', '10'])[id >= 8 ? 3 : id === 7 ? 2 : id >= 4 ? 1 : 0],
});
const initial = () => [make(0), make(5), make(8)];
let look = initial(),
  anchor = null,
  group = 0,
  toastId;
const modal = $('modal'),
  body = $('contents');
function popup(title, html = '') {
  $('title').textContent = title;
  body.innerHTML = html;
  modal.showModal();
  modal.scrollTop = 0;
}
$('dismiss').onclick = () => modal.close();
modal.addEventListener('click', (e) => {
  if (e.target === modal && e.clientX < modal.getBoundingClientRect().left) modal.close();
});
function toast(s) {
  clearTimeout(toastId);
  $('toast').textContent = s;
  $('toast').hidden = false;
  toastId = setTimeout(() => ($('toast').hidden = true), 3100);
}
const localKey = 'studio-tryons-v1';
let fitCount = profile.items.length;
const records = JSON.parse(localStorage.getItem(localKey) || '[]');
profile.items.push(...records);
function recordFit() {
  const item = look[group];
  popup(
    'Record a try-on',
    `<form id="log">
    <p>Only record pieces you have actually tried. Your notes stay in this browser and appear in My fit.</p>
    <label>Brand<input required id="brand" maxlength="42" placeholder="Brand" value="${clean(item.product?.brand || '')}"></label>
    <label>Product or style<input required id="model" maxlength="80" value="${clean(item.product?.name || item.name || '')}"></label>
    <div class="pair"><label>Size<select id="worn">${options(labels(item.id, item.size), item.size)}</select></label>
    <label>Fit<select id="verdict">${options(['Fits well', 'Too small', 'Too big', 'Too short', 'Too long', 'Mixed fit'], 'Fits well')}</select></label></div>
    <label>Notes<input id="feedback" placeholder="Room in shoulders, length, fabric…" maxlength="200"></label>
    <label>Style number · optional<input id="sku" maxlength="28" pattern="[a-zA-Z0-9]{4,28}"></label>
    <button class="primary wide">Save fit</button></form>`,
  );
  $('log').onsubmit = (e) => {
    e.preventDefault();
    const record = [
      item.id,
      $('brand').value.trim(),
      $('model').value.trim(),
      $('worn').value,
      $('verdict').value,
      $('feedback').value.trim(),
      item.color,
      $('sku').value,
      item.cut,
      ['Solid', 'Stripe', 'Check'].includes(item.pattern) ? item.pattern : 'Solid',
    ];
    records.push(record);
    localStorage.setItem(localKey, JSON.stringify(records));
    profile.items.push(record);
    item.ref = profile.items.length - 1;
    item.name = record[1] + ' ' + record[2];
    item.size = record[3];
    modal.close();
    render();
    toast('Added to My fit');
  };
}
const thumb = (id) =>
  `<span class="thumb" style="--pos:${((id % 4) * 100) / 3}% ${Math.floor(id / 4) * 50}%"></span>`;
const options = (arr, selected) =>
  arr.map((n, i) => `<option ${selected === n ? 'selected' : ''}>${clean(n)}</option>`).join('');
function update() {
  show(anchor || look, anchor ? look : null);
  $('compare').setAttribute('aria-pressed', !!anchor);
  $('compare').lastChild.nodeValue = anchor ? 'End compare' : 'Compare';
  $('comparelabel').hidden = !anchor;
  $('stage').classList.toggle('split', !!anchor);
}
function setLook(next) {
  look = next;
  render();
}
function useRef(i) {
  const [id, brand, name, size, , , , , cut, pattern] = profile.items[i];
  const item = make(id);
  Object.assign(item, {
    name: brand + ' ' + name,
    ref: i,
    color: profile.items[i][6],
    cut: i >= fitCount ? cut : cut === 2 ? 2 : 1,
    pattern: pattern || 'Solid',
  });
  if (size !== 'Unknown') item.size = size;
  group = Math.floor(id / 4);
  look[group] = item;
  modal.close();
  render();
  toast('Similar silhouette applied · colors are approximate');
}
// Saved numeric references predate sync: keep local offsets relative to the original history.
function saveReference(item) {
  const base = profile.baseCount ?? fitCount;
  const ref = item.ref;
  if (ref == null || ref < base) return { ...item };
  if (ref >= fitCount) return { ...item, ref: base + ref - fitCount };
  return { ...item, ref: undefined, notesRef: profile.items[ref].slice(1, 3) };
}
function restoreReference({ notesRef, ...item }) {
  const base = profile.baseCount ?? fitCount;
  if (notesRef) {
    const index = profile.items.findIndex((row) => row[1] === notesRef[0] && row[2] === notesRef[1]);
    item.ref = index < 0 ? undefined : index;
  } else if (item.ref >= base) item.ref += fitCount - base;
  return item;
}
const label = () => profile.notesLabel || 'your notes';
let syncing = false,
  syncMessage = '';
function syncAge() {
  const minutes = Math.floor((Date.now() - Date.parse(profile.notesTimestamp)) / 60000);
  if (!Number.isFinite(minutes)) return 'Not synced from ' + label() + ' yet';
  const age =
    minutes < 1
      ? 'just now'
      : minutes < 60
        ? minutes + ' min ago'
        : minutes < 1440
          ? Math.floor(minutes / 60) + ' h ago'
          : Math.floor(minutes / 1440) + ' d ago';
  return 'Synced from ' + label() + ' ' + age;
}
async function refreshNotes(button) {
  syncing = true;
  syncMessage = '';
  if ($('notesStatus')) $('notesStatus').textContent = syncAge();
  if (button) {
    button.disabled = true;
    button.textContent = 'Syncing…';
  }
  try {
    const response = await fetch('/api/notes', { method: 'POST', headers: { 'X-Studio': '1' } });
    if (!response.ok) throw Error();
    const data = await response.json();
    if (data.items) {
      const active = [...look, ...(anchor || [])].map(saveReference);

      fitCount = data.items.length;
      Object.assign(profile, data);
      profile.items.push(...records);
      [...look, ...(anchor || [])].forEach((item, i) => {
        item.ref = restoreReference(active[i]).ref;
      });
      render();
    }
    syncMessage = {
      updated: 'Profile updated',
      unchanged: 'Already up to date',
      cached: 'Notes unavailable · using cached profile',
      unavailable: 'Notes unavailable',
    }[data.status];
  } catch {
    syncMessage = 'Could not refresh notes.';
  } finally {
    syncing = false;
    if (modal.open && $('notesRefresh')) openFit();
  }
}
if (profile.notesPending) refreshNotes();
function openFit() {
  popup(
    'My fit',
    `<p>${profile.source ? clean(profile.source) + ' fit history and your local try-ons.' : 'Record a try-on to start your fit history.'} Exact results apply only to that item and size. Try uses a similar silhouette.</p>
    <div class="notice">${['Tops', 'Pants', 'Shoes'].map((n, i) => `<h3>${n} · ${clean(profile.baseline[i])}</h3><p>${clean(profile.notes[i])}</p>`).join('')}<p>${clean(profile.shorts)}</p></div>
    ${profile.notesEnabled ? `<button class="outline wide" id="notesRefresh" ${syncing ? 'disabled' : ''}>${syncing ? 'Syncing…' : 'Refresh from ' + clean(label())}</button><p id="notesStatus" role="status">${syncAge()}${syncMessage ? ' · ' + syncMessage : ''}</p>` : ''}
    <div class="segments" id="filter">${['Tops', 'Bottoms', 'Shoes', ...(profile.items.some((r) => r[0] === 12) ? ['Other'] : [])].map((n) => `<button>${n}</button>`).join('')}</div><div id="history"></div>
    <div class="pair"><button id="mybody" class="outline wide">My measurements</button><button id="measure" class="primary wide">Check a size chart</button></div>`,
  );
  if ($('notesRefresh')) $('notesRefresh').onclick = (e) => refreshNotes(e.currentTarget);
  function list(g) {
    [...$('filter').children].forEach((el, i) => {
      el.classList.toggle('on', g === i);
      el.onclick = () => list(i);
    });
    $('history').innerHTML = profile.items
      .map(([id, brand, name, size, verdict, note], i) =>
        brand && Math.floor(id / 4) === g
          ? `
      <div class="row">${g === 3 ? '' : thumb(id)}<div class="grow"><strong>${clean(brand)} · ${clean(size)}</strong><div>${clean(name)}</div><small>${clean(verdict)} · ${clean(note)}</small>${i >= fitCount ? `<button class="link" data-forget="${i}">Delete local note</button>` : ''}</div>
      ${g === 3 ? '' : `<button class="outline" data-ref="${i}">Try</button>`}</div>`
          : '',
      )
      .join('');
    $('history')
      .querySelectorAll('[data-forget]')
      .forEach(
        (b) =>
          (b.onclick = () => {
            if (!confirm('Delete this local fit record?')) return;
            const i = +b.dataset.forget;
            // Tombstones preserve references from previously saved looks.
            records[i - fitCount] = profile.items[i] = [];
            localStorage.setItem(localKey, JSON.stringify(records));
            list(g);
            render();
          }),
      );
    $('history')
      .querySelectorAll('[data-ref]')
      .forEach((b) => (b.onclick = () => useRef(+b.dataset.ref)));
    $('measure').disabled = g === 3;
    $('measure').onclick = () => {
      group = g;
      render();
      openChart();
    };
  }
  $('mybody').onclick = () => openMeasurements();
  list(group);
}
function openChart() {
  popup('Size comparison');
  chart(look[group], group, {
    body,
    save: () => {
      modal.close();
      render();
      toast('Comparison kept with this item');
    },
  });
}
$('profile').onclick = openFit;
function render() {
  const item = look[group];
  [...$('tabs').children].forEach((b, i) => {
    b.classList.toggle('on', group === i);
    b.setAttribute('aria-pressed', group === i);
    b.onclick = () => {
      group = i;
      render();
    };
  });
  $('options').innerHTML = styles
    .map((name, id) =>
      Math.floor(id / 4) === group
        ? `<button data-id="${id}" class="${id === item.id ? 'on' : ''}">${thumb(id)}${name}</button>`
        : '',
    )
    .join('');
  $('options')
    .querySelectorAll('button')
    .forEach(
      (b) =>
        (b.onclick = () => {
          if (item.id === +b.dataset.id) return;
          look[group] = make(+b.dataset.id);
          render();
        }),
    );
  $('reference').innerHTML = item.name
    ? `<div class="row">${item.pic ? `<img alt="" src="${item.pic}">` : ''}<div class="grow"><strong>${clean(item.name)}</strong>
    <small>${item.product ? clean([item.product.brand, price(item.product)].filter(Boolean).join(' · ')) : item.ref != null ? 'Fit reference · similar style' : 'Photo preview'}${item.url ? ` · <a href="${clean(item.url)}" rel="noreferrer" target="_blank">View listing ↗</a>` : ''}</small></div><button class="circle" title="Remove item">${icon('close')}</button></div>`
    : '';
  if (item.name)
    $('reference').querySelector('button').onclick = () => {
      look[group] = make(item.id);
      render();
    };
  $('tone').textContent = Object.keys(colors).find((k) => colors[k] === item.color) || item.color;
  $('colors').innerHTML =
    Object.entries(colors)
      .map(
        ([name, c]) =>
          `<button class="swatch ${item.color === c ? 'on' : ''}" style="--swatch:${c}" title="${name}" aria-label="${name}" data-c="${c}"></button>`,
      )
      .join('') +
    `<label id="custom" title="Custom color"><input type="color" aria-label="Custom color" value="${item.color}"></label>`;
  function tint(c) {
    item.color = c;
    if (['Fabric', 'Front'].includes(item.pattern)) item.pattern = 'Solid';
  }
  $('colors')
    .querySelectorAll('button')
    .forEach(
      (b) =>
        (b.onclick = () => {
          tint(b.dataset.c);
          render();
        }),
    );
  $('custom').firstChild.oninput = (e) => {
    tint(e.target.value);
    $('tone').textContent = item.color;
    update();
  };
  $('custom').firstChild.onchange = render;
  const patterns = [
    'Solid',
    'Stripe',
    'Check',
    ...(item.patch ? ['Fabric', ...(group === 0 ? ['Print', 'Front'] : [])] : []),
  ];
  $('fabric').innerHTML =
    group === 2
      ? ''
      : `<h3>Pattern</h3><div class="segments">${patterns.map((n) => `<button class="${n === item.pattern ? 'on' : ''}">${n}</button>`).join('')}</div>
    ${!['Solid', 'Front'].includes(item.pattern) ? `<label>Pattern scale<input id="scale" type="range" min="2" max="22" value="${item.scale || 10}"></label>` : ''}`;
  $('fabric')
    .querySelectorAll('button')
    .forEach(
      (b) =>
        (b.onclick = () => {
          item.pattern = b.textContent;
          render();
        }),
    );
  if ($('scale'))
    $('scale').oninput = (e) => {
      item.scale = +e.target.value;
      update();
    };
  const pants = group === 1 && item.id !== 7;
  const sizes = labels(item.id, item.size);
  if (pants) for (let i = 0; i < sizes.length; i++) sizes[i] = sizes[i].split('×')[0];
  $('sizes').innerHTML =
    `<div class="pair"><label>${pants ? 'Waist' : group === 2 ? 'US men’s size' : 'Size'}<select id="size">${options(sizes, pants ? item.size.split('×')[0] : item.size)}</select></label>
    ${
      pants
        ? `<label>Inseam<select id="inseam">${options(
            Array.from({ length: 13 }, (_, i) => String(26 + i)),
            item.size.split('×')[1],
          )}</select></label>`
        : group === 0 || item.id === 7
          ? `<label>Cut<select id="cut">${options(['Fitted', 'Regular', 'Relaxed'], ['Fitted', 'Regular', 'Relaxed'][item.cut])}</select></label>`
          : '<div class="caption" style="align-self:end">Shoe size is for comparison only.</div>'
    }</div>
    ${pants ? `<label style="margin-top:12px">Leg shape<select id="cut">${options(['Tapered', 'Regular', 'Wide'], ['Tapered', 'Regular', 'Wide'][item.cut])}</select></label>` : ''}`;
  function change() {
    item.size = $('size').value + (pants ? '×' + $('inseam').value : '');

    if ($('cut')) item.cut = $('cut').selectedIndex;
    render();
  }
  $('sizes')
    .querySelectorAll('select')
    .forEach((s) => (s.onchange = change));
  if (group === 0 || item.id === 7) {
    $('sizes').insertAdjacentHTML(
      'beforeend',
      `<details><summary>Adjust length</summary><label>${item.id === 7 ? 'Shorts hem' : 'Shirt hem'}<input id="length" type="range" min="-4" max="5" value="${item.length || 0}"></label></details>`,
    );
    $('length').oninput = (e) => {
      item.length = +e.target.value;
      update();
    };
  }
  if (item.product) return productGuide(item);
  const [title, note] = advice(item, group, profile);
  const check = measured(item, group);
  const result = [check.summary, check.delta]
    .filter(Boolean)
    .map((n) => `<p>${clean(n)}</p>`)
    .join('');
  $('guide').innerHTML = `<h3>${icon('ruler')}${clean(title)}</h3><p>${clean(note)}</p>${result}
    <div class="between"><button id="chart">${item.chart ? 'Review comparison' : 'Check size chart'} ${icon('arrow')}</button><button id="historyLink">Fit history</button></div>`;
  $('logfit').onclick = recordFit;
  $('focus').innerHTML = icon(['tee', 'pants', 'shoe'][group]);
  $('chart').onclick = openChart;
  $('historyLink').onclick = openFit;
  update();
}
// Size guidance for an item fetched from a store listing.
function productGuide(item) {
  const r = suggest(item.product, item.id);
  const conf = { high: 'High confidence', medium: 'Medium confidence', low: 'Rough estimate' }[r.confidence];
  const other = r.preview && r.preview !== item.size && labels(item.id, r.preview).includes(r.preview);
  $('guide').innerHTML = r.size
    ? `<h3>${icon('ruler')}Suggested size · ${clean(r.size)} <span class="conf ${r.confidence}">${conf}</span></h3>
      ${r.reasons
        .slice(0, 3)
        .map((n) => `<p>${clean(n)}</p>`)
        .join('')}
      ${other ? `<p>You are previewing ${clean(item.size)}. <button id="wearsuggested">Preview ${clean(r.preview)}</button></p>` : ''}`
    : `<h3>${icon('ruler')}${r.missing.length ? 'Add your measurements' : 'No size suggestion yet'}</h3><p>${r.missing.length ? 'Enter your ' + r.missing.map((k) => bodyFields[k].toLowerCase()).join(' and ') + ' to get a size from this store’s chart.' : 'This listing has no size chart we could read. Paste the chart text from the store to compare.'}</p>`;
  $('guide').insertAdjacentHTML(
    'beforeend',
    `<div class="between"><button id="mymeasure">Your measurements ${icon('arrow')}</button>${item.chart ? '<button id="chart">Size chart</button>' : ''}<button id="historyLink">Fit history</button></div>`,
  );
  if ($('wearsuggested'))
    $('wearsuggested').onclick = () => {
      item.size = r.preview;
      render();
    };
  $('mymeasure').onclick = () => openMeasurements(render);
  if ($('chart')) $('chart').onclick = openChart;
  $('historyLink').onclick = openFit;
  $('logfit').onclick = recordFit;
  $('focus').innerHTML = icon(['tee', 'pants', 'shoe'][group]);
  update();
}
// ---------- Shopping: product links, measurements and fit checks ----------
const proxy = (u) => '/api/image?u=' + encodeURIComponent(u);
const price = (p) =>
  p?.price ? (!p.currency || p.currency === 'USD' ? '$' : p.currency + ' ') + p.price : '';
const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};
const refsKey = 'measurements-v1',
  shapeKey = 'body-shape-v1';
const refs = () => JSON.parse(localStorage.getItem(refsKey) || '{}');
const storeRefs = (r) => localStorage.setItem(refsKey, JSON.stringify(r));
const fmt = (n) => String(Math.round(n * 10) / 10);
let checks = [];
function entered() {
  const b = refs().body || {};
  return Object.fromEntries(
    Object.entries(bodyFields)
      .map(([k, label]) => [k, b[label]])
      .filter(([, v]) => v > 0),
  );
}
const myBody = () => bodyModel(entered(), checks);
function favoriteFor(id) {
  const f = refs()['favorite' + id];
  if (!f) return null;
  const map =
    groupOf(id) === 0
      ? { chest: ['Chest width', 2], shoulders: ['Shoulders', 1], length: ['Length', 1] }
      : { waist: ['Waist width', 2], inseam: ['Inseam', 1], thigh: ['Thigh width', 2] };
  const out = {};
  for (const [k, [label, x]] of Object.entries(map)) if (f[label] > 0) out[k] = f[label] * x;
  return Object.keys(out).length ? out : null;
}
function suggest(p, id) {
  const body = myBody().values;
  return recommend({
    product: p,
    id,
    body,
    pref: refs().pref || 'regular',
    favorite: favoriteFor(id),
    history: profile.items,
    brandRules: profile.brand_rules,
    baseline: {
      tops: profile.baseline[0],
      pants: profile.baseline[1],
      shorts: profile.sizes?.shorts,
      shoes: profile.baseline[2],
    },
    learned: learnedEase(checks, body),
  });
}

// Body proportions for the 3D model
const savedShape = () => JSON.parse(localStorage.getItem(shapeKey) || 'null');
function setShape(shape, source) {
  const s = cleanShape(shape);
  localStorage.setItem(shapeKey, JSON.stringify({ shape: s, source, at: Date.now() }));
  reshape(s);
}
async function shapeFromMeasurements() {
  await ready;
  const saved = savedShape();
  if (isDemo() && (!saved || saved.source === 'measurements'))
    setShape(shapeFromBody(myBody().values), 'measurements');
}
reshape(cleanShape(savedShape()?.shape));

async function readLines(res, each) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const l of lines) if (l.trim()) each(JSON.parse(l));
  }
  if (buf.trim()) each(JSON.parse(buf));
}
const progress = (title, sub) => {
  popup(title, `${sub ? `<p>${clean(sub)}</p>` : ''}<ol id="steps" class="steps"></ol>`);
  return (t) => {
    const steps = $('steps');
    if (!steps) return;
    steps.querySelector('li:last-child')?.classList.add('done');
    steps.insertAdjacentHTML('beforeend', `<li>${clean(t)}</li>`);
  };
};

let fetchToken = 0;
async function fetchProduct(url, text) {
  const token = ++fetchToken;
  const step = progress('Checking the listing', hostOf(url));
  const steps = $('steps');
  let product, error;
  try {
    const res = await fetch('/api/product', {
      method: 'POST',
      headers: { 'X-Studio': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, text }),
    });
    if (!res.ok) throw new Error();
    await readLines(res, (m) => {
      if (token !== fetchToken) return;
      if (m.step) step(m.step);
      if (m.product) product = m.product;
      if (m.error) error = m.error;
    });
  } catch {
    error ||= 'The studio server could not be reached.';
  }
  if (token !== fetchToken) return;
  const watching = modal.open && $('steps') === steps;
  if (product) {
    await keepProduct(product).catch(() => {});
    if (watching) importPhoto(null, product);
    else toast('Saved to Considering · ' + (product.name || hostOf(url)));
    $('link').value = '';
  } else if (watching) {
    body.innerHTML = `<p class="warn">${clean(error || 'Nothing useful was found on that page.')}</p>
    <form id="pasteform"><label>Paste the size chart or product details instead
    <textarea id="pastetext" rows="8" required maxlength="60000" placeholder="On the store page, copy the size chart (and the product name) and paste it here."></textarea></label>
    <button class="primary wide">Read pasted text</button></form>
    <p>Or <button class="link" id="photoinstead">use a screenshot or photo</button> of the product.</p>`;
    $('pasteform').onsubmit = (e) => {
      e.preventDefault();
      fetchProduct(url, $('pastetext').value);
    };
    $('photoinstead').onclick = () => {
      importPhoto();
      $('url').value = url;
    };
  } else toast(error);
}
$('linkform').onsubmit = (e) => {
  e.preventDefault();
  fetchProduct($('link').value.trim());
};
$('link').addEventListener('paste', (e) => {
  const t = e.clipboardData.getData('text').trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return;
  e.preventDefault();
  $('link').value = t;
  fetchProduct(t);
});
fetch('/api/status')
  .then((r) => r.json())
  .then(({ ai }) => {
    const who = ai && { codex: 'Astra', claude: 'Claude', api: 'Claude' }[ai.mode];
    $('aistatus').textContent = ai
      ? `${who} reads size charts and fit notes · ${ai.model} · ${ai.effort} effort`
      : 'Basic page reading. Sign in to the Codex CLI for smarter reading and fit checks.';
    fitAi = !!ai;
  })
  .catch(() => {});
let fitAi = false;

async function keepProduct(p, extra = {}) {
  const old = await shelf('get', p.url, 'products').catch(() => null);
  const { warnings, ...rest } = p;
  await shelf(
    'put',
    {
      ...old,
      ...rest,
      ...extra,
      pic: extra.pic || old?.pic || null,
      savedAt: old?.savedAt || Date.now(),
      updatedAt: Date.now(),
    },
    'products',
  );
  refresh();
}

const confText = { high: 'High confidence', medium: 'Medium confidence', low: 'Rough estimate' };
function chartTable(chart, highlight, id) {
  const cell = (v) => (!v ? '–' : v[0] === v[1] ? fmt(v[0]) : fmt(v[0]) + '–' + fmt(v[1]));
  const hl = previewSize(highlight, id);
  return `<div class="tablewrap"><table class="chart"><thead><tr><th>Size</th>${chart.columns.map((c) => `<th>${clean(c.label.replace(/\s*\((in|cm|inches)\)/i, ''))}</th>`).join('')}</tr></thead><tbody>
  ${chart.rows.map((r) => `<tr class="${r.size === highlight || (hl && previewSize(r.size, id) === hl) ? 'on' : ''}"><td>${clean(r.size)}</td>${r.values.map((v) => `<td>${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const fieldInput = (key, value, unit, hint) =>
  `<label>${clean(bodyFields[key])}<input type="number" inputmode="decimal" min="1" max="300" step="any" data-body="${key}" value="${value ? fmt(unit === 'cm' ? value * 2.54 : value) : ''}" placeholder="${hint ? '≈' + fmt(unit === 'cm' ? hint * 2.54 : hint) : unit}"></label>`;
function bodyInputs(keys, container, onChange) {
  const r = refs(),
    unit = r.unit || 'in',
    model = myBody();
  container.innerHTML = `<div class="between"><div class="segments" id="prefs">${['fitted', 'regular', 'relaxed'].map((k) => `<button type="button" data-pref="${k}" class="${(r.pref || 'regular') === k ? 'on' : ''}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>
  <button type="button" class="outline" id="unitswap">${unit} ⇄</button></div>
  <div class="three">${keys.map((k) => fieldInput(k, entered()[k], unit, model.estimates[k]?.value)).join('')}</div>
  ${keys.some((k) => model.estimates[k] && !entered()[k]) ? '<small>≈ values are estimates from your fit checks.</small>' : ''}`;
  container.querySelectorAll('[data-pref]').forEach(
    (b) =>
      (b.onclick = () => {
        const next = refs();
        next.pref = b.dataset.pref;
        storeRefs(next);
        container.querySelectorAll('[data-pref]').forEach((x) => x.classList.toggle('on', x === b));
        onChange();
      }),
  );
  container.querySelector('#unitswap').onclick = () => {
    const next = refs();
    next.unit = unit === 'cm' ? 'in' : 'cm';
    storeRefs(next);
    bodyInputs(keys, container, onChange);
  };
  container.querySelectorAll('[data-body]').forEach(
    (el) =>
      (el.oninput = () => {
        const next = refs();
        next.body ??= {};
        const v = +el.value > 0 && el.validity.valid ? +el.value / (unit === 'cm' ? 2.54 : 1) : null;
        next.body[bodyFields[el.dataset.body]] = v;
        storeRefs(next);
        onChange();
      }),
  );
}
function styleCheck({ match, summary, flags = [] }) {
  const badge = { good: 'good', mixed: 'meh', poor: 'bad' }[match];
  const chips = flags
    .slice()
    .sort((a, b) => Number(b.tone === 'risk') - Number(a.tone === 'risk'))
    .slice(0, 5)
    .map((f) => {
      const [tone, marker] =
        f.tone === 'risk' ? ['meh', '⚠ '] : f.tone === 'good' ? ['good', '✓ '] : ['muted', ''];
      return `<span class="chip ${tone}">${marker}${clean(f.kind)} · ${clean(f.note)}</span>`;
    });
  return `<section class="stylecheck"><strong>Style</strong> <span class="chip ${badge}">${clean(match)}</span><p title="${clean(summary)}">${clean(summary)}</p><div class="chips">${chips.join('')}</div></section>`;
}
function fitCard(p, getId) {
  const id = getId(),
    g = groupOf(id);
  const draw = () => {
    const r = suggest(p, getId());
    const chart = p.charts.find((c) => c.kind === 'body') || p.charts[0];
    $('fitresult').innerHTML =
      `<div class="between"><h3>${icon('ruler')} Your size</h3>${r.size ? `<span class="conf ${r.confidence}">${confText[r.confidence]}</span>` : ''}</div>
    ${
      r.size
        ? `<div class="bigsize">${clean(r.size)}${r.alternate ? `<small>or ${clean(r.alternate)}</small>` : ''}</div>`
        : `<p>${r.missing.length ? 'Add your ' + r.missing.map((k) => bodyFields[k].toLowerCase()).join(' and ') + ' below to get a size.' : 'No size chart was found for this listing. Paste the chart text from the store page for a suggestion.'}</p>`
    }
    ${r.reasons.length ? `<ul class="reasons">${r.reasons.map((n) => `<li>${clean(n)}</li>`).join('')}</ul>` : ''}
    ${r.method ? `<small>Based on ${clean(r.method)}${checks.length ? ` · ${checks.length} fit check${checks.length > 1 ? 's' : ''}` : ''}${p.sources?.length ? ' · read from ' + clean(p.sources.join(', ')) : ''}</small>` : ''}
    ${p.charts.map((c) => `<details><summary>${c.kind === 'body' ? 'Body size chart' : 'Garment measurements'} · inches${c.generic ? ' · generic' : ''}</summary>${chartTable(c, r.size, getId())}</details>`).join('')}
    ${p.style ? styleCheck(p.style) : ''}
    ${p.fitNotes?.length ? `<details><summary>Fit notes from the listing</summary><ul class="reasons">${p.fitNotes.map((n) => `<li>${clean(n)}</li>`).join('')}</ul></details>` : ''}`;
    $('apply').textContent = r.preview ? 'Try on in ' + r.preview : 'Try on';
  };
  const box = $('bodyform');
  if (box.dataset.group !== String(g)) {
    box.dataset.group = g;
    bodyInputs(needs[g].concat(g === 2 ? ['footWidth'] : []), box, draw);
  }
  $('bodybox').open = !suggest(p, id).size;
  draw();
}

function openMeasurements(after) {
  const model = myBody();
  const saved = savedShape();
  const shape = cleanShape(saved?.shape);
  popup(
    'My measurements',
    `<p>Measure over light clothing. Chest: fullest part under the arms. Waist: where your trousers sit. Hip: fullest part of the seat. Inseam: crotch to ankle. Foot: heel to longest toe, standing.</p>
    <h3>Fit preference</h3><div id="allbody"></div>
    <h3 class="gap">3D body proportions</h3>
    <p>${saved?.source === 'fit checks' ? 'Last refined by a fit check.' : saved?.source === 'measurements' ? 'Matched to your measurements.' : 'Adjust to look more like you. Fit checks refine these automatically.'}</p>
    <div id="shape">${Object.keys(shape)
      .map(
        (k) =>
          `<label>${k[0].toUpperCase() + k.slice(1)} <small>${Math.round((shape[k] - 1) * 100)}%</small><input type="range" min="0.85" max="1.15" step="0.005" data-shape="${k}" value="${shape[k]}"></label>`,
      )
      .join('')}</div>
    <div class="between"><button class="link" id="matchbody">Match my measurements</button><button class="link" id="resetshape">Reset proportions</button></div>
    <h3 class="gap">Fit checks · ${checks.length}</h3>
    <div id="checklist">${
      checks.length
        ? checks
            .slice()
            .reverse()
            .map(
              (c) =>
                `<div class="row">${c.photos?.[0] ? `<img class="itempic" src="${c.photos[0]}" alt="">` : ''}<div class="grow"><strong>${clean(c.item.name)} · ${clean(c.item.size)}</strong><small>${clean(c.result.verdict)} · ${clean(c.result.summary)}</small><small>${new Date(c.id).toLocaleDateString()}</small></div><button class="circle" title="Delete fit check" data-check="${c.id}">${icon('close')}</button></div>`,
            )
            .join('')
        : '<p>No fit checks yet. Upload photos of yourself in something you own to teach the studio how clothes fit you.</p>'
    }</div>
    ${
      Object.keys(model.estimates).length
        ? `<div class="notice"><h3>Estimated from fit checks</h3><p>${Object.entries(model.estimates)
            .map(
              ([k, e]) =>
                `${clean(bodyFields[k] || k)} ≈ ${fmt(e.value)}in (${fmt(e.low)}–${fmt(e.high)}, ${e.n} check${e.n > 1 ? 's' : ''})`,
            )
            .join(
              '<br>',
            )}</p><small>Entered measurements take priority. Clear a field to use the estimate.</small></div>`
        : ''
    }
    <button class="primary wide" id="fitcheck2">${icon('camera')} New fit check</button>
    <button class="outline wide" id="donebody">Done</button>`,
  );
  const changed = () => {
    shapeFromMeasurements();
    after?.();
  };
  bodyInputs(['height', 'chest', 'waist', 'hip', 'inseam', 'foot'], $('allbody'), changed);
  $('shape')
    .querySelectorAll('input')
    .forEach(
      (el) =>
        (el.oninput = () => {
          const next = cleanShape(savedShape()?.shape);
          next[el.dataset.shape] = +el.value;
          el.previousElementSibling.textContent = Math.round((+el.value - 1) * 100) + '%';
          setShape(next, 'manual');
        }),
    );
  $('matchbody').onclick = () => {
    setShape(shapeFromBody(myBody().values), 'measurements');
    openMeasurements(after);
  };
  $('resetshape').onclick = () => {
    setShape(neutralShape, 'manual');
    openMeasurements(after);
  };
  body.querySelectorAll('[data-check]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (!confirm('Delete this fit check? Its estimates will no longer be used.')) return;
        await shelf('delete', +b.dataset.check, 'fitchecks');
        checks = await shelf('getAll', undefined, 'fitchecks');
        openMeasurements(after);
        render();
      }),
  );
  $('fitcheck2').onclick = () => openFitCheck();
  $('donebody').onclick = () => {
    modal.close();
    render();
  };
}

async function openShortlist() {
  const wishlist = (profile.wishlist || []).filter((w) => w.brand?.trim() || /^https?:\/\//i.test(w.url));
  const list = (await shelf('getAll', undefined, 'products')).sort((a, b) => b.updatedAt - a.updatedAt);
  popup(
    'Considering',
    (list.length
      ? `<p>Pieces you have checked. Size suggestions update as your measurements and fit checks change.</p>` +
        list
          .map((p, i) => {
            const r = suggest(p, p.shape ?? 2);
            const src = p.pic || (p.images?.[0] ? proxy(p.images[0]) : '');
            return `<div class="row">${src ? `<img class="itempic" src="${src}" alt="">` : thumb(p.shape ?? 2)}<div class="grow"><strong>${clean(p.name || 'Product')}</strong>
            <small>${clean([p.brand, price(p), hostOf(p.url)].filter((x, j, a) => x && a.indexOf(x) === j).join(' · '))}</small>
            <small>${r.size ? `Your size <b>${clean(r.size)}</b> · ${confText[r.confidence].toLowerCase()}` : r.missing.length ? 'Add measurements for a size' : 'No size chart found'}</small>
            <div class="links"><button class="link" data-try="${i}">Try on</button><a class="link" href="${clean(p.url)}" target="_blank" rel="noreferrer">Listing ↗</a><button class="link" data-refetch="${i}">Refresh</button></div></div>
            <button class="circle" title="Remove" data-drop="${i}">${icon('close')}</button></div>`;
          })
          .join('')
      : '<p>Paste a product link in the sidebar, or anywhere on this page, to check a piece before you buy it.</p>') +
      (wishlist.length
        ? '<h3>Wishlist from ' +
          clean(label()) +
          '</h3>' +
          wishlist
            .map((w, i) => {
              const search = 'https://www.google.com/search?q=' + encodeURIComponent(w.brand + ' ' + w.name);
              const action = /^https?:\/\//i.test(w.url)
                ? `<button class="outline" data-wish="${i}">Add</button>`
                : `<a class="link find" href="${search}" target="_blank" rel="noopener noreferrer">Find it ↗</a>`;
              return `<div class="row" ${i >= 5 ? 'hidden data-extra' : ''}><div class="grow"><strong>${clean([w.brand, w.name].filter(Boolean).join(' · '))}</strong><small>${clean([w.size_hint, w.note].filter(Boolean).join(' · '))}</small></div>${action}</div>`;
            })
            .join('') +
          (wishlist.length > 5
            ? `<button class="outline wide" id="showWishes" aria-expanded="false">Show all ${wishlist.length}</button>`
            : '')
        : ''),
  );
  if ($('showWishes'))
    $('showWishes').onclick = ({ currentTarget: button }) => {
      const expanded = button.getAttribute('aria-expanded') === 'true';
      body.querySelectorAll('[data-extra]').forEach((row) => (row.hidden = expanded));
      button.setAttribute('aria-expanded', String(!expanded));
      button.textContent = expanded ? 'Show all ' + wishlist.length : 'Show less';
    };
  body.querySelectorAll('[data-wish]').forEach((b) => {
    const url = wishlist[b.dataset.wish].url;
    b.onclick = () => fetchProduct(url);
  });
  body
    .querySelectorAll('[data-try]')
    .forEach((b) => (b.onclick = () => importPhoto(null, list[b.dataset.try])));
  body
    .querySelectorAll('[data-refetch]')
    .forEach((b) => (b.onclick = () => fetchProduct(list[b.dataset.refetch].url)));
  body.querySelectorAll('[data-drop]').forEach(
    (b) =>
      (b.onclick = async () => {
        await shelf('delete', list[b.dataset.drop].url, 'products');
        await refresh();
        openShortlist();
      }),
  );
}
$('shortlist').onclick = () => openShortlist().catch(() => toast('Storage unavailable.'));

// Garment numbers for one size, from a listing's charts.
function garmentFor(p, size, id) {
  const out = {},
    store = {};
  if (!p?.charts) return { garment: out, store };
  const want = previewSize(size, id);
  for (const c of p.charts) {
    const row = c.rows.find(
      (r) =>
        r.size.toLowerCase() === String(size).toLowerCase() || (want && previewSize(r.size, id) === want),
    );
    if (!row) continue;
    c.columns.forEach((col, i) => {
      if (!col.key || !row.values[i]) return;
      if (c.kind === 'garment') out[col.key] = row.values[i][0];
      else store[col.key] = row.values[i];
    });
  }
  return { garment: out, store };
}
// Downscale a photo to a JPEG data URL.
async function shrink(file, max) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL('image/jpeg', 0.86);
}

async function openFitCheck() {
  const products = (await shelf('getAll', undefined, 'products').catch(() => [])).sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
  const sources = [
    ...look.map((item, i) => ({
      label: ['Top', 'Bottom', 'Shoes'][i] + ' · ' + (item.product?.name || item.name || styles[item.id]),
      name: item.product?.name || item.name || styles[item.id],
      brand: item.product?.brand || '',
      id: item.id,
      size: item.size,
      product: item.product,
      url: item.url,
    })),
    ...products.map((p) => ({
      label: 'Considering · ' + (p.name || hostOf(p.url)),
      name: p.name,
      brand: p.brand,
      id: p.shape ?? 2,
      size: '',
      product: p,
      url: p.url,
    })),
  ];
  popup(
    'Fit check',
    `<p>Upload photos of yourself wearing something you own or are trying on. Astra compares how it sits on you with the garment's measurements, then refines your body estimates, 3D proportions and future size suggestions.</p>
    <label id="drop">${icon('upload')} Add up to 4 photos <small>Front, side and back · good light · full garment in view</small><input hidden id="fitfiles" type="file" accept="image/*" multiple></label>
    <div id="fitphotos" class="photos"></div>
    <form id="fitform">
      <label>What are you wearing?<select id="fititem">${sources.map((s, i) => `<option value="${i}" ${i === group ? 'selected' : ''}>${clean(s.label)}</option>`).join('')}</select></label>
      <div class="pair"><label>Size worn<input id="fitsize" required maxlength="15"></label>
      <label>How does it feel?<select id="fitfeel">${options(['No comment', 'Comfortable', 'Tight', 'Loose', 'Too short', 'Too long'], 'No comment')}</select></label></div>
      <label>Notes · optional<input id="fitnote" maxlength="200" placeholder="Snug across the back when reaching…"></label>
      <small id="fitknown"></small>
      <small>Photos are sent to ${fitAi ? 'Astra through your Codex subscription' : 'the model'} for this analysis. They are kept only in this browser.</small>
      <button class="primary wide" id="analyze">Analyze fit</button>
    </form>`,
  );
  const photos = [];
  const drawPhotos = () => {
    $('fitphotos').innerHTML = photos
      .map(
        (p, i) =>
          `<button type="button" data-rm="${i}" title="Remove photo"><img src="${p}" alt=""></button>`,
      )
      .join('');
    $('fitphotos')
      .querySelectorAll('[data-rm]')
      .forEach(
        (b) =>
          (b.onclick = () => {
            photos.splice(+b.dataset.rm, 1);
            drawPhotos();
          }),
      );
  };
  $('fitfiles').onchange = async (e) => {
    for (const f of [...e.target.files].slice(0, 4 - photos.length)) {
      try {
        photos.push(await shrink(f, 1280));
      } catch {
        toast('Could not read one of the photos.');
      }
    }
    drawPhotos();
  };
  const pickSource = () => {
    const s = sources[+$('fititem').value];
    $('fitsize').value = s.size || '';
    const known = garmentFor(s.product, $('fitsize').value, s.id).garment;
    $('fitknown').textContent = Object.keys(known).length
      ? 'Garment measurements known for this size: ' +
        Object.entries(known)
          .map(([k, v]) => `${k} ${fmt(v)}in`)
          .join(', ')
      : s.product
        ? 'Garment measurements are not known for this size. Astra will rely on the photos.'
        : 'Not from a listing. Astra will rely on the photos and the size label.';
  };
  $('fititem').onchange = pickSource;
  $('fitsize').oninput = () => {
    const s = sources[+$('fititem').value];
    const known = garmentFor(s.product, $('fitsize').value, s.id).garment;
    if (Object.keys(known).length)
      $('fitknown').textContent =
        'Garment measurements known for this size: ' +
        Object.entries(known)
          .map(([k, v]) => `${k} ${fmt(v)}in`)
          .join(', ');
  };
  pickSource();
  $('fitform').onsubmit = async (e) => {
    e.preventDefault();
    if (!photos.length) return toast('Add at least one photo.');
    const s = sources[+$('fititem').value],
      size = $('fitsize').value.trim();
    const { garment, store } = garmentFor(s.product, size, s.id);
    const model = myBody();
    const context = {
      garment: {
        name: s.name,
        brand: s.brand,
        category: styles[s.id],
        size_worn: size,
        garment_measurements_in: garment,
        store_body_range_for_size_in: store,
        listing_fit_notes: s.product?.fitNotes || [],
        material: s.product?.material || '',
      },
      owner_feedback: { feel: $('fitfeel').value, note: $('fitnote').value.trim() },
      body_now_in: {
        entered: entered(),
        estimated: Object.fromEntries(
          Object.entries(model.estimates).map(([k, v]) => [k, [v.low, v.value, v.high]]),
        ),
      },
      shape_now: cleanShape(savedShape()?.shape),
      earlier_checks: checks.slice(-8).map((c) => ({
        item: c.item.name,
        category: styles[c.item.id],
        size: c.item.size,
        garment_in: c.garment,
        verdict: c.result.verdict,
        areas: c.result.areas.filter((a) => a.fit !== 'not visible').map((a) => a.area + ': ' + a.fit),
        estimates: c.result.estimates.map((x) => `${x.measure} ${x.low}-${x.high}`),
      })),
    };
    const step = progress('Analyzing fit', s.name + ' · ' + size);
    const steps = $('steps');
    let result, error;
    try {
      const res = await fetch('/api/fitcheck', {
        method: 'POST',
        headers: { 'X-Studio': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ photos, context }),
      });
      await readLines(res, (m) => {
        if (m.step) step(m.step);
        if (m.result) result = m.result;
        if (m.error) error = m.error;
      });
    } catch {
      error ||= 'The studio server could not be reached.';
    }
    if (!modal.open || $('steps') !== steps)
      return result && toast('Fit check finished. Open it from My measurements.');
    if (!result) {
      body.insertAdjacentHTML('beforeend', `<p class="warn">${clean(error || 'No result.')}</p>`);
      return;
    }
    const thumbs = [];
    for (const p of photos) {
      const img = new Image();
      img.src = p;
      await img.decode();
      const c = document.createElement('canvas');
      const k = 360 / Math.max(img.width, img.height);
      c.width = img.width * k;
      c.height = img.height * k;
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      thumbs.push(c.toDataURL('image/jpeg', 0.8));
    }
    showFitResult({
      id: Date.now(),
      item: { name: s.name, brand: s.brand, id: s.id, size, url: s.url || s.product?.url || '' },
      garment,
      result,
      photos: thumbs,
    });
  };
}

function showFitResult(check) {
  const r = check.result;
  const before = myBody();
  const now = cleanShape(savedShape()?.shape),
    next = cleanShape(r.shape);
  const tone = (f) => (f === 'good' ? 'good' : /too/.test(f) ? 'bad' : f === 'not visible' ? 'muted' : 'meh');
  popup(
    'Fit check · ' + check.item.size,
    `<div class="notice"><h3>${clean(r.verdict)} · ${clean(check.item.name)}</h3><p>${clean(r.summary)}</p></div>
    <div class="chips">${r.areas.map((a) => `<span class="chip ${tone(a.fit)}" title="${clean(a.note)}">${clean(a.area)} · ${clean(a.fit)}</span>`).join('')}</div>
    <ul class="reasons">${r.areas
      .filter((a) => a.note && a.fit !== 'not visible')
      .map((a) => `<li><b>${clean(a.area)}</b> ${clean(a.note)}</li>`)
      .join('')}</ul>
    ${r.estimates.length ? `<h3 class="gap">What Astra learned about your body</h3><div class="tablewrap"><table class="chart"><thead><tr><th></th><th>Estimate</th><th>Before</th></tr></thead><tbody>${r.estimates.map((e) => `<tr><td>${clean(bodyFields[e.measure] || e.measure)}</td><td>${fmt(e.value)}in <small>${fmt(e.low)}–${fmt(e.high)}</small></td><td>${before.values[e.measure] ? fmt(before.values[e.measure]) + 'in' : '–'}</td></tr><tr class="basis"><td colspan="3"><small>${clean(e.basis)}</small></td></tr>`).join('')}</tbody></table></div>` : ''}
    <h3 class="gap">3D proportions</h3><p>${Object.keys(next)
      .map((k) => `${k} ${Math.round((now[k] - 1) * 100)}% → <b>${Math.round((next[k] - 1) * 100)}%</b>`)
      .join(' · ')}</p>
    ${r.size_advice ? `<div class="notice"><h3>Size advice</h3><p>${clean(r.size_advice)}</p></div>` : ''}
    ${r.photo_quality ? `<small>Photos: ${clean(r.photo_quality)}</small>` : ''}
    <button class="primary wide" id="keepcheck">Save and update my 3D body</button>
    <button class="outline wide" id="keepnoshape">Save without changing the 3D body</button>`,
  );
  const save = async (reshapeToo) => {
    await shelf('put', check, 'fitchecks');
    checks = await shelf('getAll', undefined, 'fitchecks');
    if (reshapeToo) setShape(next, 'fit checks');
    // A fit check is also a try-on record for fit history.
    const record = [
      check.item.id,
      check.item.brand || 'Unknown brand',
      check.item.name,
      check.item.size,
      r.verdict,
      r.summary.slice(0, 200),
      look[groupOf(check.item.id)].color,
      '',
      1,
      'Solid',
    ];
    records.push(record);
    localStorage.setItem(localKey, JSON.stringify(records));
    profile.items.push(record);
    modal.close();
    render();
    toast(
      reshapeToo
        ? 'Saved · your 3D body and size suggestions are updated'
        : 'Saved · size suggestions are updated',
    );
  };
  $('keepcheck').onclick = () => save(true);
  $('keepnoshape').onclick = () => save(false);
}
$('fitcheck').onclick = () => openFitCheck();

$('compare').onclick = () => {
  anchor = anchor ? null : structuredClone(look);
  update();
  if (anchor) toast('Left is pinned. Change the outfit on the right.');
};
$('clear').onclick = () => {
  setLook(initial());
  frame();
};
$('focus').onclick = () => frame(group ? 'bottom' : 'top');
$('face').onclick = () => frame('face');
$('reset').onclick = () => frame();
$('expand').onclick = () => document.body.classList.toggle('large');
$('camera').onclick = () => {
  const a = document.createElement('a');
  a.download = 'my-look.png';
  a.href = capture().toDataURL();
  a.click();
};

// All photo processing is in this tab. Keep only a small listing preview
// and the selected fabric tile, never the original file.
const compact = (canvas, w, h) => {
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d').drawImage(canvas, 0, 0, w, h);
  return out.toDataURL('image/jpeg', 0.9);
};
function importPhoto(file, product) {
  const p = product;
  const startShape = p?.shape ?? look[group].id;
  popup(
    p ? 'Try it on' : 'Try a product photo',
    `${
      p
        ? `<div class="producthead"><div class="grow"><small>${clean([p.brand, p.site].filter((x, i, a) => x && a.indexOf(x) === i).join(' · '))}</small>
      <strong>${clean(p.name || 'Product')}</strong><small>${clean([price(p), p.material].filter(Boolean).join(' · '))}</small></div>
      <a class="btn outline" href="${clean(p.url)}" rel="noreferrer" target="_blank">Listing ↗</a></div>
      ${p.warnings?.length ? `<p class="warn">${clean(p.warnings[0])}</p>` : ''}
      <div id="fitcard" class="notice"><div id="fitresult"></div><details id="bodybox"><summary>Your measurements and fit preference</summary><div id="bodyform"></div></details></div>
      ${p.images.length ? `<h3>Photos</h3><div id="gallery">${p.images.map((src, i) => `<button type="button" data-img="${i}" class="${i ? '' : 'on'}"><img loading="lazy" alt="" src="${proxy(src)}"></button>`).join('')}</div>` : ''}
      <p>Tap the garment to sample its color, or drag across fabric or a graphic. The 3D cut and drape are estimates.</p>`
        : '<p>Use a store screenshot or product photo. Choose the closest shape, then sample a color or fabric. The 3D cut and drape are estimates.</p>'
    }
    <label id="drop">${icon('upload')} ${p ? 'Use a different photo or screenshot' : 'Drop, paste or choose an image'} <small>Processed on this device</small><input hidden id="file" type="file" accept="image/*"></label>
    <div id="source" hidden><canvas id="sample"></canvas><span id="mark" hidden></span></div>
    <div id="pickhelp" class="caption"></div>
    <form id="add">
    <div class="pair"><label>Shape<select id="shape">${options(styles, styles[startShape])}</select></label>
    <label>Apply as<select id="how"><option>Color</option><option>Repeat fabric</option><option>Chest print</option><option>Front panel</option></select></label></div>
    <div class="between"><label>Sampled color</label><input id="picked" type="color" value="${look[group].color}"></div>
    <label>Item name<input id="product" maxlength="80" placeholder="Brand and style or product number" value="${clean(p ? [p.brand && !String(p.name).toLowerCase().includes(String(p.brand).toLowerCase()) ? p.brand : '', p.name].filter(Boolean).join(' ').slice(0, 80) : '')}"></label>
    <label ${p ? 'hidden' : ''}>Listing link · optional<input type="url" id="url" placeholder="https://…" value="${clean(p?.url || '')}"></label>
    <small ${p ? 'hidden' : ''}>Links are saved with the look. A known style number can match your fit history without a photo.</small><small id="found"></small><button class="primary wide" id="apply">${p ? 'Try on in the suggested size' : 'Try on'}</button></form>`,
  );
  const canvas = $('sample'),
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  let pic,
    patch,
    start,
    match = -1;
  function select(x, y, r, h = r) {
    r = Math.max(1, Math.min(r, canvas.width / 2));
    h = Math.max(1, Math.min(h, canvas.height / 2));
    x = Math.min(canvas.width - r, Math.max(r, x));
    y = Math.min(canvas.height - h, Math.max(h, y));
    const tile = document.createElement('canvas');
    tile.width = tile.height = 192;
    tile.getContext('2d').drawImage(canvas, x - r, y - h, 2 * r, 2 * h, 0, 0, 192, 192);
    patch = tile.toDataURL('image/png');
    const sample = tile.getContext('2d').getImageData(0, 0, 192, 192).data;
    const rgb = [0, 0, 0];
    for (let j = 0; j < sample.length; j += 16) for (let k = 0; k < 3; k++) rgb[k] += sample[j + k];
    $('picked').value =
      '#' +
      rgb
        .map((c) =>
          Math.round((c * 16) / sample.length)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('');
    const rect = canvas.getBoundingClientRect(),
      ratio = rect.width / canvas.width;
    $('mark').hidden = false;
    Object.assign($('mark').style, {
      left: canvas.offsetLeft + (x - r) * ratio + 'px',
      top: (y - h) * ratio + 'px',
      width: 2 * r * ratio + 'px',
      height: 2 * h * ratio + 'px',
    });
    $('pickhelp').textContent =
      'Tap for color or drag around fabric or a graphic. For Front panel, select the torso from below the collar to the hem, excluding sleeves.';
  }
  async function load(f) {
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const k = Math.min(1, 1000 / Math.max(bmp.width, bmp.height));
      canvas.width = Math.max(1, bmp.width * k);
      canvas.height = Math.max(1, bmp.height * k);
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();
      $('source').hidden = false;
      pic = compact(
        canvas,
        160,
        Math.min(480, Math.max(1, Math.round((160 * canvas.height) / canvas.width))),
      );
      if (p) autoSample();
      else select(canvas.width / 2, canvas.height * 0.45, Math.min(canvas.width, canvas.height) * 0.05);
      $('drop').innerHTML = 'Choose another image';
      $('drop').onclick = () => {
        const i = document.createElement('input');
        i.type = 'file';
        i.accept = 'image/*';
        i.onchange = () => load(i.files[0]);
        i.click();
      };
    } catch {
      $('pickhelp').textContent = 'Could not read this photo. Try a JPEG or PNG.';
    }
  }
  // Average the central garment pixels, ignoring the photo's backdrop.
  function autoSample() {
    const w = canvas.width,
      h = canvas.height;
    const px = ctx.getImageData(0, 0, w, h).data;
    const at = (x, y) => {
      const i = (Math.floor(y) * w + Math.floor(x)) * 4;
      return [px[i], px[i + 1], px[i + 2]];
    };
    const corners = [at(2, 2), at(w - 3, 2), at(2, h - 3), at(w - 3, h - 3)];
    const bg = [0, 1, 2].map((k) => corners.reduce((a, c) => a + c[k], 0) / 4);
    const box = [w * 0.3, h * 0.25, w * 0.7, h * 0.6];
    const sum = [0, 0, 0];
    let n = 0,
      total = 0;
    for (let y = box[1]; y < box[3]; y += 3)
      for (let x = box[0]; x < box[2]; x += 3) {
        const c = at(x, y);
        total++;
        if (Math.hypot(c[0] - bg[0], c[1] - bg[1], c[2] - bg[2]) < 38) continue;
        n++;
        for (let k = 0; k < 3; k++) sum[k] += c[k];
      }
    select(w / 2, h * 0.42, w * 0.2, h * 0.17);
    if (n > total * 0.08)
      $('picked').value =
        '#' +
        sum
          .map((v) =>
            Math.round(v / n)
              .toString(16)
              .padStart(2, '0'),
          )
          .join('');
  }
  if (p) {
    const gallery = $('gallery');
    const show = async (i) => {
      gallery?.querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.img === i));
      try {
        const r = await fetch(proxy(p.images[i]));
        if (!r.ok) throw 0;
        await load(await r.blob());
      } catch {
        $('pickhelp').textContent = 'That photo could not be loaded. Try another one or a screenshot.';
      }
    };
    gallery?.querySelectorAll('button').forEach((b) => (b.onclick = () => show(+b.dataset.img)));
    gallery?.querySelectorAll('img').forEach((img) => (img.onerror = () => img.parentElement.remove()));
    if (p.colorHex) $('picked').value = p.colorHex;
    if (p.images.length) show(0);
    fitCard(p, () => $('shape').selectedIndex);
  }
  function point(e) {
    const rect = canvas.getBoundingClientRect();
    return [
      ((e.clientX - rect.left) * canvas.width) / rect.width,
      ((e.clientY - rect.top) * canvas.height) / rect.height,
    ];
  }
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    start = point(e);
    select(...start, 6);
  };
  canvas.onpointermove = (e) => {
    if (!start) return;
    const [x, y] = point(e),
      r = Math.max(Math.abs(x - start[0]), Math.abs(y - start[1])) / 2;
    if (r > 3)
      select((x + start[0]) / 2, (y + start[1]) / 2, Math.abs(x - start[0]) / 2, Math.abs(y - start[1]) / 2);
  };
  canvas.onpointerup = canvas.onpointercancel = () => (start = null);
  $('file').onchange = (e) => load(e.target.files[0]);
  $('shape').onchange = () => {
    const i = $('shape').selectedIndex;
    $('how').options[3].disabled = $('how').options[2].disabled = i >= 4;
    $('how').options[1].disabled = i >= 8;
    if ($('how').selectedOptions[0].disabled) $('how').selectedIndex = 0;
    if (p && $('fitresult')) fitCard(p, () => $('shape').selectedIndex);
  };
  $('shape').onchange();
  $('product').oninput = $('url').oninput = () => {
    const text = $('product').value + ' ' + $('url').value;
    match = profile.items.findLastIndex(
      (r) => r[7] && new RegExp('(^|[^a-z0-9])' + r[7] + '($|[^a-z0-9])', 'i').test(text),
    );
    const r = profile.items[match];
    $('found').textContent = r
      ? (match >= fitCount ? 'Local fit · ' : (profile.source || 'History') + ' · ') +
        r[1] +
        ' ' +
        r[2] +
        ' · ' +
        r[4] +
        ' · ' +
        r[3]
      : '';
    if (r) {
      if (!pic) $('picked').value = r[6];
      $('shape').selectedIndex = r[0];
      $('shape').onchange();
    }
  };
  $('add').onsubmit = (e) => {
    e.preventDefault();
    const id = $('shape').selectedIndex,
      item = make(id);
    if (!pic && !p && (match < 0 || profile.items[match][0] !== id)) {
      $('found').textContent = 'Choose an image or enter a known product number.';
      return;
    }
    const link = $('url').value;
    if (link && !/^https?:\/\//i.test(link)) {
      $('found').textContent = 'Use a web link beginning with https:// or http://';
      return;
    }
    group = Math.floor(id / 4);
    if (match >= 0 && profile.items[match][0] === id) {
      item.ref = match;
      const size = profile.items[match][3];
      item.cut = match >= fitCount ? profile.items[match][8] : profile.items[match][8] === 2 ? 2 : 1;
      if (size !== 'Unknown') item.size = size;
    }
    Object.assign(item, {
      name:
        $('product').value.trim() ||
        (item.ref != null
          ? profile.items[match][1] + ' ' + profile.items[match][2]
          : styles[id] + ' preview'),
      pic,
      patch,
      url: link,
      color: $('picked').value,
      pattern: pic
        ? ['Solid', 'Fabric', 'Print', 'Front'][$('how').selectedIndex]
        : profile.items[match]?.[9] || 'Solid',
    });
    if (p) {
      const { images, links, warnings, pic: _pic, savedAt, updatedAt, ...rest } = p;
      item.product = { ...rest, image: images[0] || null };
      const c = itemChart(p.charts, id);
      if (c) item.chart = c;
      const r = suggest(p, id);
      if (r.preview && labels(id, r.preview).includes(r.preview)) item.size = r.preview;
      keepProduct(p, { pic, shape: id }).catch(() => {});
    }
    look[group] = item;
    modal.close();
    render();
    if (p)
      toast(
        item.size
          ? 'Previewing size ' + item.size + ' · cut and drape are approximate'
          : 'Added to your outfit',
      );
  };
  if (file) load(file);
}
$('upload').onclick = () => importPhoto();
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files[0]) return importPhoto(e.dataTransfer.files[0]);
  const link = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text'))
    .trim()
    .split(/\s/)[0];
  if (/^https?:\/\//i.test(link)) fetchProduct(link);
});
document.addEventListener('paste', (e) => {
  const file = e.clipboardData.files[0];
  if (file) {
    e.preventDefault();
    return importPhoto(file);
  }
  // A product link pasted anywhere outside a text field opens it.
  const text = e.clipboardData.getData('text').trim();
  if (e.target.closest?.('input, textarea, select') || !/^https?:\/\/\S+$/i.test(text)) return;
  e.preventDefault();
  fetchProduct(text);
});

const db = new Promise((res, rej) => {
  const open = indexedDB.open('fitting-room', 3);
  open.onupgradeneeded = () => {
    const d = open.result;
    if (!d.objectStoreNames.contains('looks')) d.createObjectStore('looks', { keyPath: 'id' });
    if (!d.objectStoreNames.contains('products')) d.createObjectStore('products', { keyPath: 'url' });
    if (!d.objectStoreNames.contains('fitchecks')) d.createObjectStore('fitchecks', { keyPath: 'id' });
  };
  open.onsuccess = () => res(open.result);
  open.onerror = () => rej(open.error);
});
async function shelf(method, arg, name = 'looks') {
  const store = (await db).transaction(name, 'readwrite');
  const request = store.objectStore(name)[method](arg);
  return new Promise((res, rej) => {
    store.oncomplete = () => res(request.result);
    store.onabort = () => rej(store.error);
  });
}
const refresh = async () => {
  $('count').textContent = await shelf('count');
  $('pcount').textContent = await shelf('count', undefined, 'products');
};
refresh().catch(() => toast('Storage unavailable. Saved looks require browser storage.'));
shelf('getAll', undefined, 'fitchecks')
  .then((all) => {
    checks = all;
    render();
  })
  .catch(() => {});
$('save').onclick = async () => {
  await ready;
  popup(
    'Save look',
    `<form id="saveform"><label>Look name<input id="lookname" required maxlength="70" value="${clean(look[0].name || styles[look[0].id])} + ${clean(styles[look[1].id])}"></label>
  <small>Saved on this browser, including size charts and sampled fabrics. In comparison mode, the right outfit is saved.</small><button class="wide primary">Save look</button></form>`,
  );
  $('lookname').select();
  $('saveform').onsubmit = async (e) => {
    e.preventDefault();
    const snap = capture(),
      w = anchor ? snap.width / 2 : snap.width;
    const canvas = document.createElement('canvas');
    canvas.width = 170;
    canvas.height = 220;
    const width = Math.min(w, snap.height * 0.77);
    canvas
      .getContext('2d')
      .drawImage(snap, snap.width - w + (w - width) / 2, 0, width, snap.height, 0, 0, 170, 220);
    try {
      await shelf('put', {
        id: Date.now(),
        name: $('lookname').value,
        look: look.map(saveReference),
        pic: compact(canvas, 170, 220),
      });
      await refresh();
      modal.close();
      toast('Look saved');
    } catch {
      modal.close();
      toast('Could not save. Check browser storage.');
    }
  };
};
$('saved').onclick = async () => {
  const list = (await shelf('getAll')).reverse();
  popup(
    'Saved looks',
    list.length
      ? list
          .map(
            (
              l,
              i,
            ) => `<div class="row"><img class="lookpic" src="${l.pic}" alt=""><div class="grow"><strong>${clean(l.name)}</strong>
  <small>${l.look.map((x) => clean(styles[x.id] + ' ' + x.size)).join(' · ')}</small>
  <div><button class="link" data-load="${i}">Wear</button> &nbsp; <button class="link" data-compare="${i}">Compare</button></div></div>
  <button title="Delete" class="circle" data-delete="${i}">${icon('close')}</button></div>`,
          )
          .join('')
      : '<p>Try an outfit, then use Save look to keep it on this device.</p>',
  );
  body.querySelectorAll('[data-load]').forEach(
    (b) =>
      (b.onclick = () => {
        anchor = null;
        setLook(list[b.dataset.load].look.map(restoreReference));
        modal.close();
      }),
  );
  body.querySelectorAll('[data-compare]').forEach(
    (b) =>
      (b.onclick = () => {
        anchor = list[b.dataset.compare].look.map(restoreReference);
        update();
        modal.close();
        toast('Saved look on the left · current on the right');
      }),
  );
  body.querySelectorAll('[data-delete]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (confirm('Delete this saved look?')) {
          await shelf('delete', list[b.dataset.delete].id);
          await refresh();
          $('saved').click();
        }
      }),
  );
};
render();
