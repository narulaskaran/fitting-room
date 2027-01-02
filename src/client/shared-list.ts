// The shared clothing list inside Considering. The server owns the records, so
// every open reads them again and a save never overwrites a change made elsewhere.
import { escapeHtml } from '../shared/html.js';
import { byId, maybeById, modal, modalBody, popup, toast } from './dom.js';

export interface Item {
  id: string;
  revision: number;
  name: string;
  brand: string | null;
  category: string | null;
  url: string | null;
  options: Record<string, string>;
  size_hint: string | null;
  note: string | null;
  wanted: boolean;
  owned: boolean | null;
  liked: boolean;
  archived: boolean;
  activity?: Array<{ operation: string; client: string; source: string; fields: Record<string, unknown>; at: string }>;
}

export interface ListContext {
  fetchProduct(url: string): Promise<void>;
  /** Returns to the pages the person checked. */
  showChecked(): void;
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: { matches?: Array<{ id: string; why: string }> },
  ) {
    super(message);
  }
}

async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch('/api/studio' + path, {
    method,
    headers: { 'X-Studio': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: { code: string; message: string; details?: ApiError['details'] } }) | null;
  if (!res.ok || !data) throw new ApiError(res.status, data?.error?.code ?? 'unavailable', data?.error?.message ?? 'The studio could not be reached.', data?.error?.details);
  return data;
}

const messageOf = (error: unknown): string => (error instanceof ApiError ? error.message : 'The studio could not be reached.');
const newKey = (): string => crypto.getRandomValues(new Uint32Array(4)).join('-');

// ---------- The editor's unsaved work ----------

type Fields = Omit<Item, 'id' | 'revision' | 'activity'>;
const blank: Fields = { name: '', brand: null, category: null, url: null, options: {}, size_hint: null, note: null, wanted: false, owned: null, liked: false, archived: false };

interface Draft {
  id: string | null;
  /** What the person started from, to send only what they changed. */
  base: Fields;
  revision: number;
  values: Fields;
  /** One key per distinct change, reused only to retry that exact change. */
  sent?: { body: string; key: string };
}

/** Kept while the page is open, so closing the dialog loses nothing. */
let draft: Draft | null = null;

const fieldsOf = (item: Partial<Item>): Fields => Object.fromEntries(Object.keys(blank).map((k) => [k, item[k as keyof Fields] ?? blank[k as keyof Fields]])) as unknown as Fields;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const changed = (d: Draft): Partial<Fields> => Object.fromEntries(Object.entries(d.values).filter(([k, v]) => !same(v, d.base[k as keyof Fields])));
const dirty = (): boolean => Boolean(draft && Object.keys(changed(draft)).length);

// ---------- List ----------

const filters = { q: '', wanted: false, owned: false, liked: false, archived: false };
let shown: Item[] = [];
let cursor: string | null = null;
let view = 0;

const categories: Array<[string, string]> = [['', 'Not set'], ['tops', 'Tops'], ['pants', 'Pants'], ['shorts', 'Shorts'], ['shoes', 'Shoes'], ['other', 'Other']];
const optionText = (o: Record<string, string>): string => Object.entries(o).map(([k, v]) => `${k}: ${v}`).join('\n');
const flags = (i: Item): string => [i.wanted && 'Wanted', i.owned === true && 'Owned', i.owned === false && 'Not owned', i.liked && 'Liked', i.archived && 'Archived'].filter(Boolean).join(' · ');
export const tabs = (active: 'checked' | 'list'): string =>
  `<div class="tabs" role="group" aria-label="Considering"><button class="outline" data-view="checked" aria-pressed="${active === 'checked'}">Checked pages</button><button class="outline" data-view="list" aria-pressed="${active === 'list'}">My list</button></div>`;

export function wireTabs(ctx: ListContext): void {
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-view]')
    .forEach((b) => (b.onclick = () => (b.dataset.view === 'list' ? void openList(ctx) : ctx.showChecked())));
}

const listShowing = (): boolean => modal().open && Boolean(maybeById('sharedlist'));

async function load(ctx: ListContext, more = false): Promise<void> {
  const mine = ++view;
  const query = new URLSearchParams({ limit: '50' });
  if (filters.q) query.set('q', filters.q);
  if (filters.wanted) query.set('wanted', 'true');
  if (filters.owned) query.set('owned', 'yes');
  if (filters.liked) query.set('liked', 'true');
  if (filters.archived) query.set('archived', 'only');
  if (more && cursor) query.set('cursor', cursor);
  let page: { items: Item[]; next_cursor: string | null };
  try {
    page = await api<typeof page>('GET', '/items?' + query).catch((error: unknown) => {
      // Nothing has been saved yet, so there is nothing to read.
      if (error instanceof ApiError && error.code === 'not_started') return { items: [], next_cursor: null };
      throw error;
    });
  } catch (error) {
    if (mine !== view || !listShowing()) return;
    byId('listrows').innerHTML = `<p class="warn" role="alert">${escapeHtml(messageOf(error))}</p><button class="outline wide" id="retrylist">Try again</button>`;
    byId('retrylist').onclick = () => void load(ctx);
    return;
  }
  // A slower, older request must not replace a newer answer.
  if (mine !== view || !listShowing()) return;
  shown = more ? [...shown, ...page.items] : page.items;
  cursor = page.next_cursor;
  rows(ctx);
}

function rows(ctx: ListContext): void {
  const filtered = Object.values(filters).some(Boolean);
  byId('listrows').innerHTML =
    (shown.length
      ? shown
          .map((i, n) => {
            const options = Object.entries(i.options).map(([k, v]) => `${k}: ${v}`);
            return `<div class="row"><div class="grow"><strong>${escapeHtml([i.brand, i.name].filter(Boolean).join(' · '))}</strong>
              <small>${escapeHtml([flags(i), ...options, i.size_hint && 'Size hint ' + i.size_hint, i.note].filter(Boolean).join(' · '))}</small>
              <div class="links"><button class="link" data-edit="${n}">Edit</button>${
                i.url
                  ? `<a class="link" href="${escapeHtml(i.url)}" target="_blank" rel="noopener noreferrer">Listing ↗</a><button class="link" data-check="${n}">Check size</button>`
                  : `<a class="link" href="https://www.google.com/search?q=${encodeURIComponent([i.brand, i.name].filter(Boolean).join(' '))}" target="_blank" rel="noopener noreferrer">Find it ↗</a>`
              }</div></div></div>`;
          })
          .join('')
      : `<p>${filtered ? 'Nothing matches.' : 'Your list is empty. Add a piece by name, or save a page you checked.'}</p>`) +
    (cursor ? '<button class="outline wide" id="morelist">Show more</button>' : '');
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-edit]')
    .forEach((b) => (b.onclick = () => void edit(ctx, shown[Number(b.dataset.edit)])));
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-check]')
    .forEach((b) => (b.onclick = () => void ctx.fetchProduct(shown[Number(b.dataset.check)].url!)));
  const more = maybeById('morelist');
  if (more) more.onclick = () => void load(ctx, true);
}

/** True when the list can be used. Otherwise says why, such as older records waiting for a review. */
async function ready(ctx: ListContext): Promise<boolean> {
  try {
    const state = await api<{ started: boolean; older: string[] }>('GET', '/list');
    if (state.started || !state.older.length) return true;
    popup(
      'Considering',
      `${tabs('list')}<p class="warn">This studio already has clothing records (${escapeHtml(state.older.join(', '))}). Review them before starting a list, so none are left behind. The guide is in <code>docs/agents.md</code> under “Bring in older records”.</p>`,
    );
  } catch (error) {
    popup('Considering', `${tabs('list')}<p class="warn" role="alert">${escapeHtml(messageOf(error))}</p><button class="outline wide" id="retrylist">Try again</button>`);
    byId('retrylist').onclick = () => void openList(ctx);
  }
  wireTabs(ctx);
  return false;
}

export async function openList(ctx: ListContext): Promise<void> {
  if (!(await ready(ctx))) return;
  const box = (name: 'wanted' | 'owned' | 'liked' | 'archived', label: string) => `<label class="check"><input type="checkbox" data-filter="${name}" ${filters[name] ? 'checked' : ''}> ${label}</label>`;
  popup(
    'Considering',
    `${tabs('list')}<div id="sharedlist">
    ${draft && dirty() ? `<p class="warn">You have unsaved changes to “${escapeHtml(draft.values.name || 'a new piece')}”. <button class="link" id="resume">Resume</button> <button class="link" id="discard">Discard</button></p>` : ''}
    <input id="listsearch" type="search" placeholder="Search name or brand" aria-label="Search your list" value="${escapeHtml(filters.q)}">
    <div class="checks">${box('wanted', 'Wanted')}${box('owned', 'Owned')}${box('liked', 'Liked')}${box('archived', 'Archived only')}</div>
    <button class="outline wide" id="addname">Add by name</button>
    <div id="listrows" aria-live="polite"></div></div>`,
  );
  wireTabs(ctx);
  byId<HTMLInputElement>('listsearch').oninput = (e) => {
    filters.q = (e.target as HTMLInputElement).value.trim();
    void load(ctx);
  };
  modalBody()
    .querySelectorAll<HTMLInputElement>('[data-filter]')
    .forEach(
      (c) =>
        (c.onchange = () => {
          filters[c.dataset.filter as 'wanted'] = c.checked;
          void load(ctx);
        }),
    );
  byId('addname').onclick = () => void add(ctx, {});
  if (draft && dirty()) {
    byId('resume').onclick = () => form(ctx);
    byId('discard').onclick = () => {
      draft = null;
      void openList(ctx);
    };
  }
  onFocus = () => {
    if (listShowing()) void load(ctx);
  };
  await load(ctx);
}

let onFocus: (() => void) | null = null;
window.addEventListener('focus', () => onFocus?.());

// ---------- Editor ----------

/** A new piece, typed in or taken from a checked page. Nothing is ticked for the person. */
export async function add(ctx: ListContext, from: Partial<Fields>): Promise<void> {
  if (dirty() && !confirm('Discard your other unsaved changes?')) return form(ctx);
  if (!(await ready(ctx))) return;
  draft = { id: null, base: blank, revision: 0, values: { ...blank, ...from } };
  form(ctx);
}

async function edit(ctx: ListContext, item: Item): Promise<void> {
  if (draft?.id === item.id && dirty()) return form(ctx);
  if (dirty() && !confirm('Discard your other unsaved changes?')) return;
  try {
    const latest = await api<Item>('GET', '/items/' + item.id);
    draft = { id: latest.id, base: fieldsOf(latest), revision: latest.revision, values: fieldsOf(latest) };
    form(ctx, latest.activity);
  } catch (error) {
    toast(messageOf(error));
  }
}

function read(): Fields {
  const value = (id: string): string | null => byId<HTMLInputElement>(id).value.trim() || null;
  const owned = byId<HTMLSelectElement>('f-owned').value;
  return {
    name: value('f-name') ?? '',
    brand: value('f-brand'),
    category: value('f-category'),
    url: value('f-url'),
    options: Object.fromEntries(
      byId<HTMLTextAreaElement>('f-options')
        .value.split('\n')
        .flatMap((line) => {
          const m = line.match(/^\s*([^:]+?)\s*:\s*(.+?)\s*$/);
          return m ? [[m[1], m[2]]] : [];
        }),
    ),
    size_hint: value('f-size'),
    note: value('f-note'),
    wanted: byId<HTMLInputElement>('f-wanted').checked,
    owned: owned === '' ? null : owned === 'yes',
    liked: byId<HTMLInputElement>('f-liked').checked,
    archived: draft!.values.archived,
  };
}

function form(ctx: ListContext, activity?: Item['activity'], notice = ''): void {
  const d = draft!;
  const v = d.values;
  const input = (id: string, label: string, value: string | null, extra = '') => `<label>${label}<input id="${id}" value="${escapeHtml(value ?? '')}" ${extra}></label>`;
  const check = (id: string, label: string, on: boolean) => `<label class="check"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}> ${label}</label>`;
  popup(
    d.id ? 'Edit piece' : 'Add to your list',
    `${notice}<form id="itemform">
    ${input('f-name', 'Name', v.name, 'required maxlength="200"')}
    ${input('f-brand', 'Brand', v.brand, 'maxlength="200"')}
    <div class="checks">${check('f-wanted', 'Wanted', v.wanted)}${check('f-liked', 'Liked', v.liked)}</div>
    <label>Do you own it?<select id="f-owned">${[['', 'Not said'], ['yes', 'Yes'], ['no', 'No']].map(([k, l]) => `<option value="${k}" ${k === (v.owned === null ? '' : v.owned ? 'yes' : 'no') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Kind<select id="f-category">${categories.map(([k, l]) => `<option value="${k}" ${k === (v.category ?? '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    ${input('f-url', 'Link', v.url, 'type="url" maxlength="2048"')}
    <label>Chosen options, one per line like “Color: Blue”<textarea id="f-options" rows="3">${escapeHtml(optionText(v.options))}</textarea></label>
    ${input('f-size', 'Size hint', v.size_hint, 'maxlength="80"')}
    <label>Note, visible to connected agents<textarea id="f-note" rows="3" maxlength="2000">${escapeHtml(v.note ?? '')}</textarea></label>
    <button class="primary wide">Save</button></form>
    ${d.id ? `<button class="outline wide" id="archive">${v.archived ? 'Restore' : 'Archive'}</button>` : ''}
    <button class="outline wide" id="backlist">Back to list</button>
    ${activity?.length ? `<details><summary>Activity</summary>${activity.map((a) => `<p><small>${escapeHtml(`${new Date(a.at).toLocaleString()} · ${a.operation} by ${a.client} (${a.source}): ${Object.keys(a.fields).join(', ')}`)}</small></p>`).join('')}</details>` : ''}`,
  );
  const keep = () => (d.values = read());
  byId('itemform').oninput = keep;
  byId('itemform').onsubmit = (e) => {
    e.preventDefault();
    keep();
    void save(ctx);
  };
  byId('backlist').onclick = () => void openList(ctx);
  const archive = maybeById('archive');
  if (archive) {
    archive.onclick = () => {
      keep();
      d.values.archived = !d.values.archived;
      void save(ctx);
    };
  }
}

async function save(ctx: ListContext, allowDuplicate = false): Promise<void> {
  const d = draft!;
  const fields = d.id ? changed(d) : Object.fromEntries(Object.entries(changed(d)).filter(([, v]) => v !== null));
  if (d.id && !Object.keys(fields).length) {
    draft = null;
    return openList(ctx);
  }
  const body = JSON.stringify([fields, d.revision, allowDuplicate]);
  // The same change after a lost reply keeps its key, so it cannot be saved twice.
  if (d.sent?.body !== body) d.sent = { body, key: newKey() };
  try {
    const headers = { 'Idempotency-Key': d.sent.key };
    if (d.id) await api('PATCH', '/items/' + d.id, fields, { ...headers, 'If-Match': `"${d.revision}"` });
    else {
      // A filter left on must not hide the new piece.
      Object.assign(filters, { q: '', wanted: false, owned: false, liked: false, archived: false });
      // The first saved piece is what starts the list.
      await api('POST', '/list');
      await api('POST', '/items', { ...fields, ...(allowDuplicate ? { allow_duplicate: true } : {}) }, headers);
    }
    if (draft === d) draft = null;
    toast('Saved to your list');
    await openList(ctx);
  } catch (error) {
    if (draft !== d) return;
    if (error instanceof ApiError && error.code === 'revision_conflict' && d.id) return conflict(ctx, d);
    if (error instanceof ApiError && error.code === 'possible_duplicate') {
      form(ctx, undefined, `<p class="warn" role="alert">A similar piece is already on your list. Search for it, or save this one as well. <button class="link" id="anyway">Save anyway</button></p>`);
      byId('anyway').onclick = () => void save(ctx, true);
      return;
    }
    form(ctx, undefined, `<p class="warn" role="alert">${escapeHtml(messageOf(error))} Your changes are still here.</p>`);
  }
}

/** Someone else saved first. Keep the person's own edits on top of theirs, and let them decide. */
async function conflict(ctx: ListContext, d: Draft): Promise<void> {
  let latest: Item;
  try {
    latest = await api<Item>('GET', '/items/' + d.id);
  } catch (error) {
    return form(ctx, undefined, `<p class="warn" role="alert">${escapeHtml(messageOf(error))} Your changes are still here.</p>`);
  }
  const mine = changed(d);
  const theirs = fieldsOf(latest);
  const clashes = Object.keys(mine).filter((k) => !same(theirs[k as keyof Fields], d.base[k as keyof Fields]) && !same(theirs[k as keyof Fields], mine[k as keyof Fields]));
  const describe = (v: unknown): string => (v === null ? 'nothing' : v === true ? 'yes' : v === false ? 'no' : typeof v === 'object' ? optionText(v as Record<string, string>) || 'nothing' : String(v));
  d.base = theirs;
  d.revision = latest.revision;
  d.values = { ...theirs, ...mine };
  form(
    ctx,
    latest.activity,
    `<p class="warn" role="alert">This piece changed elsewhere. Your edits are kept on top of the new version.${clashes.map((k) => `<br>${escapeHtml(k.replace('_', ' '))} is now “${escapeHtml(describe(theirs[k as keyof Fields]))}” there.`).join('')}<br>Check it, then save again.</p>`,
  );
}
