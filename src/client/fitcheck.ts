import { escapeHtml, formatNumber } from '../shared/html.js';
import { bodyFields, cleanShape, groupOf, styles } from '../shared/sizing.js';
import type {
  BodyShape,
  FitCheckRecord,
  FitCheckResult,
  FitHistoryRow,
  LookItem,
  NormalizedChart,
  ProfileData,
  StoredProduct,
} from '../shared/types.js';
import { enteredMeasurements, garmentFor, myBody, setShape } from './body.js';
import {
  byId,
  hostOf,
  icon,
  maybeById,
  modal,
  modalBody,
  optionsHtml,
  popup,
  progress,
  readLines,
  toast,
} from './dom.js';
import { savedShape, saveTryon, shelf } from './storage.js';

export interface FitCheckContext {
  profile: ProfileData;
  records: FitHistoryRow[];
  getChecks(): FitCheckRecord[];
  setChecks(next: FitCheckRecord[]): void;
  getLook(): LookItem[];
  getGroup(): number;
  render(): void;
}

// Downscale a photo to a JPEG data URL.
async function shrinkPhoto(file: Blob, max: number): Promise<string> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  try {
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.86);
  } finally {
    bmp.close();
  }
}

function showFitResult(check: FitCheckRecord, ctx: FitCheckContext): void {
  const r = check.result;
  const before = myBody(ctx.getChecks());
  const now = cleanShape(savedShape()?.shape);
  const next = cleanShape(r.shape);
  const tone = (f: string) =>
    f === 'good' ? 'good' : /too/.test(f) ? 'bad' : f === 'not visible' ? 'muted' : 'meh';

  popup(
    'Fit check · ' + check.item.size,
    `<div class="notice"><h3>${escapeHtml(r.verdict)} · ${escapeHtml(check.item.name)}</h3><p>${escapeHtml(r.summary)}</p></div>
    <div class="chips">${r.areas.map((a) => `<span class="chip ${tone(a.fit)}" title="${escapeHtml(a.note)}">${escapeHtml(a.area)} · ${escapeHtml(a.fit)}</span>`).join('')}</div>
    <ul class="reasons">${r.areas
      .filter((a) => a.note && a.fit !== 'not visible')
      .map((a) => `<li><b>${escapeHtml(a.area)}</b> ${escapeHtml(a.note)}</li>`)
      .join('')}</ul>
    ${
      r.estimates.length
        ? `<h3 class="gap">What the model learned about your body</h3><div class="tablewrap"><table class="chart"><thead><tr><th></th><th>Estimate</th><th>Before</th></tr></thead><tbody>${r.estimates.map((e) => `<tr><td>${escapeHtml((bodyFields as Record<string, string>)[e.measure] || e.measure)}</td><td>${formatNumber(e.value)}in <small>${formatNumber(e.low)}–${formatNumber(e.high)}</small></td><td>${(before.values as Record<string, number | undefined>)[e.measure] ? formatNumber((before.values as Record<string, number>)[e.measure]) + 'in' : '–'}</td></tr><tr class="basis"><td colspan="3"><small>${escapeHtml(e.basis)}</small></td></tr>`).join('')}</tbody></table></div>`
        : ''
    }
    <h3 class="gap">3D proportions</h3><p>${(Object.keys(next) as Array<keyof BodyShape>)
      .map((k) => `${k} ${Math.round((now[k] - 1) * 100)}% → <b>${Math.round((next[k] - 1) * 100)}%</b>`)
      .join(' · ')}</p>
    ${r.size_advice ? `<div class="notice"><h3>Size advice</h3><p>${escapeHtml(r.size_advice)}</p></div>` : ''}
    ${r.photo_quality ? `<small>Photos: ${escapeHtml(r.photo_quality)}</small>` : ''}
    <button class="primary wide" id="keepcheck">Save and update my 3D body</button>
    <button class="outline wide" id="keepnoshape">Save without changing the 3D body</button>`,
  );

  const save = async (reshapeToo: boolean) => {
    await shelf('put', check, 'fitchecks');
    ctx.setChecks(await shelf('getAll', undefined, 'fitchecks'));
    if (reshapeToo) setShape(next, 'fit checks');
    // A fit check is also a try-on record for fit history.
    const record: FitHistoryRow = [
      check.item.id,
      check.item.brand || 'Unknown brand',
      check.item.name,
      check.item.size,
      r.verdict,
      r.summary.slice(0, 200),
      ctx.getLook()[groupOf(check.item.id)].color,
      '',
      1,
      'Solid',
    ];
    ctx.records.push(record);
    saveTryon(ctx.records, ctx.records.length - 1);
    ctx.profile.items.push(record);
    modal().close();
    ctx.render();
    toast(
      reshapeToo
        ? 'Saved · your 3D body and size suggestions are updated'
        : 'Saved · size suggestions are updated',
    );
  };

  byId('keepcheck').onclick = () => void save(true).catch(() => toast('Could not save fit check.'));
  byId('keepnoshape').onclick = () => void save(false).catch(() => toast('Could not save fit check.'));
}

interface FitCheckSource {
  label: string;
  name: string;
  brand: string;
  id: number;
  size: string;
  product?: { charts?: NormalizedChart[]; fitNotes?: string[]; material?: string; url?: string };
  url?: string;
}

export async function openFitCheck(ctx: FitCheckContext): Promise<void> {
  const products: StoredProduct[] = (
    await shelf('getAll', undefined, 'products').catch(() => [] as StoredProduct[])
  ).sort((a, b) => b.updatedAt - a.updatedAt);

  const sources: FitCheckSource[] = [
    ...ctx.getLook().map((item, i) => ({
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

  const group = ctx.getGroup();
  popup(
    'Fit check',
    `<p>Upload photos of yourself wearing something you own or are trying on. The model compares how it sits on you with the garment's measurements, then refines your body estimates, 3D proportions and future size suggestions.</p>
    <label id="drop">${icon('upload')} Add up to 4 photos <small>Front, side and back · good light · full garment in view</small><input hidden id="fitfiles" type="file" accept="image/*" multiple></label>
    <div id="fitphotos" class="photos"></div>
    <form id="fitform">
      <label>What are you wearing?<select id="fititem">${sources.map((s, i) => `<option value="${i}" ${i === group ? 'selected' : ''}>${escapeHtml(s.label)}</option>`).join('')}</select></label>
      <div class="pair"><label>Size worn<input id="fitsize" required maxlength="15"></label>
      <label>How does it feel?<select id="fitfeel">${optionsHtml(['No comment', 'Comfortable', 'Tight', 'Loose', 'Too short', 'Too long'], 'No comment')}</select></label></div>
      <label>Notes · optional<input id="fitnote" maxlength="200" placeholder="Snug across the back when reaching…"></label>
      <small id="fitknown"></small>
      <small>Photos are sent to the configured model for this analysis. Saved fit checks include small thumbnails.</small>
      <button class="primary wide" id="analyze">Analyze fit</button>
    </form>`,
  );

  const photos: string[] = [];
  const fitItemSelect = byId<HTMLSelectElement>('fititem');
  const fitSizeInput = byId<HTMLInputElement>('fitsize');

  const drawPhotos = () => {
    const container = byId('fitphotos');
    container.innerHTML = photos
      .map(
        (p, i) =>
          `<button type="button" data-rm="${i}" title="Remove photo"><img src="${p}" alt=""></button>`,
      )
      .join('');
    container.querySelectorAll<HTMLButtonElement>('[data-rm]').forEach((b) => {
      b.onclick = () => {
        photos.splice(Number(b.dataset.rm), 1);
        drawPhotos();
      };
    });
  };

  byId<HTMLInputElement>('fitfiles').onchange = async (e) => {
    const input = e.target as HTMLInputElement;
    const selected = [...(input.files || [])];
    input.value = '';
    input.disabled = true;
    if (selected.length > 4 - photos.length) toast('You can add up to 4 photos.');
    for (const f of selected.slice(0, 4 - photos.length)) {
      try {
        photos.push(await shrinkPhoto(f, 1280));
      } catch {
        toast('Could not read one of the photos.');
      }
    }
    input.disabled = false;
    if (input.isConnected) drawPhotos();
  };

  const updateKnownText = (fallback: boolean) => {
    const s = sources[Number(fitItemSelect.value)];
    const known = garmentFor(s.product, fitSizeInput.value, s.id).garment;
    if (Object.keys(known).length) {
      byId('fitknown').textContent =
        'Garment measurements known for this size: ' +
        Object.entries(known)
          .map(([k, v]) => `${k} ${formatNumber(v!)}in`)
          .join(', ');
    } else if (fallback) {
      byId('fitknown').textContent = s.product
        ? 'Garment measurements are not known for this size. The model will rely on the photos.'
        : 'Not from a listing. The model will rely on the photos and the size label.';
    }
  };

  const pickSource = () => {
    const s = sources[Number(fitItemSelect.value)];
    fitSizeInput.value = s.size || '';
    updateKnownText(true);
  };
  fitItemSelect.onchange = pickSource;
  fitSizeInput.oninput = () => updateKnownText(false);
  pickSource();

  byId<HTMLFormElement>('fitform').onsubmit = async (e) => {
    e.preventDefault();
    if (!photos.length) {
      toast('Add at least one photo.');
      return;
    }
    const s = sources[Number(fitItemSelect.value)];
    const size = fitSizeInput.value.trim();
    const { garment, store } = garmentFor(s.product, size, s.id);
    const checks = ctx.getChecks();
    const model = myBody(checks);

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
      owner_feedback: {
        feel: byId<HTMLSelectElement>('fitfeel').value,
        note: byId<HTMLInputElement>('fitnote').value.trim(),
      },
      body_now_in: {
        entered: enteredMeasurements(),
        estimated: Object.fromEntries(
          Object.entries(model.estimates).map(([k, v]) => [k, [v!.low, v!.value, v!.high]]),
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
    const steps = maybeById('steps');
    let result: FitCheckResult | undefined;
    let error: string | undefined;

    try {
      const res = await fetch('/api/fitcheck', {
        method: 'POST',
        headers: { 'X-Studio': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ photos, context }),
      });
      await readLines<{ step?: string; result?: FitCheckResult; error?: string }>(res, (m) => {
        if (m.step) step(m.step);
        if (m.result) result = m.result;
        if (m.error) error = m.error;
      });
    } catch {
      error ||= 'The studio server could not be reached.';
    }

    if (!modal().open || maybeById('steps') !== steps) {
      if (result) toast('Fit check finished. Open it from My measurements.');
      return;
    }
    if (!result) {
      modalBody().insertAdjacentHTML('beforeend', `<p class="warn">${escapeHtml(error || 'No result.')}</p>`);
      return;
    }

    const thumbs: string[] = [];
    for (const p of photos) {
      const img = new Image();
      img.src = p;
      try {
        await img.decode();
      } catch {
        continue;
      }
      const c = document.createElement('canvas');
      const k = 360 / Math.max(img.width, img.height);
      c.width = img.width * k;
      c.height = img.height * k;
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      thumbs.push(c.toDataURL('image/jpeg', 0.8));
    }

    showFitResult(
      {
        id: Date.now(),
        item: { name: s.name, brand: s.brand, id: s.id, size, url: s.url || s.product?.url || '' },
        garment,
        result,
        photos: thumbs,
      },
      ctx,
    );
  };
}
