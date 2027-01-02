import { escapeHtml, formatNumber } from '../shared/html.js';
import { bodyFields, cleanShape, neutralShape, shapeFromBody } from '../shared/sizing.js';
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
  staying,
  thumb,
  toast,
} from './dom.js';
import { add, openList, tabs, wireTabs, type ListContext } from './shared-list.js';
import { openWatches, watchItem } from './watches.js';
import { labels } from './fit.js';
import { removeSaved, savedShape, saveTryon, shelf } from './storage.js';
export { openSaveLook, openSavedLooks } from './looks.js';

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
  /** True when the studio keeps records on the server. */
  hasList(): boolean;
}

const notesLabel = (profile: ProfileData): string => profile.notesLabel || 'your notes';

let syncing = false;
let syncMessage = '';

function syncAge(profile: ProfileData): string {
  const minutes = Math.floor((Date.now() - Date.parse(profile.notesTimestamp || '')) / 60000);
  if (!Number.isFinite(minutes)) return 'No clothing notes imported yet.';
  const age =
    minutes < 1
      ? 'just now'
      : minutes < 60
        ? minutes + ' min ago'
        : minutes < 1440
          ? Math.floor(minutes / 60) + ' h ago'
          : Math.floor(minutes / 1440) + ' d ago';
  return 'Clothing notes updated ' + age;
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
    <label>Brand<input required pattern=".*\\S.*" id="brand" maxlength="42" placeholder="Brand" value="${escapeHtml(item.product?.brand || '')}"></label>
    <label>Product or style<input required pattern=".*\\S.*" id="model" maxlength="80" value="${escapeHtml(item.product?.name || item.name || '')}"></label>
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
    `<p>${profile.source ? escapeHtml(profile.source) + ' fit history and your try-ons.' : profile.items.some(r => r.length) ? 'Your saved try-ons.' : 'Record a try-on to start your fit history.'} Exact results apply only to that item and size. Try uses a similar silhouette.</p>
    <div class="notice">${['Tops', 'Pants', 'Shoes'].map((n, i) => `<h3>${n}${profile.baseline[i] ? ' · ' + escapeHtml(profile.baseline[i]) : ''}</h3><p>${escapeHtml(profile.notes[i])}</p>`).join('')}<p>${escapeHtml(profile.shorts)}</p></div>
    ${profile.nativeFit ? '<button id="reviewdraft" class="outline wide">Review avatar setup</button>' : ''}
    ${profile.notesEnabled && (profile.notesTimestamp || profile.notesPending || syncing || syncMessage) ? `<button class="outline wide" id="notesRefresh" ${syncing ? 'disabled' : ''}>${syncing ? 'Reading…' : 'Re-read notes'}</button><p id="notesStatus" role="status">${escapeHtml(syncAge(profile))}${syncMessage ? ' · ' + syncMessage : ''}</p>` : ''}
    <div class="segments" id="filter">${['Tops', 'Bottoms', 'Shoes', ...(hasOther ? ['Other'] : [])].map((n) => `<button>${n}</button>`).join('')}</div><div id="history"></div>
    <div class="pair"><button id="mybody" class="outline wide">My measurements</button><button id="measure" class="primary wide">Check a size chart</button></div>`,
  );

  const review = maybeById('reviewdraft');
  if (review) review.onclick = () => {
    modal().close();
    if (location.hash === '#setup') void import('./setup.js').then(m => m.reviewSetup());
    else location.hash = 'setup';
  };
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

const contextFor = (ctx: ModalContext): ListContext => {
  const list: ListContext = {
    fetchProduct: ctx.fetchProduct,
    showChecked: () => void openShortlist(ctx),
    showWatches: () => void openWatches(list),
    watchItem: (id) => void watchItem(list, id),
    showList: () => void openList(list),
  };
  return list;
};

/** Straight to the watches, from the alert mark in the header. */
export const openWatching = (ctx: ModalContext): Promise<void> => openWatches(contextFor(ctx));

export async function openShortlist(ctx: ModalContext): Promise<void> {
  const stay = staying();
  // The demo has no shared list. With one, its wanted pieces replace the wishlist read from files.
  const state = ctx.hasList()
    ? await fetch('/api/studio/list', { headers: { 'X-Studio': '1' } })
        .then((r) => (r.ok ? (r.json() as Promise<{ started: boolean }>) : null))
        .catch(() => null)
    : null;
  // Without an answer, the wishlist from files could be out of date, so it is not shown.
  const unknown = ctx.hasList() && !state;
  const wishlist = (state?.started || unknown ? [] : ctx.profile.wishlist || []).filter(
    (w) => w.name?.trim() || /^https?:\/\//i.test(w.url),
  );
  const list = (await shelf('getAll', undefined, 'products')).sort((a, b) => b.updatedAt - a.updatedAt);
  const checks = ctx.getChecks();
  if (!stay()) return;

  const listContext = contextFor(ctx);
  popup(
    'Considering',
    (ctx.hasList() ? tabs('checked') + '<p>Use <strong>My list</strong> to add pieces by name or manage what you want, own and like.</p>' : '') +
    (unknown ? '<p class="warn" role="alert">Your list could not be checked, so wanted pieces are not shown. <button class="link" id="retrywishes">Try again</button></p>' : '') +
    (list.length
      ? `<p>Pieces you have checked. Size suggestions update as your measurements and fit checks change.</p>` +
        list
          .map((p, i) => {
            const r = suggestSize(p, p.shape ?? 2, ctx.profile, checks);
            const src = p.pic || (p.images?.[0] ? proxyUrl(p.images[0]) : '');
            return `<div class="row">${src ? `<img class="itempic" src="${src}" alt="">` : thumb(p.shape ?? 2)}<div class="grow"><strong>${escapeHtml(p.name || 'Product')}</strong>
            <small>${escapeHtml([p.brand, formatPrice(p), hostOf(p.url)].filter((x, j, a) => x && a.indexOf(x) === j).join(' · '))}</small>
            <small>${r.size ? `Your size <b>${escapeHtml(r.size)}</b> · ${CONF_TEXT[r.confidence].toLowerCase()}` : r.missing.length ? 'Add measurements for a size' : 'No size chart found'}</small>
            <div class="links"><button class="link" data-try="${i}">Try on</button><a class="link" href="${escapeHtml(p.url)}" target="_blank" rel="noreferrer">Listing ↗</a><button class="link" data-refetch="${i}">Refresh</button>${ctx.hasList() ? `<button class="link" data-keep="${i}">Save to list</button>` : ''}</div></div>
            <button class="circle" title="Remove" data-drop="${i}">${icon('close')}</button></div>`;
          })
          .join('')
      : '<p>Paste a product link to check a piece before you buy it.</p>') +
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

  wireTabs(listContext);
  const retry = maybeById('retrywishes');
  if (retry) retry.onclick = () => void openShortlist(ctx);
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-keep]')
    .forEach((b) => {
      const p = list[Number(b.dataset.keep)];
      b.onclick = () => void add(listContext, { name: (p.name || 'Product').slice(0, 200), brand: p.brand?.slice(0, 200) || null, url: p.url });
    });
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
