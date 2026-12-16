import { escapeHtml } from '../shared/html.js';
import { bodyFields, groupOf, itemChart, needs, styles } from '../shared/sizing.js';
import {
  isFitRow,
  type FitCheckRecord,
  type LookItem,
  type PatternName,
  type Product,
  type ProfileData,
  type StoredProduct,
} from '../shared/types.js';
import { bodyInputs, chartTable, styleCheckHtml, suggestSize } from './body.js';
import {
  byId,
  compactCanvas,
  CONF_TEXT,
  formatPrice,
  icon,
  maybeById,
  modal,
  optionsHtml,
  popup,
  proxyUrl,
  toast,
} from './dom.js';
import { labels } from './fit.js';

export interface PhotoImportContext {
  profile: ProfileData;
  getFitCount(): number;
  getChecks(): FitCheckRecord[];
  getLook(): LookItem[];
  getGroup(): number;
  setGroup(g: number): void;
  makeItem(id: number): LookItem;
  keepProduct(p: Product | StoredProduct, extra?: { pic?: string | null; shape?: number }): Promise<void>;
  render(): void;
}

function renderFitCard(
  p: Product | StoredProduct,
  getId: () => number,
  ctx: PhotoImportContext,
): void {
  const id = getId();
  const g = groupOf(id);
  const checks = ctx.getChecks();
  const draw = () => {
    const r = suggestSize(p, getId(), ctx.profile, checks);
    byId('fitresult').innerHTML =
      `<div class="between"><h3>${icon('ruler')} Your size</h3>${r.size ? `<span class="conf ${r.confidence}">${CONF_TEXT[r.confidence]}</span>` : ''}</div>
    ${
      r.size
        ? `<div class="bigsize">${escapeHtml(r.size)}${r.alternate ? `<small>or ${escapeHtml(r.alternate)}</small>` : ''}</div>`
        : `<p>${r.missing.length ? 'Add your ' + r.missing.map((k) => bodyFields[k].toLowerCase()).join(' and ') + ' below to get a size.' : 'No size chart was found for this listing. Paste the chart text from the store page for a suggestion.'}</p>`
    }
    ${r.reasons.length ? `<ul class="reasons">${r.reasons.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>` : ''}
    ${r.method ? `<small>Based on ${escapeHtml(r.method)}${checks.length ? ` · ${checks.length} fit check${checks.length > 1 ? 's' : ''}` : ''}${p.sources?.length ? ' · read from ' + escapeHtml(p.sources.join(', ')) : ''}</small>` : ''}
    ${p.charts.map((c) => `<details><summary>${c.kind === 'body' ? 'Body size chart' : 'Garment measurements'} · inches${c.generic ? ' · generic' : ''}</summary>${chartTable(c, r.size, getId())}</details>`).join('')}
    ${p.style ? styleCheckHtml(p.style) : ''}
    ${p.fitNotes?.length ? `<details><summary>Fit notes from the listing</summary><ul class="reasons">${p.fitNotes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul></details>` : ''}`;
    byId('apply').textContent = r.preview ? 'Try on in ' + r.preview : 'Try on';
  };
  const box = byId('bodyform');
  if (box.dataset.group !== String(g)) {
    box.dataset.group = String(g);
    const keys = g === 2 ? [...needs[g], 'footWidth' as const] : needs[g];
    bodyInputs(keys, box, checks, draw);
  }
  byId<HTMLDetailsElement>('bodybox').open = !suggestSize(p, id, ctx.profile, checks).size;
  draw();
}

export function importPhoto(
  ctx: PhotoImportContext,
  file?: Blob | null,
  product?: Product | StoredProduct | null,
): void {
  const p = product || null;
  const look = ctx.getLook();
  const currentGroup = ctx.getGroup();
  const startShape = p?.shape ?? look[currentGroup].id;
  const warnings = p && 'warnings' in p ? p.warnings : undefined;

  popup(
    p ? 'Try it on' : 'Try a product photo',
    `${
      p
        ? `<div class="producthead"><div class="grow"><small>${escapeHtml([p.brand, p.site].filter((x, i, a) => x && a.indexOf(x) === i).join(' · '))}</small>
      <strong>${escapeHtml(p.name || 'Product')}</strong><small>${escapeHtml([formatPrice(p), p.material].filter(Boolean).join(' · '))}</small></div>
      <a class="btn outline" href="${escapeHtml(p.url)}" rel="noreferrer" target="_blank">Listing ↗</a></div>
      ${warnings?.length ? `<p class="warn">${escapeHtml(warnings[0])}</p>` : ''}
      <div id="fitcard" class="notice"><div id="fitresult"></div><details id="bodybox"><summary>Your measurements and fit preference</summary><div id="bodyform"></div></details></div>
      ${p.images.length ? `<h3>Photos</h3><div id="gallery">${p.images.map((src, i) => `<button type="button" data-img="${i}" class="${i ? '' : 'on'}"><img loading="lazy" alt="" src="${proxyUrl(src)}"></button>`).join('')}</div>` : ''}
      <p>Tap the garment to sample its color, or drag across fabric or a graphic. The 3D cut and drape are estimates.</p>`
        : '<p>Use a store screenshot or product photo. Choose the closest shape, then sample a color or fabric. The 3D cut and drape are estimates.</p>'
    }
    <label id="drop">${icon('upload')} ${p ? 'Use a different photo or screenshot' : 'Drop, paste or choose an image'} <small>Processed on this device</small><input hidden id="file" type="file" accept="image/*"></label>
    <div id="source" hidden><canvas id="sample"></canvas><span id="mark" hidden></span></div>
    <div id="pickhelp" class="caption"></div>
    <form id="add">
    <div class="pair"><label>Shape<select id="shape">${optionsHtml(styles, styles[startShape])}</select></label>
    <label>Apply as<select id="how"><option>Color</option><option>Repeat fabric</option><option>Chest print</option><option>Front panel</option></select></label></div>
    <div class="between"><label>Sampled color</label><input id="picked" type="color" value="${look[currentGroup].color}"></div>
    <label>Item name<input id="product" maxlength="80" placeholder="Brand and style or product number" value="${escapeHtml(p ? [p.brand && !String(p.name).toLowerCase().includes(String(p.brand).toLowerCase()) ? p.brand : '', p.name].filter(Boolean).join(' ').slice(0, 80) : '')}"></label>
    <label ${p ? 'hidden' : ''}>Listing link · optional<input type="url" id="url" placeholder="https://…" value="${escapeHtml(p?.url || '')}"></label>
    <small ${p ? 'hidden' : ''}>Links are saved with the look. A known style number can match your fit history without a photo.</small><small id="found"></small><button class="primary wide" id="apply">${p ? 'Try on in the suggested size' : 'Try on'}</button></form>`,
  );

  const canvas = byId<HTMLCanvasElement>('sample');
  const canvasCtx = canvas.getContext('2d', { willReadFrequently: true })!;
  const pickedInput = byId<HTMLInputElement>('picked');
  const shapeSelect = byId<HTMLSelectElement>('shape');
  const howSelect = byId<HTMLSelectElement>('how');
  const productInput = byId<HTMLInputElement>('product');
  const urlInput = byId<HTMLInputElement>('url');

  let pic: string | undefined;
  let patch: string | undefined;
  let start: [number, number] | null = null;
  let match = -1;

  function select(x: number, y: number, r: number, h = r): void {
    r = Math.max(1, Math.min(r, canvas.width / 2));
    h = Math.max(1, Math.min(h, canvas.height / 2));
    x = Math.min(canvas.width - r, Math.max(r, x));
    y = Math.min(canvas.height - h, Math.max(h, y));
    const tile = document.createElement('canvas');
    tile.width = tile.height = 192;
    const tileCtx = tile.getContext('2d')!;
    tileCtx.drawImage(canvas, x - r, y - h, 2 * r, 2 * h, 0, 0, 192, 192);
    patch = tile.toDataURL('image/png');
    const sample = tileCtx.getImageData(0, 0, 192, 192).data;
    const rgb = [0, 0, 0];
    for (let j = 0; j < sample.length; j += 16) for (let k = 0; k < 3; k++) rgb[k] += sample[j + k];
    pickedInput.value =
      '#' +
      rgb
        .map((c) =>
          Math.round((c * 16) / sample.length)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('');
    const rect = canvas.getBoundingClientRect();
    const ratio = rect.width / canvas.width;
    const mark = byId('mark');
    mark.hidden = false;
    Object.assign(mark.style, {
      left: canvas.offsetLeft + (x - r) * ratio + 'px',
      top: (y - h) * ratio + 'px',
      width: 2 * r * ratio + 'px',
      height: 2 * h * ratio + 'px',
    });
    byId('pickhelp').textContent =
      'Tap for color or drag around fabric or a graphic. For Front panel, select the torso from below the collar to the hem, excluding sleeves.';
  }

  // Average the central garment pixels, ignoring the photo's backdrop.
  function autoSample(): void {
    const w = canvas.width;
    const h = canvas.height;
    const px = canvasCtx.getImageData(0, 0, w, h).data;
    const at = (x: number, y: number): [number, number, number] => {
      const i = (Math.floor(y) * w + Math.floor(x)) * 4;
      return [px[i], px[i + 1], px[i + 2]];
    };
    const corners = [at(2, 2), at(w - 3, 2), at(2, h - 3), at(w - 3, h - 3)];
    const bg = [0, 1, 2].map((k) => corners.reduce((a, c) => a + c[k], 0) / 4);
    const box = [w * 0.3, h * 0.25, w * 0.7, h * 0.6];
    const sum = [0, 0, 0];
    let n = 0;
    let total = 0;
    for (let y = box[1]; y < box[3]; y += 3) {
      for (let x = box[0]; x < box[2]; x += 3) {
        const c = at(x, y);
        total++;
        if (Math.hypot(c[0] - bg[0], c[1] - bg[1], c[2] - bg[2]) < 38) continue;
        n++;
        for (let k = 0; k < 3; k++) sum[k] += c[k];
      }
    }
    select(w / 2, h * 0.42, w * 0.2, h * 0.17);
    if (n > total * 0.08) {
      pickedInput.value =
        '#' +
        sum
          .map((v) =>
            Math.round(v / n)
              .toString(16)
              .padStart(2, '0'),
          )
          .join('');
    }
  }

  async function load(f: Blob | null | undefined): Promise<void> {
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const k = Math.min(1, 1000 / Math.max(bmp.width, bmp.height));
      canvas.width = Math.max(1, bmp.width * k);
      canvas.height = Math.max(1, bmp.height * k);
      canvasCtx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      bmp.close();
      byId('source').hidden = false;
      pic = compactCanvas(
        canvas,
        160,
        Math.min(480, Math.max(1, Math.round((160 * canvas.height) / canvas.width))),
      );
      if (p) autoSample();
      else select(canvas.width / 2, canvas.height * 0.45, Math.min(canvas.width, canvas.height) * 0.05);
      const drop = byId('drop');
      drop.innerHTML = 'Choose another image';
      drop.onclick = () => {
        const i = document.createElement('input');
        i.type = 'file';
        i.accept = 'image/*';
        i.onchange = () => void load(i.files?.[0]);
        i.click();
      };
    } catch {
      byId('pickhelp').textContent = 'Could not read this photo. Try a JPEG or PNG.';
    }
  }

  if (p) {
    const gallery = maybeById('gallery');
    const showGallery = async (i: number) => {
      gallery?.querySelectorAll<HTMLButtonElement>('button').forEach((b) =>
        b.classList.toggle('on', Number(b.dataset.img) === i),
      );
      try {
        const r = await fetch(proxyUrl(p.images[i]));
        if (!r.ok) throw new Error('Image fetch failed');
        await load(await r.blob());
      } catch {
        byId('pickhelp').textContent = 'That photo could not be loaded. Try another one or a screenshot.';
      }
    };
    gallery?.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      b.onclick = () => void showGallery(Number(b.dataset.img));
    });
    gallery?.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      img.onerror = () => img.parentElement?.remove();
    });
    if (p.colorHex) pickedInput.value = p.colorHex;
    if (p.images.length) void showGallery(0);
    renderFitCard(p, () => shapeSelect.selectedIndex, ctx);
  }

  function point(e: PointerEvent): [number, number] {
    const rect = canvas.getBoundingClientRect();
    return [
      ((e.clientX - rect.left) * canvas.width) / rect.width,
      ((e.clientY - rect.top) * canvas.height) / rect.height,
    ];
  }

  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    start = point(e);
    select(start[0], start[1], 6);
  };
  canvas.onpointermove = (e) => {
    if (!start) return;
    const [x, y] = point(e);
    const r = Math.max(Math.abs(x - start[0]), Math.abs(y - start[1])) / 2;
    if (r > 3) {
      select((x + start[0]) / 2, (y + start[1]) / 2, Math.abs(x - start[0]) / 2, Math.abs(y - start[1]) / 2);
    }
  };
  canvas.onpointerup = canvas.onpointercancel = () => (start = null);

  byId<HTMLInputElement>('file').onchange = (e) => {
    const target = e.target as HTMLInputElement;
    void load(target.files?.[0]);
  };

  const onShapeChange = () => {
    const i = shapeSelect.selectedIndex;
    howSelect.options[3].disabled = howSelect.options[2].disabled = i >= 4;
    howSelect.options[1].disabled = i >= 8;
    if (howSelect.selectedOptions[0]?.disabled) howSelect.selectedIndex = 0;
    if (p && maybeById('fitresult')) renderFitCard(p, () => shapeSelect.selectedIndex, ctx);
  };
  shapeSelect.onchange = onShapeChange;
  onShapeChange();

  const onTextInput = () => {
    const text = productInput.value + ' ' + urlInput.value;
    match = ctx.profile.items.findLastIndex(
      (r) =>
        isFitRow(r) &&
        Boolean(r[7]) &&
        new RegExp('(^|[^a-z0-9])' + r[7] + '($|[^a-z0-9])', 'i').test(text),
    );
    const r = match >= 0 ? ctx.profile.items[match] : undefined;
    byId('found').textContent = isFitRow(r)
      ? (match >= ctx.getFitCount() ? 'Local fit · ' : (ctx.profile.source || 'History') + ' · ') +
        r[1] +
        ' ' +
        r[2] +
        ' · ' +
        r[4] +
        ' · ' +
        r[3]
      : '';
    if (isFitRow(r)) {
      if (!pic && r[6]) pickedInput.value = r[6];
      shapeSelect.selectedIndex = r[0];
      onShapeChange();
    }
  };
  productInput.oninput = urlInput.oninput = onTextInput;

  byId<HTMLFormElement>('add').onsubmit = (e) => {
    e.preventDefault();
    const id = shapeSelect.selectedIndex;
    const item = ctx.makeItem(id);
    const matchedRow = match >= 0 ? ctx.profile.items[match] : undefined;
    const hasMatch = isFitRow(matchedRow) && matchedRow[0] === id;

    if (!pic && !p && !hasMatch) {
      byId('found').textContent = 'Choose an image or enter a known product number.';
      return;
    }
    const link = urlInput.value;
    if (link && !/^https?:\/\//i.test(link)) {
      byId('found').textContent = 'Use a web link beginning with https:// or http://';
      return;
    }
    const nextGroup = Math.floor(id / 4);
    ctx.setGroup(nextGroup);
    if (hasMatch && isFitRow(matchedRow)) {
      item.ref = match;
      const size = matchedRow[3];
      const cut = matchedRow[8] ?? 1;
      item.cut = match >= ctx.getFitCount() ? cut : cut === 2 ? 2 : 1;
      if (size !== 'Unknown') item.size = size;
    }
    const patterns: PatternName[] = ['Solid', 'Fabric', 'Print', 'Front'];
    Object.assign(item, {
      name:
        productInput.value.trim() ||
        (item.ref != null && isFitRow(matchedRow)
          ? matchedRow[1] + ' ' + matchedRow[2]
          : styles[id] + ' preview'),
      pic,
      patch,
      url: link,
      color: pickedInput.value,
      pattern: pic
        ? patterns[howSelect.selectedIndex]
        : ((isFitRow(matchedRow) ? matchedRow[9] : undefined) as PatternName) || 'Solid',
    });
    if (p) {
      const { images, links: _links, ...rest } = p;
      const cleanRest = { ...rest } as Record<string, unknown>;
      delete cleanRest.warnings;
      delete cleanRest.pic;
      delete cleanRest.savedAt;
      delete cleanRest.updatedAt;
      delete cleanRest.digest;
      item.product = { ...(cleanRest as unknown as Omit<Product, 'images' | 'links' | 'warnings' | 'digest'>), image: images[0] || null };
      const c = itemChart(p.charts, id);
      if (c) item.chart = c;
      const r = suggestSize(p, id, ctx.profile, ctx.getChecks());
      if (r.preview && labels(id, r.preview).includes(r.preview)) item.size = r.preview;
      ctx.keepProduct(p, { pic, shape: id }).catch(() => {});
    }
    ctx.getLook()[nextGroup] = item;
    modal().close();
    ctx.render();
    if (p) {
      toast(
        item.size
          ? 'Previewing size ' + item.size + ' · cut and drape are approximate'
          : 'Added to your outfit',
      );
    }
  };
  if (file) void load(file);
}
