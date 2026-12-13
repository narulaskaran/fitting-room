import { show, frame, capture, ready } from './viewer.js';
import { clean, advice, labels, chart, measured } from './fit.js';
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
};
const icon = (id) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[id]}"/></svg>`;
document.querySelectorAll('[data-icon]').forEach((el) => {
  el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
  if (el.title) el.setAttribute('aria-label', el.title);
});
const profile = (await fetch('/profile', { headers: { 'X-Studio': '1' } })
  .then((r) => (r.status === 200 ? r.json() : null))
  .catch(() => null)) ?? {
  items: [],
  baseline: ['Sample top', 'Sample pants', 'Sample shoes'],
  notes: Array(3).fill('Try a size, then compare the store chart with your measurements.'),
  shorts: 'Compare waist and length with a pair you like.',
};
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
const fitCount = profile.items.length;
const records = JSON.parse(localStorage.getItem(localKey) || '[]');
profile.items.push(...records);
function recordFit() {
  const item = look[group];
  popup(
    'Record a try-on',
    `<form id="log">
    <p>Only record pieces you have actually tried. Your notes stay in this browser and appear in My fit.</p>
    <label>Brand<input required id="brand" maxlength="42" placeholder="Brand"></label>
    <label>Product or style<input required id="model" maxlength="80" value="${clean(item.name || '')}"></label>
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
function openFit() {
  popup(
    'My fit',
    `<p>${profile.source ? clean(profile.source) + ' fit history and your local try-ons.' : 'Record a try-on to start your fit history.'} Exact results apply only to that item and size. Try uses a similar silhouette.</p>
    <div class="notice">${['Tops', 'Pants', 'Shoes'].map((n, i) => `<h3>${n} · ${clean(profile.baseline[i])}</h3><p>${clean(profile.notes[i])}</p>`).join('')}<p>${clean(profile.shorts)}</p></div>
    <div class="segments" id="filter">${['Tops', 'Bottoms', 'Shoes'].map((n, i) => `<button>${n}</button>`).join('')}</div><div id="history"></div>
    <button id="measure" class="primary wide">Check a size chart</button>`,
  );
  function list(g) {
    [...$('filter').children].forEach((el, i) => {
      el.classList.toggle('on', g === i);
      el.onclick = () => list(i);
    });
    $('history').innerHTML = profile.items
      .map(([id, brand, name, size, verdict, note], i) =>
        brand && Math.floor(id / 4) === g
          ? `
      <div class="row">${thumb(id)}<div class="grow"><strong>${clean(brand)} · ${clean(size)}</strong><div>${clean(name)}</div><small>${clean(verdict)} · ${clean(note)}</small>${i >= fitCount ? `<button class="link" data-forget="${i}">Delete local note</button>` : ''}</div>
      <button class="outline" data-ref="${i}">Try</button></div>`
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
    $('measure').onclick = () => {
      group = g;
      render();
      openChart();
    };
  }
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
    <small>${item.ref != null ? 'Fit reference · similar style' : 'Photo preview'}${item.url ? ` · <a href="${clean(item.url)}" rel="noreferrer" target="_blank">View listing ↗</a>` : ''}</small></div><button class="circle" title="Remove item">${icon('close')}</button></div>`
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
function importPhoto(file) {
  popup(
    'Try a product photo',
    `
    <p>Use a store screenshot or product photo. Choose the closest shape, then sample a color or fabric. The 3D cut and drape are estimates.</p>
    <label id="drop">${icon('upload')} Drop, paste or choose an image <small>Processed on this device</small><input hidden id="file" type="file" accept="image/*"></label>
    <div id="source" hidden><canvas id="sample"></canvas><span id="mark" hidden></span></div>
    <div id="pickhelp" class="caption"></div>
    <form id="add">
    <div class="pair"><label>Shape<select id="shape">${options(styles, styles[look[group].id])}</select></label>
    <label>Apply as<select id="how"><option>Color</option><option>Repeat fabric</option><option>Chest print</option><option>Front panel</option></select></label></div>
    <div class="between"><label>Sampled color</label><input id="picked" type="color" value="${look[group].color}"></div>
    <label>Item name<input id="product" maxlength="80" placeholder="Brand and style or product number"></label>
    <label>Listing link · optional<input type="url" id="url" placeholder="https://…"></label>
    <small>Links are saved with the look. A known style number can match your fit history without a photo.</small><small id="found"></small><button class="primary wide" id="apply">Try on</button></form>`,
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
      select(canvas.width / 2, canvas.height * 0.45, Math.min(canvas.width, canvas.height) * 0.05);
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
    if (!pic && (match < 0 || profile.items[match][0] !== id)) {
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
        : profile.items[match][9] || 'Solid',
    });
    look[group] = item;
    modal.close();
    render();
  };
  if (file) load(file);
}
$('upload').onclick = () => importPhoto();
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files[0]) importPhoto(e.dataTransfer.files[0]);
});
document.addEventListener('paste', (e) => {
  const file = e.clipboardData.files[0];
  if (file) {
    e.preventDefault();
    importPhoto(file);
  }
});

const db = new Promise((res, rej) => {
  const open = indexedDB.open('fitting-room', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('looks', { keyPath: 'id' });
  open.onsuccess = () => res(open.result);
  open.onerror = () => rej(open.error);
});
async function shelf(method, arg) {
  const store = (await db).transaction('looks', 'readwrite');
  const request = store.objectStore('looks')[method](arg);
  return new Promise((res, rej) => {
    store.oncomplete = () => res(request.result);
    store.onabort = () => rej(store.error);
  });
}
const refresh = async () => {
  $('count').textContent = await shelf('count');
};
refresh().catch(() => toast('Storage unavailable. Saved looks require browser storage.'));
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
      await shelf('put', { id: Date.now(), name: $('lookname').value, look, pic: compact(canvas, 170, 220) });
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
        setLook(list[b.dataset.load].look);
        modal.close();
      }),
  );
  body.querySelectorAll('[data-compare]').forEach(
    (b) =>
      (b.onclick = () => {
        anchor = list[b.dataset.compare].look;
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
