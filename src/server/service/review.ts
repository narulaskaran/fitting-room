// Brings the clothing records a studio already has onto the shared list, after the
// person has looked them over. Building a plan only reads. Applying one checks that
// nothing moved, backs up the private folder and saves every decision together.
// Sizing and fit advice keep using the original files.
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isFitRow, type FitCheckRecord, type FitHistoryRow, type NotesProfile, type ProfileData, type WishlistItem } from '../../shared/types.js';
import { notesHash } from '../notes.js';
import type { StudioStore } from '../store.js';
import { type Call, canonical, changes, type Core, newId, type Row } from './core.js';
import { type Item, listingUrl, lookalikes, toItem } from './items.js';
import { operations } from './operations.js';
import { check, fold, ServiceError } from './schema.js';
import { stopWatches } from './watches.js';

export const decisions = ['create', 'link', 'skip', 'defer'] as const;

export interface PlanRow {
  /** The same record gets the same key every time, so it is only decided once. */
  key: string;
  sources: string[];
  /** What the sources say. For reading only. */
  detail: string;
  question: string | null;
  /** Existing items this resembles, with exactly what "link" would add to each. */
  matches: Array<{ id: string; name: string; why: string; link_adds: Row }>;
  decision: (typeof decisions)[number];
  /** With "link", the existing item to add this to. */
  target?: string;
  /** What gets saved. The person may edit it. */
  item: Partial<Item>;
}

export interface Plan {
  plan: string;
  snapshot: string;
  created_at: string;
  sources: Array<{ name: string; state: string; entries: number }>;
  reviewed_before: number;
  rows: PlanRow[];
}

export interface Where {
  dir: string;
  notesDir: string;
  label: string;
}

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 22);

const present = (file: string) => lstatSync(file, { throwIfNoEntry: false });

export function readJson<T>(dir: string, name: string, valid: (data: any) => boolean): { text: string; data: T } | null {
  const file = join(dir, name);
  const found = present(file);
  if (!found) return null;
  // A damaged or unfamiliar file must never look like an empty wardrobe.
  const damaged = new ServiceError(409, 'source_unreadable', `${name} could not be read as expected. Nothing was changed.`);
  if (!found.isFile()) throw damaged;
  try {
    const text = readFileSync(file, 'utf8');
    const data = JSON.parse(text) as T;
    if (!isObject(data) || !valid(data)) throw damaged;
    return { text, data };
  } catch {
    throw damaged;
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown, keys: string[]) => isObject(v) && keys.every((k) => typeof v[k] === 'string');
const listOf = (v: unknown, each: (entry: unknown) => boolean) => Array.isArray(v) && v.every(each);
const isWish = (v: unknown) => isObject(v) && ['name', 'brand', 'url', 'size_hint', 'note'].every((k) => v[k] === undefined || typeof v[k] === 'string');
export const isTuple = (v: unknown) => Array.isArray(v) && (v.length === 0 || (typeof v[0] === 'number' && v.length >= 5 && v.slice(1, 5).every((x) => typeof x === 'string')));

export const baseShape = (d: Record<string, unknown>) => listOf(d.items, isTuple) && (d.wishlist === undefined || listOf(d.wishlist, isWish));
export const notesShape = (d: Record<string, unknown>) => listOf(d.items, (i) => strings(i, ['brand', 'name', 'size', 'verdict'])) && listOf(d.wishlist, isWish);

const short = (value: unknown, max: number): string | null => String(value ?? '').trim().slice(0, max) || null;

function link(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(raw) || raw.length > 2048) return null;
  try {
    return listingUrl(raw);
  } catch {
    return null;
  }
}

const categoryOf = (shape: number): string => (shape < 4 ? 'tops' : shape < 7 ? 'pants' : shape === 7 ? 'shorts' : shape < 12 ? 'shoes' : 'other');

/** One try or mention of a garment, as one source recorded it. */
interface Experience {
  /** Stable identities of the source records behind it. */
  keys: string[];
  sources: string[];
  brand: string;
  name: string;
  category?: string;
  size: string;
  color: string;
  sku: string;
  url: string;
  verdict: string;
}

const against = ['disliked', 'returned', 'mixed', 'mixed fit', 'too small', 'too big', 'too short', 'too long'];
const nameKey = (brand: unknown, name: unknown) => fold(`${fold(brand) === 'unknown brand' ? '' : (brand ?? '')} ${name ?? ''}`);

/** Read every source and propose one row per wish and per distinct variant in the history. */
export async function buildPlan(core: Core, store: StudioStore, where: Where): Promise<{ plan: Plan; evidence: Map<string, string[]> }> {
  const base = readJson<Partial<ProfileData>>(where.dir, 'fit.json', baseShape);
  const cached = readJson<NotesProfile>(where.dir, 'notes-profile.json', notesShape);
  const notes = await notesHash(where.notesDir);
  const tryons = store.list<FitHistoryRow>('tryons');
  const checks = store.list<FitCheckRecord>('fitchecks');
  const items = core.ready ? core.docs<Item>('item') : [];
  const imported = new Set(core.ready ? core.docs('import').map((d) => d.id) : []);

  // Identical records within one source are still separate records.
  const counts = new Map<string, number>();
  const identity = (...parts: unknown[]): string => {
    const key = hash(parts);
    const n = counts.get(key) ?? 0;
    counts.set(key, n + 1);
    return `${key}.${n}`;
  };

  const history: Experience[] = [];
  const add = (parts: unknown[], source: string, e: Partial<Experience>) => {
    const text = (v: unknown, max: number) => short(v, max) ?? '';
    const size = text(e.size, 80);
    const entry = {
      category: e.category, brand: text(e.brand, 200), name: text(e.name, 200), size: fold(size) === 'unknown' ? '' : size,
      color: text(e.color, 40), sku: text(e.sku, 200), url: link(e.url) ?? '', verdict: text(e.verdict, 80),
    };
    if (entry.name) history.push({ ...entry, sources: [source], keys: [identity(...parts, entry.brand, entry.name, entry.size, entry.color, entry.sku, entry.url, entry.verdict)] });
  };
  const tuple = (row: FitHistoryRow) => {
    const [shape, brand, name, size, verdict, , color, sku] = row as [number, string, string, string, string, string?, string?, string?];
    return { brand, name, size, verdict, color, sku, category: categoryOf(shape) };
  };
  for (const row of base?.data.items || []) if (isFitRow(row)) add(['base'], 'fit.json', tuple(row));
  for (const i of cached?.data.items || []) add(['notes'], where.label, i);

  // A fit check also saves a try-on. That pair is one try, not two.
  const waiting = checks.filter((c) => c.data?.item);
  for (const { id, data } of tryons) {
    if (!Array.isArray(data) || !isFitRow(data) || !isTuple(data)) continue;
    const entry = tuple(data);
    const at = waiting.findIndex(({ data: c }) => c.item.brand === entry.brand && c.item.name === entry.name && c.item.size === entry.size && c.result?.verdict === entry.verdict && c.result.summary?.slice(0, 200) === data[5]);
    const [check] = at < 0 ? [] : waiting.splice(at, 1);
    add(['tryon', id], 'saved try-ons', { ...entry, url: check?.data.item.url });
    if (check && entry.name) {
      const pair = history.at(-1)!;
      pair.sources.push('saved fit checks');
      pair.keys.push(identity('check', check.id, check.data.item, check.data.result?.verdict));
    }
  }
  for (const { id, data } of waiting) add(['check', id], 'saved fit checks', { ...data.item, category: categoryOf(data.item.id), verdict: data.result?.verdict });

  const wishes = new Map<string, { wish: WishlistItem; sources: string[] }>();
  for (const [source, list] of [['fit.json', base?.data.wishlist], [where.label, cached?.data.wishlist]] as const) {
    for (const wish of list || []) {
      if (!short(wish.name, 200) && !link(wish.url)) continue;
      // Identical copies from two files are one wish, not two.
      const key = hash(['wish', ...[wish.brand, wish.name, wish.url, wish.size_hint, wish.note].map((v) => String(v ?? '').trim())]);
      const entry = wishes.get(key) ?? { wish, sources: [] };
      if (!entry.sources.includes(source)) entry.sources.push(source);
      wishes.set(key, entry);
    }
  }

  // Anything recorded under one name in more than one way is the person's call.
  const variantOf = (e: Experience) => JSON.stringify([nameKey(e.brand, e.name), fold(e.size), fold(e.color), fold(e.sku), e.url]);
  const variants = new Map<string, Set<string>>();
  const decided = new Set<string>();
  const saw = (name: string, variant: string, done: boolean) => {
    variants.set(name, (variants.get(name) ?? new Set()).add(variant));
    if (done) decided.add(name);
  };
  const isDecided = (e: Experience) => e.keys.every((k) => imported.has(k));
  for (const [key, { wish }] of wishes) saw(nameKey(wish.brand, short(wish.name, 200) ?? link(wish.url)), key, imported.has(key));
  for (const e of history) saw(nameKey(e.brand, e.name), variantOf(e), isDecided(e));

  const rows: PlanRow[] = [];
  const evidence = new Map<string, string[]>();
  let reviewed = 0;
  const propose = (key: string, keys: string[], row: Pick<PlanRow, 'sources' | 'detail' | 'item'> & { decision: PlanRow['decision']; question?: string }) => {
    const name = nameKey(row.item.brand, row.item.name);
    const data = toItem(row.item as Row);
    const matches = (core.ready ? lookalikes(core, data) : []).map(({ id, why }) => {
      const own = core.require<Item>('item', id).data;
      return { id, why, name: own.name, link_adds: changesFrom(own, filled(own, data)) };
    });
    const question = matches.length
      ? 'This may already be on your list. Link it, save it separately or skip it.'
      : variants.get(name)!.size > 1
        ? 'The same name is recorded more than one way. These may be the same garment or different variants.'
        : decided.has(name)
          ? 'You have already decided on a record with this name.'
          : null;
    rows.push({ key, sources: row.sources, detail: row.detail, question: question ?? row.question ?? null, matches, decision: question ? 'defer' : row.decision, item: row.item });
    evidence.set(key, keys);
  };

  for (const [key, { wish, sources }] of wishes) {
    if (imported.has(key)) {
      reviewed++;
      continue;
    }
    const url = link(wish.url);
    const item = { name: short(wish.name, 200) ?? url!.slice(0, 200), brand: short(wish.brand, 200), url, size_hint: short(wish.size_hint, 80), note: short(wish.note, 2000), wanted: true, owned: null, liked: false };
    propose(key, [key], { sources, detail: 'On a wishlist', item, decision: 'create' });
  }

  const garments = new Map<string, Experience[]>();
  for (const e of history) {
    if (isDecided(e)) reviewed++;
    else garments.set(variantOf(e), [...(garments.get(variantOf(e)) ?? []), e]);
  }
  for (const tries of garments.values()) {
    const [first] = tries;
    const verdicts = [...new Set(tries.map((t) => t.verdict).filter(Boolean))];
    // Only this variant's own records can say it was liked.
    const liked = verdicts.some((v) => fold(v) === 'liked');
    const conflict = liked && verdicts.some((v) => against.includes(fold(v)));
    const item = {
      name: first.name, brand: fold(first.brand) === 'unknown brand' ? null : first.brand || null,
      category: ['tops', 'pants', 'shorts', 'shoes', 'other'].includes(first.category!) ? first.category! : null,
      url: first.url || null, retailer_ids: (first.sku ? { sku: first.sku } : {}) as Record<string, string>, size_hint: first.size || null, wanted: false, owned: null, liked,
    };
    const detail = [first.size && 'Size ' + first.size, first.color && 'Color ' + first.color, first.sku && 'SKU ' + first.sku, verdicts.length && 'Recorded: ' + verdicts.join(', ')].filter(Boolean).join('; ');
    const keys = tries.flatMap((t) => t.keys);
    propose(hash(['garment', ...keys.toSorted()]), keys, {
      sources: [...new Set(tries.flatMap((t) => t.sources))], detail, item,
      // Having tried something says nothing about owning it, so only an explicit like is proposed.
      decision: liked && !conflict ? 'create' : 'defer',
      question: conflict
        ? 'The records disagree about this one. Decide what to keep.'
        : liked ? 'Do you still own this? Set owned to true or false if you know.' : 'Is this worth keeping? Choose create to add it, or skip.',
    });
  }

  const plan: Plan = {
    plan: newId('plan'),
    snapshot: hash([base?.text, cached?.text, notes, tryons.map((r) => [r.id, r.updated]), checks.map((r) => [r.id, r.updated]), items.map((d) => [d.id, d.revision]), [...imported].sort()]),
    created_at: core.iso(),
    sources: [
      { name: 'fit.json', state: base ? 'found' : 'missing', entries: (base?.data.items?.filter((r) => isFitRow(r)).length ?? 0) + (base?.data.wishlist?.length ?? 0) },
      {
        name: where.label,
        state: cached
          ? notes === null ? 'saved reading only, the notes were not found' : notes === cached.data.hash ? 'matches the notes' : 'older than the notes'
          : notes === null ? 'missing' : 'notes found but never read, so they are not part of this review',
        entries: cached ? cached.data.items.length + cached.data.wishlist.length : 0,
      },
      { name: 'saved try-ons', state: 'found', entries: tryons.filter((r) => Array.isArray(r.data) && isFitRow(r.data)).length },
      { name: 'saved fit checks', state: 'found', entries: checks.filter((r) => r.data?.item).length },
    ],
    reviewed_before: reviewed,
    rows,
  };
  return { plan, evidence };
}

/** Copy the database and the clothing files, and nothing else. Links are left where they are. */
export function backup(core: Core, store: StudioStore, where: Where): string {
  const name = core.iso().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 6);
  const target = join(where.dir, 'backups', name);
  mkdirSync(join(target, 'notes'), { recursive: true, mode: 0o700 });
  store.db.prepare('VACUUM INTO ?').run(join(target, 'studio.db'));
  const copy = (from: string, to: string) => {
    if (present(from)?.isFile()) copyFileSync(from, to);
  };
  for (const file of ['fit.json', 'notes-profile.json']) copy(join(where.dir, file), join(target, file));
  // Only the note files the studio reads. Never folders, so a backup cannot contain itself.
  for (const file of existsSync(where.notesDir) ? readdirSync(where.notesDir) : []) {
    if (/\.(md|txt)$/i.test(file) && !file.startsWith('.')) copy(join(where.notesDir, file), join(target, 'notes', file));
  }
  return name;
}

export interface Outcome {
  created: number;
  linked: number;
  skipped: number;
  unresolved: number;
  backup: string;
  replayed: boolean;
}

const itemSchema = operations.find((o) => o.name === 'create_item')!.input;

export async function applyPlan(core: Core, store: StudioStore, where: Where, reviewed: Plan): Promise<Outcome> {
  const invalid = (message: string) => new ServiceError(400, 'invalid_input', message);
  if (!reviewed || typeof reviewed.plan !== 'string' || !Array.isArray(reviewed.rows)) throw invalid('This is not a review file');
  if (!reviewed.rows.every(isObject)) throw invalid('This is not a review file');
  // Only the same decisions count as the same approval.
  const approved = hash(canonical([reviewed.snapshot, reviewed.rows.map((r) => [r.key, r.decision, r.target ?? null, r.item]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1))]));
  const done = core.ready ? core.meta<Omit<Outcome, 'replayed'> & { approved: string }>('review.' + reviewed.plan) : undefined;
  if (done) {
    const { approved: before, ...outcome } = done;
    if (before !== approved) throw new ServiceError(409, 'plan_already_applied', 'This review was already applied with different decisions. Nothing was changed. Make a new one.');
    return { ...outcome, replayed: true };
  }

  const current = async () => {
    const { plan, evidence } = await buildPlan(core, store, where);
    if (plan.snapshot !== reviewed.snapshot) throw new ServiceError(412, 'sources_changed', 'Your records changed since this review was made. Nothing was applied. Make a new one.');
    return evidence;
  };
  const known = await current();
  const chosen = new Map<string, PlanRow>();
  for (const row of reviewed.rows) {
    if (!known.has(row?.key) || chosen.has(row.key)) throw invalid('The file has a row that is not part of this review');
    if (!decisions.includes(row.decision)) throw invalid(`Row ${row.key}: decision must be one of ${decisions.join(', ')}`);
    chosen.set(row.key, row);
  }
  const saved = backup(core, store, where);
  core.install();
  const call: Call = { client: 'owner-review', source: 'studio' };

  // The write lock is held from here, so records cannot move between this check and the save.
  store.db.exec('BEGIN IMMEDIATE');
  try {
    await current();
    const counts = { created: 0, linked: 0, skipped: 0, unresolved: 0 };
    for (const key of known.keys()) {
      const row = chosen.get(key);
      if (!row || row.decision === 'defer') {
        counts.unresolved++;
        continue;
      }
      let id: string | null = null;
      if (row.decision === 'skip') counts.skipped++;
      else {
        try {
          const data = toItem(check(row.item, itemSchema) as Row);
          if (row.decision === 'link') {
            id = merge(core, call, row.target, data);
            counts.linked++;
          } else {
            const doc = core.create('item', newId('item'), data);
            core.activity('item', doc.id, 'import', call, changes(toItem({}) as unknown as Row, data as unknown as Row), null, 1);
            id = doc.id;
            counts.created++;
          }
        } catch (error) {
          // Say which row of a hand-edited file is wrong.
          if (error instanceof ServiceError) error.message = `Row ${key}: ${error.message}`;
          throw error;
        }
      }
      // Skips are remembered too, so a declined record is not offered again.
      for (const source of known.get(key)!) if (!core.doc('import', source)) core.create('import', source, { plan: reviewed.plan, decision: row.decision, item: id });
    }
    const outcome = { ...counts, backup: saved };
    core.setMeta('review.' + reviewed.plan, { ...outcome, approved });
    if (!core.meta('cutover.list')) core.setMeta('cutover.list', { from: 'review', at: core.iso() });
    store.db.exec('COMMIT');
    return { ...outcome, replayed: false };
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
}

/** What linking would save: only what the existing item leaves empty. Flags it already answers stay. */
function filled(own: Item, from: Item): Item {
  const after: Item = { ...own };
  for (const key of ['brand', 'category', 'url', 'size_hint', 'note'] as const) after[key] ??= from[key];
  for (const key of ['options', 'retailer_ids'] as const) if (!Object.keys(own[key]).length) after[key] = from[key];
  // wanted and liked are always answered, yes or no, so linking never turns one on.
  after.owned ??= from.owned;
  return after;
}

const changesFrom = (before: Item, after: Item): Row =>
  Object.fromEntries(Object.keys(changes(before as unknown as Row, after as unknown as Row)).map((k) => [k, after[k as keyof Item]]));

function merge(core: Core, call: Call, target: unknown, from: Item): string {
  if (typeof target !== 'string') throw new ServiceError(400, 'invalid_input', 'A "link" row needs a target item id');
  const doc = core.require<Item>('item', target);
  const after = filled(doc.data, from);
  const diff = changes(doc.data as unknown as Row, after as unknown as Row);
  if (Object.keys(diff).length) {
    // A filled link or option changes what a watch was made for.
    if (diff.url || diff.options) stopWatches(core, call, doc.id, 'item_changed');
    const next = core.save('item', { ...doc, data: after });
    core.activity('item', doc.id, 'import', call, diff, doc.revision, next.revision);
  }
  return doc.id;
}
