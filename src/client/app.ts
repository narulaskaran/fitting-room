import { escapeHtml } from '../shared/html.js';
import { bodyFields, cleanShape, styles } from '../shared/sizing.js';
import {
  isFitRow,
  type FitCheckRecord,
  type FitHistoryRow,
  type LookItem,
  type PatternName,
  type Product,
  type ProfileData,
  type StoredProduct,
  type StudioStatus,
} from '../shared/types.js';
import { suggestSize } from './body.js';
import {
  byId,
  CONF_TEXT,
  formatPrice,
  hostOf,
  icon,
  type IconName,
  maybeById,
  modal,
  modalBody,
  optionsHtml,
  popup,
  progress,
  readLines,
  thumb,
  toast,
} from './dom.js';
import { advice, chart, labels, measured } from './fit.js';
import { openFitCheck } from './fitcheck.js';
import {
  type ModalContext,
  openFit,
  openMeasurements,
  openSavedLooks,
  openSaveLook,
  openShortlist,
  recordFit,
  refreshNotes,
  openWatching,
} from './modals.js';
import { refreshMark } from './watches.js';
import { importPhoto } from './photos.js';
import { initialize, savedShape, shelf, tryonIds } from './storage.js';
import { initWeightPreview } from './weight.js';
import { capture, frame, reshape, setLikeness, show } from './viewer.js';

document.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
  el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon as IconName));
  if (el.title) el.setAttribute('aria-label', el.title);
});

const profile: ProfileData = {
  items: [],
  baseline: ['', '', ''],
  notes: [
    'Compare your chest measurement with the store’s chart.',
    'Check both waist and inseam against trousers you like.',
    'Measure your longer foot from heel to toe and check the store’s chart.',
  ],
  shorts: 'Compare waist and length with a pair you like.',
};

Object.assign(
  profile,
  await fetch('/profile', { headers: { 'X-Studio': '1' } })
    .then((r) => (r.status === 200 ? r.json() : { notesEnabled: r.headers.has('X-Notes-Enabled') }))
    .catch(() => null),
);

const colors: Record<string, string> = {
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

const defaultColorNames = [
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
] as const;

const makeItem = (id: number): LookItem => ({
  id,
  color: colors[defaultColorNames[id]],
  pattern: 'Solid',
  cut: 1,
  length: 0,
  size: (profile.defaults || ['M', '32×32', 'M', '10'])[id >= 8 ? 3 : id === 7 ? 2 : id >= 4 ? 1 : 0],
});

const initialLook = (): LookItem[] => [makeItem(0), makeItem(5), makeItem(8)];

let look: LookItem[] = initialLook();
let anchor: LookItem[] | null = null;
let group = 0;
let fitCount = profile.items.length;
let checks: FitCheckRecord[] = [];

const dlg = modal();
byId('dismiss').onclick = () => dlg.close();
dlg.addEventListener('click', (e) => {
  if (e.target === dlg && e.clientX < dlg.getBoundingClientRect().left) dlg.close();
});

let status: StudioStatus;
let records: FitHistoryRow[];
try {
  status = (await (await fetch('/api/status')).json()) as StudioStatus;
  records = await initialize(status.store, profile.baseCount ?? fitCount, toast);
} catch (error) {
  const toastEl = byId('toast');
  toastEl.textContent = 'Could not load the studio. Reload to retry.';
  toastEl.hidden = false;
  throw error;
}
profile.items.push(...records);

// Saved numeric references predate sync: keep local offsets relative to the original history.
function saveReference(item: LookItem): LookItem {
  const base = profile.baseCount ?? fitCount;
  const ref = item.ref;
  if (ref == null || ref < base) return { ...item };
  if (tryonIds[ref - fitCount]) return { ...item, ref: undefined, tryonRef: tryonIds[ref - fitCount] };
  if (ref >= fitCount) return { ...item, ref: base + ref - fitCount };
  const row = profile.items[ref];
  const notesRef: [string, string] | undefined = isFitRow(row) ? [row[1], row[2]] : undefined;
  return { ...item, ref: undefined, notesRef };
}

function restoreReference({ notesRef, tryonRef, ...item }: LookItem): LookItem {
  const base = profile.baseCount ?? fitCount;
  if (tryonRef) {
    const index = tryonIds.indexOf(tryonRef);
    item.ref = index < 0 ? undefined : fitCount + index;
  } else if (notesRef) {
    const index = profile.items.findIndex(
      (row) => row.length > 0 && row[1] === notesRef[0] && row[2] === notesRef[1],
    );
    item.ref = index < 0 ? undefined : index;
  } else if (item.ref != null && item.ref >= base) {
    item.ref += fitCount - base;
  }
  return item;
}

function update(): void {
  show(anchor || look, anchor ? look : null);
  const compareBtn = byId('compare');
  compareBtn.setAttribute('aria-pressed', String(Boolean(anchor)));
  if (compareBtn.lastChild) compareBtn.lastChild.nodeValue = anchor ? 'End compare' : 'Compare';
  byId('comparelabel').hidden = !anchor;
  byId('stage').classList.toggle('split', Boolean(anchor));
}

function setLook(next: LookItem[]): void {
  look = next;
  render();
}

const refreshCounts = async (): Promise<void> => {
  byId('count').textContent = String(await shelf('count'));
};

async function keepProduct(
  p: Product | StoredProduct,
  extra: { pic?: string | null; shape?: number } = {},
): Promise<void> {
  const old = await shelf('get', p.url, 'products').catch(() => undefined);
  const rest = { ...p } as Record<string, unknown>;
  delete rest.warnings;
  delete rest.digest;
  await shelf(
    'put',
    {
      ...old,
      ...(rest as unknown as Omit<Product, 'warnings' | 'digest'>),
      ...extra,
      pic: extra.pic || old?.pic || null,
      savedAt: old?.savedAt || Date.now(),
      updatedAt: Date.now(),
    },
    'products',
  ).catch((error) => {
    toast('Could not save to Considering.');
    throw error;
  });
  await refreshCounts();
}

function openChart(): void {
  popup('Size comparison');
  chart(look[group], group, {
    body: modalBody(),
    save: () => {
      dlg.close();
      render();
      toast('Comparison kept with this item');
    },
  });
}

let fetchToken = 0;
async function fetchProduct(url: string, text?: string): Promise<void> {
  const token = ++fetchToken;
  const step = progress('Checking the listing', hostOf(url));
  const steps = maybeById('steps');
  let product: Product | undefined;
  let error: string | undefined;

  try {
    const res = await fetch('/api/product', {
      method: 'POST',
      headers: { 'X-Studio': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, text }),
    });
    if (!res.ok) throw new Error();
    await readLines<{ step?: string; product?: Product; error?: string }>(res, (m) => {
      if (token !== fetchToken) return;
      if (m.step) step(m.step);
      if (m.product) product = m.product;
      if (m.error) error = m.error;
    });
  } catch {
    error ||= 'The studio server could not be reached.';
  }
  if (token !== fetchToken) return;
  const isCurrentProgress = () => dlg.open && maybeById('steps') === steps;
  if (product) {
    const saved = await keepProduct(product).then(
      () => true,
      () => false,
    );
    // The user may have opened another product or dialog during the save.
    if (token !== fetchToken) return;
    if (isCurrentProgress()) importPhoto(ctx, null, product);
    else if (saved) toast('Saved to Considering · ' + (product.name || hostOf(url)));
    const link = byId<HTMLInputElement>('link');
    if (link.value.trim() === url) link.value = '';
  } else if (isCurrentProgress()) {
    byId('title').textContent = 'Try another way';
    modalBody().innerHTML = `<p class="warn">${escapeHtml(error || 'Nothing useful was found on that page.')}</p>
    <form id="pasteform"><label>Paste the size chart or product details instead
    <textarea id="pastetext" rows="8" required maxlength="60000" placeholder="On the store page, copy the size chart (and the product name) and paste it here."></textarea></label>
    <button class="primary wide">Read pasted text</button></form>
    <p>Or <button class="link" id="photoinstead">use a screenshot or photo</button> of the product.</p>`;
    byId<HTMLFormElement>('pasteform').onsubmit = (e) => {
      e.preventDefault();
      void fetchProduct(url, byId<HTMLTextAreaElement>('pastetext').value);
    };
    byId('photoinstead').onclick = () => {
      importPhoto(ctx);
      byId<HTMLInputElement>('url').value = url;
    };
  } else if (error) {
    toast(error);
  }
}

const ctx: ModalContext & Parameters<typeof importPhoto>[0] & Parameters<typeof openFitCheck>[0] = {
  profile,
  records,
  getFitCount: () => fitCount,
  setFitCount: (n) => (fitCount = n),
  getChecks: () => checks,
  setChecks: (next) => (checks = next),
  getLook: () => look,
  setLook,
  getAnchor: () => anchor,
  setAnchor: (next) => (anchor = next),
  getGroup: () => group,
  setGroup: (g) => (group = g),
  makeItem,
  saveReference,
  restoreReference,
  keepProduct,
  render,
  update,
  refreshCounts,
  openChart,
  openFitCheck: () => openFitCheck(ctx),
  fetchProduct,
  importPhoto: (file, product) => importPhoto(ctx, file, product),
  hasList: () => Boolean(status?.store),
};

// Size guidance for an item fetched from a store listing.
function productGuide(item: LookItem): void {
  const r = suggestSize(item.product!, item.id, profile, checks);
  const conf = CONF_TEXT[r.confidence];
  const other = Boolean(
    r.preview && r.preview !== item.size && labels(item.id, r.preview).includes(r.preview),
  );
  const guideEl = byId('guide');
  guideEl.innerHTML = r.size
    ? `<h3>${icon('ruler')}Suggested size · ${escapeHtml(r.size)} <span class="conf ${r.confidence}">${conf}</span></h3>
      ${r.reasons
        .slice(0, 3)
        .map((n) => `<p>${escapeHtml(n)}</p>`)
        .join('')}
      ${other ? `<p>You are previewing ${escapeHtml(item.size)}. <button id="wearsuggested">Preview ${escapeHtml(r.preview)}</button></p>` : ''}`
    : `<h3>${icon('ruler')}${r.missing.length ? 'Add your measurements' : 'No size suggestion yet'}</h3><p>${r.missing.length ? 'Enter your ' + r.missing.map((k) => bodyFields[k].toLowerCase()).join(' and ') + ' to get a size from this store’s chart.' : 'This listing has no size chart we could read. Paste the chart text from the store to compare.'}</p>`;
  guideEl.insertAdjacentHTML(
    'beforeend',
    `<div class="between"><button id="mymeasure">Your measurements ${icon('arrow')}</button>${item.chart ? '<button id="chart">Size chart</button>' : ''}<button id="historyLink">Fit history</button></div>`,
  );
  const wearBtn = maybeById('wearsuggested');
  if (wearBtn && r.preview) {
    wearBtn.onclick = () => {
      item.size = r.preview!;
      render();
    };
  }
  byId('mymeasure').onclick = () => openMeasurements(ctx, render);
  const chartBtn = maybeById('chart');
  if (chartBtn) chartBtn.onclick = openChart;
  byId('historyLink').onclick = () => openFit(ctx);
}

function setPressedButtons(container: ParentNode, isPressed: (button: HTMLButtonElement) => boolean): void {
  container.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
    button.setAttribute('aria-pressed', String(isPressed(button)));
  });
}

function render(): void {
  const item = look[group];
  renderCategories();
  renderStyles(item);
  renderReference(item);
  renderColors(item);
  renderPatterns(item);
  renderSizes(item);
  byId('logfit').onclick = () => recordFit(ctx);
  byId('focus').innerHTML = icon((['tee', 'pants', 'shoe'] as const)[group]);
  if (item.product) productGuide(item);
  else basicGuide(item);
  update();
}

function renderCategories(): void {
  [...byId('tabs').children].forEach((b, i) => {
    b.classList.toggle('on', group === i);
    b.setAttribute('aria-pressed', String(group === i));
    (b as HTMLElement).onclick = () => {
      group = i;
      render();
    };
  });
}

function renderStyles(item: LookItem): void {
  const optionsEl = byId('options');
  optionsEl.innerHTML = styles
    .map((name, id) =>
      Math.floor(id / 4) === group
        ? `<button data-id="${id}" class="${id === item.id ? 'on' : ''}">${thumb(id)}${name}</button>`
        : '',
    )
    .join('');
  optionsEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.onclick = () => {
      const nextId = Number(b.dataset.id);
      if (item.id === nextId) return;
      look[group] = makeItem(nextId);
      render();
      byId('options').querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    };
  });
  setPressedButtons(optionsEl, (button) => Number(button.dataset.id) === item.id);
}

function renderReference(item: LookItem): void {
  const refEl = byId('reference');
  refEl.innerHTML = item.name
    ? `<div class="row">${item.pic ? `<img alt="" src="${item.pic}">` : ''}<div class="grow"><strong>${escapeHtml(item.name)}</strong>
    <small>${item.product ? escapeHtml([item.product.brand, formatPrice(item.product)].filter(Boolean).join(' · ')) : item.ref != null ? 'Fit reference · similar style' : 'Photo preview'}${item.url ? ` · <a href="${escapeHtml(item.url)}" rel="noreferrer" target="_blank">View listing ↗</a>` : ''}</small></div><button class="circle" title="Remove item">${icon('close')}</button></div>`
    : '';
  if (item.name) {
    refEl.querySelector<HTMLButtonElement>('button')!.onclick = () => {
      look[group] = makeItem(item.id);
      render();
    };
  }
}

function renderColors(item: LookItem): void {
  byId('tone').textContent = Object.keys(colors).find((k) => colors[k] === item.color) || item.color;
  const colorsEl = byId('colors');
  colorsEl.innerHTML =
    Object.entries(colors)
      .map(
        ([name, c]) =>
          `<button class="swatch ${item.color === c ? 'on' : ''}" style="--swatch:${c}" title="${name}" aria-label="${name}" data-c="${c}"></button>`,
      )
      .join('') +
    `<label id="custom" title="Custom color"><input type="color" aria-label="Custom color" value="${item.color}"></label>`;

  const tint = (c: string) => {
    item.color = c;
    if (['Fabric', 'Front'].includes(item.pattern)) item.pattern = 'Solid';
  };
  colorsEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.onclick = () => {
      tint(b.dataset.c!);
      render();
      byId('colors').querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    };
  });
  setPressedButtons(colorsEl, (button) => button.dataset.c === item.color);
  const customInput = byId('custom').firstChild as HTMLInputElement;
  customInput.oninput = () => {
    tint(customInput.value);
    byId('tone').textContent = item.color;
    update();
  };
  customInput.onchange = render;
}

function renderPatterns(item: LookItem): void {
  const patterns: PatternName[] = [
    'Solid',
    'Stripe',
    'Check',
    ...(item.patch ? (['Fabric', ...(group === 0 ? ['Print', 'Front'] : [])] as PatternName[]) : []),
  ];
  const fabricEl = byId('fabric');
  fabricEl.innerHTML =
    group === 2
      ? ''
      : `<h3>Pattern</h3><div class="segments">${patterns.map((n) => `<button class="${n === item.pattern ? 'on' : ''}">${n}</button>`).join('')}</div>
    ${!['Solid', 'Front'].includes(item.pattern) ? `<label>Pattern scale<input id="scale" type="range" min="2" max="22" value="${item.scale || 10}"></label>` : ''}`;
  fabricEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
    b.onclick = () => {
      item.pattern = b.textContent as PatternName;
      render();
      byId('fabric').querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    };
  });
  setPressedButtons(fabricEl, (button) => button.textContent === item.pattern);
  const scaleInput = maybeById<HTMLInputElement>('scale');
  if (scaleInput) {
    scaleInput.oninput = () => {
      item.scale = +scaleInput.value;
      update();
    };
  }
}

function renderSizes(item: LookItem): void {
  const pants = group === 1 && item.id !== 7;
  const sizes = labels(item.id, item.size);
  if (pants) for (let i = 0; i < sizes.length; i++) sizes[i] = sizes[i].split('×')[0];

  const sizesEl = byId('sizes');
  sizesEl.innerHTML =
    `<div class="pair"><label>${pants ? 'Waist' : group === 2 ? 'US men’s size' : 'Size'}<select id="size">${optionsHtml(sizes, pants ? item.size.split('×')[0] : item.size)}</select></label>
    ${
      pants
        ? `<label>Inseam<select id="inseam">${optionsHtml(
            Array.from({ length: 13 }, (_, i) => String(26 + i)),
            item.size.split('×')[1],
          )}</select></label>`
        : group === 0 || item.id === 7
          ? `<label>Cut<select id="cut">${optionsHtml(['Fitted', 'Regular', 'Relaxed'], ['Fitted', 'Regular', 'Relaxed'][item.cut])}</select></label>`
          : '<div class="caption" style="align-self:end">Shoe size is for comparison only.</div>'
    }</div>
    ${pants ? `<label style="margin-top:12px">Leg shape<select id="cut">${optionsHtml(['Tapered', 'Regular', 'Wide'], ['Tapered', 'Regular', 'Wide'][item.cut])}</select></label>` : ''}`;

  const onSizeChange = (event: Event) => {
    item.size =
      byId<HTMLSelectElement>('size').value +
      (pants ? '×' + byId<HTMLSelectElement>('inseam').value : '');
    const cutSel = maybeById<HTMLSelectElement>('cut');
    if (cutSel) item.cut = cutSel.selectedIndex;
    const id = (event.currentTarget as HTMLSelectElement).id;
    render();
    byId(id).focus({ preventScroll: true });
  };
  sizesEl.querySelectorAll<HTMLSelectElement>('select').forEach((s) => (s.onchange = onSizeChange));

  if (group === 0 || item.id === 7) {
    sizesEl.insertAdjacentHTML(
      'beforeend',
      `<details><summary>Adjust length</summary><label>${item.id === 7 ? 'Shorts hem' : 'Shirt hem'}<input id="length" type="range" min="-4" max="5" value="${item.length || 0}"></label></details>`,
    );
    const lenInput = byId<HTMLInputElement>('length');
    lenInput.oninput = () => {
      item.length = +lenInput.value;
      update();
    };
  }
}

function basicGuide(item: LookItem): void {
  const [title, note] = advice(item, group, profile);
  const check = measured(item, group);
  const resultHtml = [check.summary, check.delta]
    .filter((n): n is string => Boolean(n))
    .map((n) => `<p>${escapeHtml(n)}</p>`)
    .join('');
  byId('guide').innerHTML = `<h3>${icon('ruler')}${escapeHtml(title)}</h3><p>${escapeHtml(note)}</p>${resultHtml}
    <div class="between"><button id="chart">${item.chart ? 'Review comparison' : 'Check size chart'} ${icon('arrow')}</button><button id="historyLink">Fit history</button></div>`;
  byId('chart').onclick = openChart;
  byId('historyLink').onclick = () => openFit(ctx);
}

// ---------- Initial wiring ----------

setLikeness(savedShape()?.likeness);
reshape(cleanShape(savedShape()?.shape));
initWeightPreview();
if (profile.notesPending) void refreshNotes(ctx);

{
  const { ai } = status;
  const who = ai && { codex: 'Codex', claude: 'Claude', api: 'Claude' }[ai.mode];
  byId('aistatus').textContent = ai
    ? `${who} reads size charts and fit notes · ${ai.model} · ${ai.effort} effort`
    : 'Basic chart reading is on. AI is optional.';
}

byId<HTMLFormElement>('linkform').onsubmit = (e) => {
  e.preventDefault();
  void fetchProduct(byId<HTMLInputElement>('link').value.trim());
};

byId<HTMLInputElement>('link').addEventListener('paste', (e) => {
  const t = e.clipboardData?.getData('text').trim() || '';
  if (!/^https?:\/\/\S+$/i.test(t)) return;
  e.preventDefault();
  byId<HTMLInputElement>('link').value = t;
  void fetchProduct(t);
});

byId('profile').onclick = () => openFit(ctx);
byId('watchalert').onclick = () => void openWatching(ctx);
// Only a studio that keeps records has watches to report.
if (ctx.hasList()) {
  void refreshMark();
  window.addEventListener('focus', () => void refreshMark());
  setInterval(() => void refreshMark(), 60_000);
}
byId('shortlist').onclick = () => void openShortlist(ctx).catch(() => toast('Storage unavailable.'));
byId('fitcheck').onclick = () => void openFitCheck(ctx);
byId('upload').onclick = () => importPhoto(ctx);
byId('save').onclick = () => void openSaveLook(ctx);
byId('saved').onclick = () => void openSavedLooks(ctx);

byId('compare').onclick = () => {
  anchor = anchor ? null : structuredClone(look);
  update();
  if (anchor) toast('Left is pinned. Change the outfit on the right.');
};
byId('clear').onclick = () => {
  setLook(initialLook());
  frame();
};
byId('focus').onclick = () => frame(group ? 'bottom' : 'top');
byId('face').onclick = () => frame('face');
byId('reset').onclick = () => frame();
byId('expand').onclick = () => document.body.classList.toggle('large');
byId('camera').onclick = () => {
  const a = document.createElement('a');
  a.download = 'my-look.png';
  a.href = capture().toDataURL();
  a.click();
};

document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer?.files[0]) {
    importPhoto(ctx, e.dataTransfer.files[0]);
    return;
  }
  const link = (e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text') || '')
    .trim()
    .split(/\s/)[0];
  if (/^https?:\/\//i.test(link)) void fetchProduct(link);
});

document.addEventListener('paste', (e) => {
  const file = e.clipboardData?.files[0];
  if (file) {
    e.preventDefault();
    importPhoto(ctx, file);
    return;
  }
  // A product link pasted anywhere outside a text field opens it.
  const text = e.clipboardData?.getData('text').trim() || '';
  const target = e.target as HTMLElement | null;
  if (target?.closest?.('input, textarea, select') || !/^https?:\/\/\S+$/i.test(text)) return;
  e.preventDefault();
  void fetchProduct(text);
});

refreshCounts().catch(() => toast('Storage unavailable.'));
shelf('getAll', undefined, 'fitchecks')
  .then((all) => {
    checks = all;
    render();
  })
  .catch(() => {});

render();

if (status.store) {
  const review = () => {
    if (location.hash === '#setup') void import('./setup.js').then((m) => m.reviewSetup());
  };
  window.addEventListener('hashchange', review);
  review();
}
