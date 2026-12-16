import { escapeHtml, formatNumber } from '../shared/html.js';
import { bodyFields, cleanShape, neutralShape, shapeFromBody, styles } from '../shared/sizing.js';
import type {
  BodyShape,
  FitCheckRecord,
  FitHistoryRow,
  LookItem,
  PatternName,
  ProfileData,
  StoredProduct,
} from '../shared/types.js';
import { bodyInputs, myBody, setShape, shapeFromMeasurements, suggestSize } from './body.js';
import {
  byId,
  compactCanvas,
  CONF_TEXT,
  formatPrice,
  hostOf,
  icon,
  maybeById,
  modal,
  modalBody,
  optionsHtml,
  popup,
  proxyUrl,
  thumb,
  toast,
} from './dom.js';
import { labels } from './fit.js';
import { removeSaved, savedShape, saveTryon, shelf } from './storage.js';
import { capture, ready } from './viewer.js';

export interface ModalContext {
  profile: ProfileData;
  records: FitHistoryRow[];
  getFitCount(): number;
  setFitCount(n: number): void;
  getChecks(): FitCheckRecord[];
  setChecks(next: FitCheckRecord[]): void;
  getLook(): LookItem[];
  setLook(next: LookItem[]): void;
  getAnchor(): LookItem[] | null;
  setAnchor(next: LookItem[] | null): void;
  getGroup(): number;
  setGroup(g: number): void;
  makeItem(id: number): LookItem;
  saveReference(item: LookItem): LookItem;
  restoreReference(item: LookItem): LookItem;
  render(): void;
  update(): void;
  refreshCounts(): Promise<void>;
  openChart(): void;
  openFitCheck(): Promise<void>;
  fetchProduct(url: string, text?: string): Promise<void>;
  importPhoto(file?: Blob | null, product?: StoredProduct | null): void;
}

const notesLabel = (profile: ProfileData): string => profile.notesLabel || 'your notes';

let syncing = false;
let syncMessage = '';

function syncAge(profile: ProfileData): string {
  const minutes = Math.floor((Date.now() - Date.parse(profile.notesTimestamp || '')) / 60000);
  if (!Number.isFinite(minutes)) return 'No notes from ' + notesLabel(profile) + ' yet';
  const age =
    minutes < 1
      ? 'just now'
      : minutes < 60
        ? minutes + ' min ago'
        : minutes < 1440
          ? Math.floor(minutes / 60) + ' h ago'
          : Math.floor(minutes / 1440) + ' d ago';
  return 'Notes from ' + notesLabel(profile) + ' · read ' + age;
}

export async function refreshNotes(ctx: ModalContext, button?: HTMLButtonElement | null): Promise<void> {
  syncing = true;
  syncMessage = '';
  const statusEl = maybeById('notesStatus');
  if (statusEl) statusEl.textContent = syncAge(ctx.profile);
  if (button) {
    button.disabled = true;
    button.textContent = 'Syncing…';
  }
  try {
    const response = await fetch('/api/notes', { method: 'POST', headers: { 'X-Studio': '1' } });
    if (!response.ok) throw new Error();
    const data = (await response.json()) as Partial<ProfileData>;
    if (data.items) {
      const look = ctx.getLook();
      const anchor = ctx.getAnchor();
      const active = [...look, ...(anchor || [])].map((item) => ctx.saveReference(item));
      ctx.setFitCount(data.items.length);
      Object.assign(ctx.profile, data);
      ctx.profile.items.push(...ctx.records);
      [...look, ...(anchor || [])].forEach((item, i) => {
        item.ref = ctx.restoreReference(active[i]).ref;
      });
      ctx.render();
    }
    const messages: Record<NonNullable<ProfileData['status']>, string> = {
      updated: 'Profile updated',
      unchanged: 'Already up to date',
      cached: 'Could not read the notes · using the last profile',
      unavailable: 'No readable notes',
    };
    syncMessage = data.status ? messages[data.status] : '';
  } catch {
    syncMessage = 'Could not re-read the notes.';
  } finally {
    syncing = false;
    if (modal().open && maybeById('notesRefresh')) openFit(ctx);
  }
}

export function recordFit(ctx: ModalContext): void {
  const item = ctx.getLook()[ctx.getGroup()];
  popup(
    'Record a try-on',
    `<form id="log">
    <p>Only record pieces you have actually tried. Your notes appear in My fit.</p>
    <label>Brand<input required id="brand" maxlength="42" placeholder="Brand" value="${escapeHtml(item.product?.brand || '')}"></label>
    <label>Product or style<input required id="model" maxlength="80" value="${escapeHtml(item.product?.name || item.name || '')}"></label>
    <div class="pair"><label>Size<select id="worn">${optionsHtml(labels(item.id, item.size), item.size)}</select></label>
    <label>Fit<select id="verdict">${optionsHtml(['Fits well', 'Too small', 'Too big', 'Too short', 'Too long', 'Mixed fit'], 'Fits well')}</select></label></div>
    <label>Notes<input id="feedback" placeholder="Room in shoulders, length, fabric…" maxlength="200"></label>
    <label>Style number · optional<input id="sku" maxlength="28" pattern="[a-zA-Z0-9]{4,28}"></label>
    <button class="primary wide">Save fit</button></form>`,
  );
  byId<HTMLFormElement>('log').onsubmit = (e) => {
    e.preventDefault();
    const record: FitHistoryRow = [
      item.id,
      byId<HTMLInputElement>('brand').value.trim(),
      byId<HTMLInputElement>('model').value.trim(),
      byId<HTMLSelectElement>('worn').value,
      byId<HTMLSelectElement>('verdict').value,
      byId<HTMLInputElement>('feedback').value.trim(),
      item.color,
      byId<HTMLInputElement>('sku').value,
      item.cut,
      (['Solid', 'Stripe', 'Check'] as const).includes(item.pattern as 'Solid' | 'Stripe' | 'Check')
        ? item.pattern
        : 'Solid',
    ];
    ctx.records.push(record);
    saveTryon(ctx.records, ctx.records.length - 1);
    ctx.profile.items.push(record);
    item.ref = ctx.profile.items.length - 1;
    item.name = record[1] + ' ' + record[2];
    item.size = record[3];
    modal().close();
    ctx.render();
    toast('Added to My fit');
  };
}

function useRef(ctx: ModalContext, i: number): void {
  const row = ctx.profile.items[i];
  if (!row || row.length === 0) return;
  const [id, brand, name, size, , , color, , cut = 1, pattern] = row;
  const item = ctx.makeItem(id);
  Object.assign(item, {
    name: brand + ' ' + name,
    ref: i,
    color: color || item.color,
    cut: i >= ctx.getFitCount() ? cut : cut === 2 ? 2 : 1,
    pattern: (pattern as PatternName) || 'Solid',
  });
  if (size !== 'Unknown') item.size = size;
  const nextGroup = Math.floor(id / 4);
  ctx.setGroup(nextGroup);
  ctx.getLook()[nextGroup] = item;
  modal().close();
  ctx.render();
  toast('Similar silhouette applied · colors are approximate');
}

export function openFit(ctx: ModalContext): void {
  const profile = ctx.profile;
  const hasOther = profile.items.some((r) => r.length > 0 && r[0] === 12);
  popup(
    'My fit',
    `<p>${profile.source ? escapeHtml(profile.source) + ' fit history and your try-ons.' : 'Record a try-on to start your fit history.'} Exact results apply only to that item and size. Try uses a similar silhouette.</p>
    <div class="notice">${['Tops', 'Pants', 'Shoes'].map((n, i) => `<h3>${n} · ${escapeHtml(profile.baseline[i])}</h3><p>${escapeHtml(profile.notes[i])}</p>`).join('')}<p>${escapeHtml(profile.shorts)}</p></div>
    ${profile.notesEnabled ? `<button class="outline wide" id="notesRefresh" ${syncing ? 'disabled' : ''}>${syncing ? 'Reading…' : 'Re-read notes'}</button><p id="notesStatus" role="status">${syncAge(profile)}${syncMessage ? ' · ' + syncMessage : ''}</p>` : ''}
    <div class="segments" id="filter">${['Tops', 'Bottoms', 'Shoes', ...(hasOther ? ['Other'] : [])].map((n) => `<button>${n}</button>`).join('')}</div><div id="history"></div>
    <div class="pair"><button id="mybody" class="outline wide">My measurements</button><button id="measure" class="primary wide">Check a size chart</button></div>`,
  );

  const notesBtn = maybeById<HTMLButtonElement>('notesRefresh');
  if (notesBtn) notesBtn.onclick = () => void refreshNotes(ctx, notesBtn);

  const fitCount = ctx.getFitCount();
  function list(g: number): void {
    [...byId('filter').children].forEach((el, i) => {
      el.classList.toggle('on', g === i);
      (el as HTMLElement).onclick = () => list(i);
    });
    const historyEl = byId('history');
    historyEl.innerHTML = profile.items
      .map((row, i) => {
        if (row.length === 0) return '';
        const [id, brand, name, size, verdict, note] = row;
        if (!brand || Math.floor(id / 4) !== g) return '';
        return `<div class="row">${g === 3 ? '' : thumb(id)}<div class="grow"><strong>${escapeHtml(brand)} · ${escapeHtml(size)}</strong><div>${escapeHtml(name)}</div><small>${escapeHtml(verdict)} · ${escapeHtml(note)}</small>${i >= fitCount ? `<button class="link" data-forget="${i}">Delete note</button>` : ''}</div>
      ${g === 3 ? '' : `<button class="outline" data-ref="${i}">Try</button>`}</div>`;
      })
      .join('');
    historyEl.querySelectorAll<HTMLButtonElement>('[data-forget]').forEach((b) => {
      b.onclick = () => {
        if (!confirm('Delete this fit record?')) return;
        const i = Number(b.dataset.forget);
        // Tombstones preserve references from previously saved looks.
        ctx.records[i - fitCount] = profile.items[i] = [];
        saveTryon(ctx.records, i - fitCount);
        list(g);
        ctx.render();
      };
    });
    historyEl.querySelectorAll<HTMLButtonElement>('[data-ref]').forEach((b) => {
      b.onclick = () => useRef(ctx, Number(b.dataset.ref));
    });
    const measureBtn = byId<HTMLButtonElement>('measure');
    measureBtn.disabled = g === 3;
    measureBtn.onclick = () => {
      ctx.setGroup(g);
      ctx.render();
      ctx.openChart();
    };
  }

  byId('mybody').onclick = () => openMeasurements(ctx);
  list(ctx.getGroup());
}

export function openMeasurements(ctx: ModalContext, after?: () => void): void {
  const checks = ctx.getChecks();
  const model = myBody(checks);
  const saved = savedShape();
  const shape = cleanShape(saved?.shape);

  popup(
    'My measurements',
    `<p>Measure over light clothing. Chest: fullest part under the arms. Waist: where your trousers sit. Hip: fullest part of the seat. Inseam: crotch to ankle. Foot: heel to longest toe, standing.</p>
    <h3>Fit preference</h3><div id="allbody"></div>
    <h3 class="gap">3D body proportions</h3>
    <p>${saved?.source === 'fit checks' ? 'Last refined by a fit check.' : saved?.source === 'measurements' ? 'Matched to your measurements.' : 'Adjust to look more like you. Fit checks refine these automatically.'}</p>
    <div id="shape">${(Object.keys(shape) as Array<keyof BodyShape>)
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
                `<div class="row">${c.photos?.[0] ? `<img class="itempic" src="${c.photos[0]}" alt="">` : ''}<div class="grow"><strong>${escapeHtml(c.item.name)} · ${escapeHtml(c.item.size)}</strong><small>${escapeHtml(c.result.verdict)} · ${escapeHtml(c.result.summary)}</small><small>${new Date(c.id).toLocaleDateString()}</small></div><button class="circle" title="Delete fit check" data-check="${c.id}">${icon('close')}</button></div>`,
            )
            .join('')
        : '<p>No fit checks yet. Upload photos of yourself in something you own to teach the studio how clothes fit you.</p>'
    }</div>
    ${
      Object.keys(model.estimates).length
        ? `<div class="notice"><h3>Estimated from fit checks</h3><p>${Object.entries(model.estimates)
            .map(
              ([k, e]) =>
                `${escapeHtml((bodyFields as Record<string, string>)[k] || k)} ≈ ${formatNumber(e!.value)}in (${formatNumber(e!.low)}–${formatNumber(e!.high)}, ${e!.n} check${e!.n > 1 ? 's' : ''})`,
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
    void shapeFromMeasurements(ctx.getChecks());
    after?.();
  };
  bodyInputs(['height', 'chest', 'waist', 'hip', 'inseam', 'foot'], byId('allbody'), checks, changed);

  byId('shape')
    .querySelectorAll<HTMLInputElement>('input')
    .forEach((el) => {
      el.oninput = () => {
        const next = cleanShape(savedShape()?.shape);
        const key = el.dataset.shape as keyof BodyShape;
        next[key] = +el.value;
        if (el.previousElementSibling) {
          el.previousElementSibling.textContent = Math.round((+el.value - 1) * 100) + '%';
        }
        setShape(next, 'manual');
      };
    });

  byId('matchbody').onclick = () => {
    setShape(shapeFromBody(myBody(ctx.getChecks()).values), 'measurements');
    openMeasurements(ctx, after);
  };
  byId('resetshape').onclick = () => {
    setShape(neutralShape, 'manual');
    openMeasurements(ctx, after);
  };
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-check]')
    .forEach((b) => {
      b.onclick = async () => {
        if (!confirm('Delete this fit check? Its estimates will no longer be used.')) return;
        if (!(await removeSaved(Number(b.dataset.check), 'fitchecks'))) return;
        ctx.setChecks(await shelf('getAll', undefined, 'fitchecks'));
        openMeasurements(ctx, after);
        ctx.render();
      };
    });
  byId('fitcheck2').onclick = () => void ctx.openFitCheck();
  byId('donebody').onclick = () => {
    modal().close();
    ctx.render();
  };
}

export async function openShortlist(ctx: ModalContext): Promise<void> {
  const wishlist = (ctx.profile.wishlist || []).filter(
    (w) => w.brand?.trim() || /^https?:\/\//i.test(w.url),
  );
  const list = (await shelf('getAll', undefined, 'products')).sort((a, b) => b.updatedAt - a.updatedAt);
  const checks = ctx.getChecks();

  popup(
    'Considering',
    (list.length
      ? `<p>Pieces you have checked. Size suggestions update as your measurements and fit checks change.</p>` +
        list
          .map((p, i) => {
            const r = suggestSize(p, p.shape ?? 2, ctx.profile, checks);
            const src = p.pic || (p.images?.[0] ? proxyUrl(p.images[0]) : '');
            return `<div class="row">${src ? `<img class="itempic" src="${src}" alt="">` : thumb(p.shape ?? 2)}<div class="grow"><strong>${escapeHtml(p.name || 'Product')}</strong>
            <small>${escapeHtml([p.brand, formatPrice(p), hostOf(p.url)].filter((x, j, a) => x && a.indexOf(x) === j).join(' · '))}</small>
            <small>${r.size ? `Your size <b>${escapeHtml(r.size)}</b> · ${CONF_TEXT[r.confidence].toLowerCase()}` : r.missing.length ? 'Add measurements for a size' : 'No size chart found'}</small>
            <div class="links"><button class="link" data-try="${i}">Try on</button><a class="link" href="${escapeHtml(p.url)}" target="_blank" rel="noreferrer">Listing ↗</a><button class="link" data-refetch="${i}">Refresh</button></div></div>
            <button class="circle" title="Remove" data-drop="${i}">${icon('close')}</button></div>`;
          })
          .join('')
      : '<p>Paste a product link in the sidebar, or anywhere on this page, to check a piece before you buy it.</p>') +
      (wishlist.length
        ? '<h3>Wishlist from ' +
          escapeHtml(notesLabel(ctx.profile)) +
          '</h3>' +
          wishlist
            .map((w, i) => {
              const search = 'https://www.google.com/search?q=' + encodeURIComponent(w.brand + ' ' + w.name);
              const action = /^https?:\/\//i.test(w.url)
                ? `<button class="outline" data-wish="${i}">Add</button>`
                : `<a class="link find" href="${search}" target="_blank" rel="noopener noreferrer">Find it ↗</a>`;
              return `<div class="row" ${i >= 5 ? 'hidden data-extra' : ''}><div class="grow"><strong>${escapeHtml([w.brand, w.name].filter(Boolean).join(' · '))}</strong><small>${escapeHtml([w.size_hint, w.note].filter(Boolean).join(' · '))}</small></div>${action}</div>`;
            })
            .join('') +
          (wishlist.length > 5
            ? `<button class="outline wide" id="showWishes" aria-expanded="false">Show all ${wishlist.length}</button>`
            : '')
        : ''),
  );

  const showWishesBtn = maybeById<HTMLButtonElement>('showWishes');
  if (showWishesBtn) {
    showWishesBtn.onclick = () => {
      const expanded = showWishesBtn.getAttribute('aria-expanded') === 'true';
      modalBody()
        .querySelectorAll<HTMLElement>('[data-extra]')
        .forEach((row) => (row.hidden = expanded));
      showWishesBtn.setAttribute('aria-expanded', String(!expanded));
      showWishesBtn.textContent = expanded ? 'Show all ' + wishlist.length : 'Show less';
    };
  }
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-wish]')
    .forEach((b) => {
      const url = wishlist[Number(b.dataset.wish)].url;
      b.onclick = () => void ctx.fetchProduct(url);
    });
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-try]')
    .forEach((b) => {
      b.onclick = () => ctx.importPhoto(null, list[Number(b.dataset.try)]);
    });
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-refetch]')
    .forEach((b) => {
      b.onclick = () => void ctx.fetchProduct(list[Number(b.dataset.refetch)].url);
    });
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-drop]')
    .forEach((b) => {
      b.onclick = async () => {
        if (!(await removeSaved(list[Number(b.dataset.drop)].url, 'products'))) return;
        await ctx.refreshCounts();
        void openShortlist(ctx);
      };
    });
}

export async function openSaveLook(ctx: ModalContext): Promise<void> {
  await ready;
  const look = ctx.getLook();
  popup(
    'Save look',
    `<form id="saveform"><label>Look name<input id="lookname" required maxlength="70" value="${escapeHtml(look[0].name || styles[look[0].id])} + ${escapeHtml(styles[look[1].id])}"></label>
  <small>Includes size charts and sampled fabrics. In comparison mode, the right outfit is saved.</small><button class="wide primary">Save look</button></form>`,
  );
  const nameInput = byId<HTMLInputElement>('lookname');
  nameInput.select();
  byId<HTMLFormElement>('saveform').onsubmit = async (e) => {
    e.preventDefault();
    const snap = capture();
    const w = ctx.getAnchor() ? snap.width / 2 : snap.width;
    const canvas = document.createElement('canvas');
    canvas.width = 170;
    canvas.height = 220;
    const width = Math.min(w, snap.height * 0.77);
    canvas
      .getContext('2d')!
      .drawImage(snap, snap.width - w + (w - width) / 2, 0, width, snap.height, 0, 0, 170, 220);
    try {
      await shelf('put', {
        id: Date.now(),
        name: nameInput.value,
        look: ctx.getLook().map((item) => ctx.saveReference(item)),
        pic: compactCanvas(canvas, 170, 220),
      });
      await ctx.refreshCounts();
      modal().close();
      toast('Look saved');
    } catch {
      modal().close();
      toast('Could not save.');
    }
  };
}

export async function openSavedLooks(ctx: ModalContext): Promise<void> {
  const list = (await shelf('getAll')).reverse();
  popup(
    'Saved looks',
    list.length
      ? list
          .map(
            (l, i) => `<div class="row"><img class="lookpic" src="${l.pic}" alt=""><div class="grow"><strong>${escapeHtml(l.name)}</strong>
  <small>${l.look.map((x) => escapeHtml(styles[x.id] + ' ' + x.size)).join(' · ')}</small>
  <div><button class="link" data-load="${i}">Wear</button> &nbsp; <button class="link" data-compare="${i}">Compare</button></div></div>
  <button title="Delete" class="circle" data-delete="${i}">${icon('close')}</button></div>`,
          )
          .join('')
      : '<p>Try an outfit, then use Save look to keep it here.</p>',
  );

  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-load]')
    .forEach((b) => {
      b.onclick = () => {
        ctx.setAnchor(null);
        ctx.setLook(list[Number(b.dataset.load)].look.map((item) => ctx.restoreReference(item)));
        modal().close();
      };
    });
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-compare]')
    .forEach((b) => {
      b.onclick = () => {
        ctx.setAnchor(list[Number(b.dataset.compare)].look.map((item) => ctx.restoreReference(item)));
        ctx.update();
        modal().close();
        toast('Saved look on the left · current on the right');
      };
    });
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-delete]')
    .forEach((b) => {
      b.onclick = async () => {
        if (confirm('Delete this saved look?')) {
          if (!(await removeSaved(list[Number(b.dataset.delete)].id))) return;
          await ctx.refreshCounts();
          void openSavedLooks(ctx);
        }
      };
    });
}
