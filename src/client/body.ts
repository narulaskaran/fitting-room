import { escapeHtml, formatNumber } from '../shared/html.js';
import {
  bodyFields,
  bodyModel,
  cleanShape,
  groupOf,
  learnedEase,
  previewSize,
  recommend,
  shapeFromBody,
  type RecommendProductInput,
} from '../shared/sizing.js';
import type {
  BodyFieldKey,
  BodyMeasurements,
  BodyModelResult,
  BodyShape,
  ColumnKey,
  FitCheckRecord,
  FitPreference,
  MeasureRange,
  NormalizedChart,
  ProfileData,
  Recommendation,
  SavedShape,
  StyleCheck,
} from '../shared/types.js';
import { refs, savedShape, storeRefs, storeShape } from './storage.js';
import { isDemo, ready, reshape } from './viewer.js';

export function enteredMeasurements(): Partial<Record<BodyFieldKey, number>> {
  const b = refs().body || {};
  const out: Partial<Record<BodyFieldKey, number>> = {};
  for (const [k, label] of Object.entries(bodyFields) as Array<[BodyFieldKey, string]>) {
    const v = b[label];
    if (v != null && v > 0) out[k] = v;
  }
  return out;
}

export function myBody(checks: FitCheckRecord[]): BodyModelResult {
  return bodyModel(enteredMeasurements(), checks);
}

export function favoriteFor(id: number): BodyMeasurements | null {
  const f = refs()[`favorite${id}`];
  if (!f) return null;
  const map: Record<string, [string, number]> =
    groupOf(id) === 0
      ? { chest: ['Chest width', 2], shoulders: ['Shoulders', 1], length: ['Length', 1] }
      : { waist: ['Waist width', 2], inseam: ['Inseam', 1], thigh: ['Thigh width', 2] };
  const out: BodyMeasurements = {};
  for (const [k, [label, mult]] of Object.entries(map)) {
    const v = f[label];
    if (v != null && v > 0) out[k as ColumnKey] = v * mult;
  }
  return Object.keys(out).length ? out : null;
}

export function suggestSize(
  product: RecommendProductInput,
  id: number,
  profile: ProfileData,
  checks: FitCheckRecord[],
): Recommendation {
  const body = myBody(checks).values;
  return recommend({
    product,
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

export function setShape(shape: Partial<BodyShape>, source: SavedShape['source']): void {
  const s = cleanShape(shape);
  storeShape({ shape: s, source, at: Date.now() });
  reshape(s);
}

export async function shapeFromMeasurements(checks: FitCheckRecord[]): Promise<void> {
  await ready;
  const saved = savedShape();
  if (isDemo() && (!saved || saved.source === 'measurements')) {
    setShape(shapeFromBody(myBody(checks).values), 'measurements');
  }
}

export function chartTable(chart: NormalizedChart, highlight: string | null, id: number): string {
  const cell = (v: MeasureRange | null): string =>
    !v ? '–' : v[0] === v[1] ? formatNumber(v[0]) : formatNumber(v[0]) + '–' + formatNumber(v[1]);
  const hl = previewSize(highlight, id);
  return `<div class="tablewrap"><table class="chart"><thead><tr><th>Size</th>${chart.columns.map((c) => `<th>${escapeHtml(c.label.replace(/\s*\((in|cm|inches)\)/i, ''))}</th>`).join('')}</tr></thead><tbody>
  ${chart.rows.map((r) => `<tr class="${r.size === highlight || (hl && previewSize(r.size, id) === hl) ? 'on' : ''}"><td>${escapeHtml(r.size)}</td>${r.values.map((v) => `<td>${cell(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

const fieldInput = (
  key: BodyFieldKey,
  value: number | undefined,
  unit: 'in' | 'cm',
  hint: number | undefined,
): string =>
  `<label>${escapeHtml(bodyFields[key])}<input type="number" inputmode="decimal" min="1" max="300" step="any" data-body="${key}" value="${value ? formatNumber(unit === 'cm' ? value * 2.54 : value) : ''}" placeholder="${hint ? '≈' + formatNumber(unit === 'cm' ? hint * 2.54 : hint) : unit}"></label>`;

export function bodyInputs(
  keys: readonly BodyFieldKey[],
  container: HTMLElement,
  checks: FitCheckRecord[],
  onChange: () => void,
): void {
  const r = refs();
  const unit = r.unit || 'in';
  const model = myBody(checks);
  const ent = enteredMeasurements();

  container.innerHTML = `<div class="between"><div class="segments" id="prefs">${(['fitted', 'regular', 'relaxed'] as const).map((k) => `<button type="button" data-pref="${k}" class="${(r.pref || 'regular') === k ? 'on' : ''}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>
  <button type="button" class="outline" id="unitswap">${unit} ⇄</button></div>
  <div class="three">${keys.map((k) => fieldInput(k, ent[k], unit, model.estimates[k]?.value)).join('')}</div>
  ${keys.some((k) => model.estimates[k] && !ent[k]) ? '<small>≈ values are estimates from your fit checks.</small>' : ''}`;

  container.querySelectorAll<HTMLButtonElement>('[data-pref]').forEach(
    (b) =>
      (b.onclick = () => {
        const next = refs();
        next.pref = b.dataset.pref as FitPreference;
        storeRefs(next);
        container.querySelectorAll('[data-pref]').forEach((x) => x.classList.toggle('on', x === b));
        onChange();
      }),
  );
  container.querySelector<HTMLButtonElement>('#unitswap')!.onclick = () => {
    const next = refs();
    next.unit = unit === 'cm' ? 'in' : 'cm';
    storeRefs(next);
    bodyInputs(keys, container, checks, onChange);
  };
  container.querySelectorAll<HTMLInputElement>('[data-body]').forEach(
    (el) =>
      (el.oninput = () => {
        const next = refs();
        next.body ??= {};
        const v = +el.value > 0 && el.validity.valid ? +el.value / (unit === 'cm' ? 2.54 : 1) : null;
        const fieldKey = el.dataset.body as BodyFieldKey;
        next.body[bodyFields[fieldKey]] = v;
        storeRefs(next);
        onChange();
      }),
  );
}

export function styleCheckHtml({ match, summary, flags = [] }: StyleCheck): string {
  const badge = { good: 'good', mixed: 'meh', poor: 'bad' }[match];
  const chips = flags
    .slice()
    .sort((a, b) => Number(b.tone === 'risk') - Number(a.tone === 'risk'))
    .slice(0, 5)
    .map((f) => {
      const [tone, marker] =
        f.tone === 'risk' ? ['meh', '⚠ '] : f.tone === 'good' ? ['good', '✓ '] : ['muted', ''];
      return `<span class="chip ${tone}">${marker}${escapeHtml(f.kind)} · ${escapeHtml(f.note)}</span>`;
    });
  return `<section class="stylecheck"><strong>Style</strong> <span class="chip ${badge}">${escapeHtml(match)}</span><p title="${escapeHtml(summary)}">${escapeHtml(summary)}</p><div class="chips">${chips.join('')}</div></section>`;
}

// Garment numbers for one size, from a listing's charts.
export function garmentFor(
  p: { charts?: NormalizedChart[] } | null | undefined,
  size: string,
  id: number,
): { garment: Partial<Record<ColumnKey, number>>; store: Partial<Record<ColumnKey, MeasureRange>> } {
  const out: Partial<Record<ColumnKey, number>> = {};
  const store: Partial<Record<ColumnKey, MeasureRange>> = {};
  if (!p?.charts) return { garment: out, store };
  const want = previewSize(size, id);
  for (const c of p.charts) {
    const row = c.rows.find(
      (r) =>
        r.size.toLowerCase() === String(size).toLowerCase() || (want && previewSize(r.size, id) === want),
    );
    if (!row) continue;
    c.columns.forEach((col, i) => {
      const val = row.values[i];
      if (!col.key || !val) return;
      if (c.kind === 'garment') out[col.key] = val[0];
      else store[col.key] = val;
    });
  }
  return { garment: out, store };
}
