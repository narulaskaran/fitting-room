// The shared clothing list. Saving an item never fetches its link.
import type { WishlistItem } from '../../shared/types.js';
import { type Call, changes, type Core, type Doc, newId, type Receipt, type Row } from './core.js';
import { fold, ServiceError } from './schema.js';
import { liveWatches, stopWatches } from './watches.js';

export const categories = ['tops', 'pants', 'shorts', 'shoes', 'other'] as const;

export interface Item {
  name: string;
  brand: string | null;
  category: string | null;
  url: string | null;
  retailer_ids: Record<string, string>;
  options: Record<string, string>;
  size_hint: string | null;
  note: string | null;
  wanted: boolean;
  owned: boolean | null;
  liked: boolean;
  archived: boolean;
}

const empty: Item = {
  name: '', brand: null, category: null, url: null, retailer_ids: {}, options: {}, size_hint: null, note: null,
  wanted: false, owned: null, liked: false, archived: false,
};

/** Keep variant and market parameters. Drop the fragment and refuse embedded logins. */
export function listingUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ServiceError(400, 'invalid_input', 'url: expected a web link', { field: 'url' });
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new ServiceError(400, 'invalid_input', 'url: expected a public web link without a login', { field: 'url' });
  }
  url.hash = '';
  return url.href;
}

export const summary = (doc: Doc<Item>): Row => ({ id: doc.id, revision: doc.revision, ...doc.data, updated_at: doc.updated_at });

const sameOptions = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const flat = (o: Record<string, string>) => JSON.stringify(Object.entries(o).map(([k, v]) => [fold(k), fold(v)]).sort());
  return flat(a) === flat(b);
};

/** Likely duplicates: equal options plus the same retailer id, link, or brand and name. */
export function lookalikes(core: Core, item: Partial<Item>): Array<{ id: string; why: string }> {
  const out: Array<{ id: string; why: string }> = [];
  for (const { id, data } of core.docs<Item>('item')) {
    const options = sameOptions(data.options, item.options || {});
    const shared = Object.entries(item.retailer_ids || {}).some(([k, v]) => Object.entries(data.retailer_ids).some(([name, own]) => fold(name) === fold(k) && fold(own) === fold(v)));
    if (shared && options) out.push({ id, why: 'retailer id' });
    else if (item.url && data.url === item.url && options) out.push({ id, why: 'link' });
    else if (fold(data.name) === fold(item.name) && fold(data.brand) === fold(item.brand) && options && !(item.url && data.url)) {
      out.push({ id, why: 'name' });
    }
  }
  return out;
}

export function searchItems(core: Core, call: Call, args: Row): Row {
  const q = fold(args.q);
  const url = args.url === undefined ? null : listingUrl(args.url as string);
  const rows = core.docs<Item>('item').filter(({ data }) => {
    if (args.archived !== 'any' && data.archived !== (args.archived === 'only')) return false;
    if (args.category && data.category !== args.category) return false;
    if (url && data.url !== url) return false;
    for (const key of ['wanted', 'liked'] as const) if (args[key] !== undefined && data[key] !== args[key]) return false;
    if (args.owned !== undefined && data.owned !== ({ yes: true, no: false, unknown: null } as Record<string, unknown>)[args.owned as string]) return false;
    for (const [k, v] of Object.entries((args.options as Record<string, string>) || {})) {
      const own = Object.entries(data.options).find(([name]) => fold(name) === fold(k));
      if (!own || fold(own[1]) !== fold(v)) return false;
    }
    return !q || [[data.brand, data.name].filter(Boolean).join(' '), ...Object.values(data.retailer_ids)].some((t) => fold(t).includes(q));
  });
  const page = core.page(rows, call, args);
  return { items: page.rows.map(summary), next_cursor: page.next_cursor };
}

export const getItem = (core: Core, id: string): Row => {
  const doc = core.require<Item>('item', id);
  return {
    ...summary(doc),
    created_at: doc.created_at,
    activity: core.history('item', id),
  };
};

const clean = (patch: Row): Row => {
  const next = { ...patch };
  for (const key of ['options', 'retailer_ids']) if (next[key] === null) next[key] = {};
  for (const key of ['brand', 'category', 'size_hint', 'note', 'url']) if (next[key] === '') next[key] = null;
  if (next.url) next.url = listingUrl(next.url as string);
  return next;
};

/** A complete record from the given fields, tidied the same way for every writer. */
export const toItem = (fields: Row): Item => ({ ...empty, ...clean(fields) }) as Item;

/** What the studio shows as wanted, in place of wishlists read from files. */
export const wishes = (core: Core): WishlistItem[] =>
  core
    .docs<Item>('item')
    .filter(({ data }) => data.wanted && !data.archived)
    .map(({ data }) => ({ name: data.name, brand: data.brand ?? '', url: data.url ?? '', size_hint: data.size_hint ?? '', note: data.note ?? '' }));

export function createItem(core: Core, call: Call, args: Row): Receipt {
  return core.mutate('create_item', call, args, () => {
    const { allow_duplicate, ...fields } = args;
    const data = toItem(fields);
    const matches = allow_duplicate ? [] : lookalikes(core, data);
    if (matches.length) {
      throw new ServiceError(409, 'possible_duplicate', 'A similar item exists. Use it, or repeat with allow_duplicate.', { matches });
    }
    const doc = core.create('item', newId('item'), data);
    core.activity('item', doc.id, 'create', call, changes(empty as unknown as Row, data as unknown as Row), null, 1);
    return { id: doc.id, revision: 1 };
  });
}

/** Whoever makes a change that pauses watches, person or agent, must have seen exactly those watches. */
function requireWatches(core: Core, item: string, read: Record<string, number> = {}): void {
  const affected = liveWatches(core, item);
  const live = Object.fromEntries(affected.map((w) => [w.id, w.revision]));
  const ids = Object.keys(live);
  if (ids.length === Object.keys(read).length && ids.every((w) => read[w] === live[w])) return;
  const missing = !Object.keys(read).length;
  throw new ServiceError(
    missing ? 428 : 412, missing ? 'watch_revisions_required' : 'revision_conflict',
    'This change pauses price watches. Read them and send their current revisions in watch_revisions.',
    { watches: live, affected: affected.map(({ id, data }) => ({ id, options: data.target.options, currency: data.currency, max_minor: data.max_minor, ...(data.drop && { drop: data.drop }) })) },
  );
}

export function updateItem(core: Core, call: Call, args: Row): Receipt {
  return core.mutate('update_item', call, args, () => {
    const { id, pause_watches, watch_revisions, ...fields } = args as { id: string; pause_watches?: boolean; watch_revisions?: Record<string, number> } & Row;
    const doc = core.require<Item>('item', id);
    core.expect(call, doc);
    const after = { ...doc.data, ...clean(fields) } as Item;
    const diff = changes(doc.data as unknown as Row, after as unknown as Row);
    const reason = diff.url || diff.options ? 'item_changed' : diff.archived && after.archived ? 'item_archived' : pause_watches ? 'requested' : null;
    if (reason) requireWatches(core, id, watch_revisions);
    if (reason) stopWatches(core, call, id, reason);
    // Setting what is already set is not a change, so nobody else's edit turns stale.
    if (!Object.keys(diff).length) return { id, revision: doc.revision };
    const next = core.save('item', { ...doc, data: after });
    core.activity('item', id, 'update', call, diff, doc.revision, next.revision);
    return { id, revision: next.revision };
  });
}
