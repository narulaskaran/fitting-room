// The shared clothing list inside Considering. The server owns the records, so
// every open reads them again and a save never overwrites a change made elsewhere.
import { escapeHtml } from '../shared/html.js';
import { optionsFrom, type OptionRow, rowsOf } from '../shared/options.js';
import { byId, maybeById, modal, modalBody, popup, staying, toast } from './dom.js';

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

interface Affected {
  id: string;
  options: Record<string, string>;
  currency: string;
  max_minor: number;
}
/** Price watches a change would pause, and the revisions to name when going ahead. */
interface Held {
  watches: Record<string, number>;
  affected: Affected[];
  archived?: boolean;
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: { matches?: Array<{ id: string; why: string }> } & Partial<Held>,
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
  /** Tells this editor's form apart from any other. */
  token: string;
  id: string | null;
  /** What the person started from, to send only what they changed. */
  base: Fields;
  revision: number;
  values: Fields;
  /** The option rows as typed, which may not be savable yet. */
  rows: OptionRow[];
  /** One key per exact request, reused only to retry that same one. */
  sent?: { content: string; allow: boolean; key: string };
  saving: boolean;
  /** What to tell the person above the form. */
  notice: string;
  duplicate: boolean;
  /** Set while the person decides whether to pause watches. */
  held?: Held;
  activity?: Item['activity'];
}

/** Kept while the page is open, so closing the dialog loses nothing. */
let draft: Draft | null = null;

const fieldsOf = (item: Partial<Item>): Fields => Object.fromEntries(Object.keys(blank).map((k) => [k, item[k as keyof Fields] ?? blank[k as keyof Fields]])) as unknown as Fields;
const ordered = (v: unknown): unknown => (v && typeof v === 'object' ? Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)) : v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
const changed = (d: Draft): Partial<Fields> => Object.fromEntries(Object.entries(d.values).filter(([k, v]) => !same(v, d.base[k as keyof Fields])));
/** Rows that cannot be saved yet are still the person's work. */
const rowError = (d: Draft): string | null => (same(d.rows, rowsOf(d.values.options)) ? null : optionsFrom(d.rows).error);
const dirty = (): boolean => Boolean(draft && (Object.keys(changed(draft)).length || rowError(draft)));
const start = (id: string | null, base: Fields, values: Fields, revision: number, activity?: Item['activity']): Draft => ({
  token: newKey(), id, base, values, revision, activity, rows: rowsOf(values.options), saving: false, notice: '', duplicate: false,
});

// ---------- List ----------

const filters = { q: '', wanted: false, owned: false, liked: false, archived: false };
let shown: Item[] = [];
let cursor: string | null = null;
let view = 0;

const categories: Array<[string, string]> = [['', 'Not set'], ['tops', 'Tops'], ['pants', 'Pants'], ['shorts', 'Shorts'], ['shoes', 'Shoes'], ['other', 'Other']];
const optionText = (o: Record<string, string>): string => Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(', ');
const price = (minor: number, currency: string): string => {
  const format = new Intl.NumberFormat(undefined, { style: 'currency', currency });
  return format.format(minor / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
};
const watchText = (w: Affected): string => `${optionText(w.options) || 'This listing'}, at or below ${price(w.max_minor, w.currency)}`;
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
  const stay = staying();
  try {
    const state = await api<{ started: boolean; older: string[] }>('GET', '/list');
    if (!stay()) return false;
    if (state.started || !state.older.length) return true;
    popup(
      'Considering',
      `${tabs('list')}<p class="warn">This studio already has clothing records (${escapeHtml(state.older.join(', '))}). Review them before starting a list, so none are left behind. The guide is in <code>docs/agents.md</code> under “Bring in older records”.</p>`,
    );
  } catch (error) {
    if (!stay()) return false;
    popup('Considering', `${tabs('list')}<p class="warn" role="alert">${escapeHtml(messageOf(error))}</p><button class="outline wide" id="retrylist">Try again</button>`);
    byId('retrylist').onclick = () => void openList(ctx);
  }
  wireTabs(ctx);
  return false;
}

export async function openList(ctx: ListContext): Promise<void> {
  const stay = staying();
  if (!(await ready(ctx)) || !stay()) return;
  const box = (name: 'wanted' | 'owned' | 'liked' | 'archived', label: string) => `<label class="check"><input type="checkbox" data-filter="${name}" ${filters[name] ? 'checked' : ''}> ${label}</label>`;
  popup(
    'Considering',
    `${tabs('list')}<div id="sharedlist">
    ${
      draft && (draft.saving || dirty())
        ? `<p class="warn">${draft.saving ? 'Still saving' : 'You have unsaved changes to'} “${escapeHtml(draft.values.name || 'a new piece')}”. <button class="link" id="resume">Open</button>${draft.saving ? '' : ' <button class="link" id="discard">Discard</button>'}</p>`
        : ''
    }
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
  const resume = maybeById('resume');
  if (resume) resume.onclick = () => (draft ? form(ctx) : void openList(ctx));
  const discard = maybeById('discard');
  if (discard) {
    discard.onclick = () => {
      if (!draft?.saving) draft = null;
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

const showing = (d: Draft): boolean => modal().open && maybeById('itemform')?.dataset.draft === d.token;

/** A save in progress, or unsaved work the person wants to keep, comes before opening anything else. */
function held(ctx: ListContext): boolean {
  if (draft?.saving) toast('Still saving your last change.');
  else if (!dirty() || confirm('Discard your other unsaved changes?')) return false;
  form(ctx);
  return true;
}

/** A new piece, typed in or taken from a checked page. Nothing is ticked for the person. */
export async function add(ctx: ListContext, from: Partial<Fields>): Promise<void> {
  if (held(ctx)) return;
  const stay = staying();
  if (!(await ready(ctx)) || !stay()) return;
  draft = start(null, blank, { ...blank, ...from }, 0);
  form(ctx);
}

async function edit(ctx: ListContext, item: Item): Promise<void> {
  if (draft?.id === item.id && (draft.saving || dirty())) return form(ctx);
  if (held(ctx)) return;
  const stay = staying();
  try {
    const latest = await api<Item>('GET', '/items/' + item.id);
    if (!stay()) return;
    draft = start(latest.id, fieldsOf(latest), fieldsOf(latest), latest.revision, latest.activity);
    form(ctx);
  } catch (error) {
    toast(messageOf(error));
  }
}

/** Draws the draft. Only a field the person actually edits is written back, so the rest stays exactly as stored. */
function form(ctx: ListContext): void {
  const d = draft!;
  const v = d.values;
  const off = d.saving ? 'disabled' : '';
  const input = (key: string, label: string, extra = '') => `<label>${label}<input data-field="${key}" ${extra}></label>`;
  const check = (key: string, label: string) => `<label class="check"><input type="checkbox" data-flag="${key}"> ${label}</label>`;
  const pick = (key: string, label: string, choices: Array<[string, string]>) => `<label>${label}<select data-field="${key}">${choices.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>`;
  popup(
    d.id ? 'Edit piece' : 'Add to your list',
    `${d.notice ? `<p class="warn" role="alert">${escapeHtml(d.notice)}${d.duplicate ? ' <button class="link" id="anyway">Save anyway</button>' : ''}</p>` : ''}
    <form id="itemform" data-draft="${d.token}"><fieldset ${off}>
    ${input('name', 'Name', 'required maxlength="200"')}
    ${input('brand', 'Brand', 'maxlength="200"')}
    <div class="checks">${check('wanted', 'Wanted')}${check('liked', 'Liked')}</div>
    ${pick('owned', 'Do you own it?', [['', 'Not said'], ['yes', 'Yes'], ['no', 'No']])}
    ${pick('category', 'Kind', categories)}
    ${input('url', 'Link', 'type="url" maxlength="2048"')}
    <div class="options" role="group" aria-label="Chosen options"><strong>Chosen options</strong>
    ${d.rows.map((_, n) => `<div class="option"><textarea rows="1" data-row="${n}" data-part="name" aria-label="Option name" placeholder="Color"></textarea><textarea rows="1" data-row="${n}" data-part="value" aria-label="Option value" placeholder="Blue"></textarea><button type="button" class="link" data-remove="${n}">Remove</button></div>`).join('')}
    <button type="button" class="outline" id="addoption">Add option</button></div>
    ${input('size_hint', 'Size hint', 'maxlength="80"')}
    <label>Note, visible to connected agents<textarea data-field="note" rows="3" maxlength="2000"></textarea></label>
    </fieldset>
    ${d.held ? `<ul>${d.held.affected.map((w) => `<li>${escapeHtml(watchText(w))}</li>`).join('')}</ul><button type="button" class="outline wide" id="pausesave" ${off}>Pause ${d.held.affected.length === 1 ? 'this watch' : 'these watches'} and save</button>` : ''}
    <button class="primary wide" ${off}>${d.saving ? 'Saving…' : 'Save'}</button></form>
    ${d.id ? `<button class="outline wide" id="archive" ${off}>${d.base.archived ? 'Restore' : 'Archive'}</button>` : ''}
    <button class="outline wide" id="backlist" ${off}>Back to list</button>
    ${d.activity?.length ? `<details><summary>Activity</summary>${d.activity.map((a) => `<p><small>${escapeHtml(`${new Date(a.at).toLocaleString()} · ${a.operation} by ${a.client} (${a.source}): ${Object.keys(a.fields).join(', ')}`)}</small></p>`).join('')}</details>` : ''}`,
  );
  const owned = v.owned === null ? '' : v.owned ? 'yes' : 'no';
  modalBody()
    .querySelectorAll<HTMLInputElement>('[data-field]')
    .forEach((el) => {
      const key = el.dataset.field as 'name' | 'brand' | 'url' | 'category' | 'owned' | 'size_hint' | 'note';
      el.value = key === 'owned' ? owned : (v[key] ?? '');
      el.oninput = () => {
        const text = el.value.trim() ? el.value : null;
        if (key === 'owned') v.owned = el.value ? el.value === 'yes' : null;
        else if (key === 'name') v.name = text ?? '';
        else v[key] = text;
      };
    });
  modalBody()
    .querySelectorAll<HTMLInputElement>('[data-flag]')
    .forEach((el) => {
      const key = el.dataset.flag as 'wanted' | 'liked';
      el.checked = v[key];
      el.onchange = () => (v[key] = el.checked);
    });
  const rowsChanged = () => {
    const { options } = optionsFrom(d.rows);
    if (options) v.options = options;
  };
  modalBody()
    .querySelectorAll<HTMLTextAreaElement>('[data-row]')
    .forEach((el) => {
      const row = d.rows[Number(el.dataset.row)];
      const part = el.dataset.part as 'name' | 'value';
      el.value = row[part];
      el.oninput = () => {
        row[part] = el.value;
        rowsChanged();
      };
    });
  modalBody()
    .querySelectorAll<HTMLButtonElement>('[data-remove]')
    .forEach(
      (b) =>
        (b.onclick = () => {
          d.rows.splice(Number(b.dataset.remove), 1);
          rowsChanged();
          form(ctx);
        }),
    );
  byId('addoption').onclick = () => {
    d.rows.push({ name: '', value: '' });
    form(ctx);
  };
  byId('itemform').onsubmit = (e) => {
    e.preventDefault();
    void save(ctx);
  };
  byId('backlist').onclick = () => void openList(ctx);
  const anyway = maybeById('anyway');
  if (anyway) anyway.onclick = () => void save(ctx, { allowDuplicate: true });
  const pause = maybeById('pausesave');
  if (pause) pause.onclick = () => void save(ctx, { archived: d.held!.archived, watches: d.held!.watches });
  const archive = maybeById('archive');
  if (archive) {
    // Part of this one request only, so a later Save never archives by surprise.
    archive.onclick = () => void save(ctx, { archived: !d.base.archived });
  }
}

async function save(
  ctx: ListContext,
  { allowDuplicate = false, archived, watches }: { allowDuplicate?: boolean; archived?: boolean; watches?: Record<string, number> } = {},
): Promise<void> {
  const d = draft!;
  if (d.saving) return;
  d.duplicate = false;
  if (!watches) d.held = undefined;
  const invalid = rowError(d);
  if (invalid) {
    d.notice = invalid;
    return form(ctx);
  }
  const fields: Partial<Fields> = d.id ? { ...changed(d), ...(archived === undefined ? {} : { archived }) } : Object.fromEntries(Object.entries(changed(d)).filter(([, v]) => v !== null));
  if (d.id && !Object.keys(fields).length) {
    draft = null;
    return openList(ctx);
  }
  // A retry after a lost reply must be the very same request, override included, or it could save twice.
  const content = JSON.stringify([fields, d.revision, watches ?? null]);
  const allow = allowDuplicate || Boolean(d.sent?.content === content && d.sent.allow);
  if (d.sent?.content !== content || d.sent.allow !== allow) d.sent = { content, allow, key: newKey() };
  const headers = { 'Idempotency-Key': d.sent.key };
  d.saving = true;
  d.notice = '';
  form(ctx);
  try {
    if (d.id) await api('PATCH', '/items/' + d.id, watches ? { ...fields, watch_revisions: watches } : fields, { ...headers, 'If-Match': `"${d.revision}"` });
    else await api('POST', '/items', { ...fields, ...(allow ? { allow_duplicate: true } : {}) }, headers);
  } catch (error) {
    // Without an answer the choice stands, so the same request can be retried.
    const affected = error instanceof ApiError ? error.details : undefined;
    if (error instanceof ApiError) d.held = undefined;
    if (affected?.watches && affected.affected) {
      d.held = { watches: affected.watches, affected: affected.affected, archived };
      d.notice = Object.keys(affected.watches).length
        ? 'Saving this pauses price checks for this piece. Nothing is saved yet.'
        : 'Its price watches changed elsewhere and none are running now. Save again.';
      if (!d.held.affected.length) d.held = undefined;
    } else if (error instanceof ApiError && error.code === 'revision_conflict' && d.id) await conflict(d);
    else if (error instanceof ApiError && error.code === 'possible_duplicate') {
      d.duplicate = true;
      d.notice = 'A similar piece is already on your list. Search for it, or save this one as well.';
    } else d.notice = messageOf(error) + ' Your changes are still here.';
    d.saving = false;
    // Only redraw where the person is still looking at this piece.
    if (showing(d)) form(ctx);
    else {
      toast('A change to your list was not saved. It is kept under My list.');
      if (listShowing()) void openList(ctx);
    }
    return;
  }
  const here = showing(d);
  if (draft === d) draft = null;
  // A filter left on must not hide a new piece.
  if (!d.id) Object.assign(filters, { q: '', wanted: false, owned: false, liked: false, archived: false });
  toast('Saved to your list');
  if (here || listShowing()) await openList(ctx);
}

/** Someone else saved first. Keep the person's own edits on top of theirs, and let them decide. */
async function conflict(d: Draft): Promise<void> {
  let latest: Item;
  try {
    latest = await api<Item>('GET', '/items/' + d.id);
  } catch (error) {
    d.notice = messageOf(error) + ' Your changes are still here.';
    return;
  }
  const mine = changed(d);
  const theirs = fieldsOf(latest);
  const clashes = Object.keys(mine).filter((k) => !same(theirs[k as keyof Fields], d.base[k as keyof Fields]) && !same(theirs[k as keyof Fields], mine[k as keyof Fields]));
  const describe = (v: unknown): string => (v === null ? 'nothing' : v === true ? 'yes' : v === false ? 'no' : typeof v === 'object' ? optionText(v as Record<string, string>) || 'nothing' : String(v));
  d.base = theirs;
  d.revision = latest.revision;
  d.values = { ...theirs, ...mine };
  d.activity = latest.activity;
  if (!('options' in mine)) d.rows = rowsOf(theirs.options);
  d.notice = `This piece changed elsewhere. Your edits are kept on top of the new version.${clashes.map((k) => ` ${k.replace('_', ' ')} is now “${describe(theirs[k as keyof Fields])}” there.`).join('')} Check it, then save again.`;
}
