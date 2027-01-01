// Brings the clothing records a studio already has onto the shared list, after the
// person has looked them over. Building a plan only reads. Applying one checks that
// nothing moved, backs up the private folder and saves every decision together.
// Sizing and fit advice keep using the original files.
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isFitRow, type FitCheckRecord, type FitHistoryRow, type NotesProfile, type ProfileData, type WishlistItem } from '../../shared/types.js';
import { notesHash } from '../notes.js';
import type { StudioStore } from '../store.js';
import { type Call, changes, type Core, newId, type Row } from './core.js';
import { type Item, listingUrl, lookalikes, toItem } from './items.js';
import { operations } from './operations.js';
import { check, fold, ServiceError } from './schema.js';

export const decisions = ['create', 'link', 'skip', 'defer'] as const;

export interface PlanRow {
  /** The same record gets the same key every time, so it is only decided once. */
  key: string;
  sources: string[];
  /** What the sources say. For reading only. */
  detail: string;
  question: string | null;
  matches: Array<{ id: string; name: string; why: string }>;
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

function readJson<T>(dir: string, name: string): { text: string; data: T } | null {
  const file = join(dir, name);
  if (!existsSync(file)) return null;
  // A damaged file must never look like an empty wardrobe.
  const damaged = new ServiceError(409, 'source_unreadable', `${name} could not be read. Nothing was changed.`);
  try {
    const text = readFileSync(file, 'utf8');
    const data = JSON.parse(text) as T;
    if (!data || typeof data !== 'object') throw damaged;
    return { text, data };
  } catch {
    throw damaged;
  }
}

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

interface Experience {
  source: string;
  brand: string;
  name: string;
  category?: string;
  size: string;
  verdict: string;
}

/** Read every source and propose one row per wish and per garment in the history. */
export async function buildPlan(core: Core, store: StudioStore, where: Where): Promise<Plan> {
  const base = readJson<Partial<ProfileData>>(where.dir, 'fit.json');
  const cached = readJson<NotesProfile>(where.dir, 'notes-profile.json');
  if (cached && !(Array.isArray(cached.data.items) && Array.isArray(cached.data.wishlist))) {
    throw new ServiceError(409, 'source_unreadable', 'notes-profile.json could not be read. Nothing was changed.');
  }
  const notes = await notesHash(where.notesDir);
  const tryons = store.list<FitHistoryRow>('tryons');
  const checks = store.list<FitCheckRecord>('fitchecks');
  const items = core.ready ? core.docs<Item>('item') : [];
  const imported = new Set(core.ready ? core.docs('import').map((d) => d.id) : []);

  const rows: PlanRow[] = [];
  let reviewed = 0;
  const names = new Set<string>();
  const add = (key: string, row: Pick<PlanRow, 'sources' | 'detail' | 'item'> & { decision: PlanRow['decision']; question?: string }) => {
    const identity = fold(`${row.item.brand ?? ''} ${row.item.name}`);
    const again = names.has(identity);
    names.add(identity);
    if (imported.has(key)) {
      reviewed++;
      return;
    }
    const matches = (core.ready ? lookalikes(core, toItem(row.item as Row)) : []).map(({ id, why }) => ({ id, why, name: core.require<Item>('item', id).data.name }));
    const question = matches.length
      ? 'This may already be on your list. Link it, save it separately or skip it.'
      : again
        ? 'Another entry has the same name. It may be the same garment or a different variant.'
        : (row.question ?? null);
    rows.push({ key, sources: row.sources, detail: row.detail, question, matches, decision: matches.length || again ? 'defer' : row.decision, item: row.item });
  };

  // Wishes first. Identical copies from two files are one wish, not two.
  const wishes = new Map<string, { wish: WishlistItem; sources: string[] }>();
  for (const [source, list] of [['fit.json', base?.data.wishlist], [where.label, cached?.data.wishlist]] as const) {
    for (const wish of list || []) {
      if (!short(wish.name, 200) && !link(wish.url)) continue;
      const key = hash(['wish', ...[wish.brand, wish.name, wish.url, wish.size_hint, wish.note].map((v) => String(v ?? '').trim())]);
      const entry = wishes.get(key) ?? { wish, sources: [] };
      if (!entry.sources.includes(source)) entry.sources.push(source);
      wishes.set(key, entry);
    }
  }
  for (const [key, { wish, sources }] of wishes) {
    const url = link(wish.url);
    const item = { name: short(wish.name, 200) ?? url!.slice(0, 200), brand: short(wish.brand, 200), url, size_hint: short(wish.size_hint, 80), note: short(wish.note, 2000), wanted: true, owned: null, liked: false };
    add(key, { sources, detail: 'On a wishlist', item, decision: 'create' });
  }

  const history: Experience[] = [];
  const tuple = (source: string, row: FitHistoryRow) => {
    if (Array.isArray(row) && isFitRow(row)) history.push({ source, brand: String(row[1] ?? ''), name: String(row[2] ?? ''), category: categoryOf(row[0]), size: String(row[3] ?? ''), verdict: String(row[4] ?? '') });
  };
  for (const row of base?.data.items || []) tuple('fit.json', row);
  for (const i of cached?.data.items || []) history.push({ source: where.label, brand: i.brand, name: i.name, category: i.category, size: i.size, verdict: i.verdict });
  for (const { data } of tryons) tuple('saved try-ons', data);
  for (const { data } of checks) {
    if (data?.item) history.push({ source: 'saved fit checks', brand: data.item.brand, name: data.item.name, category: categoryOf(data.item.id), size: data.item.size, verdict: data.result?.verdict });
  }

  const garments = new Map<string, Experience[]>();
  for (const entry of history) {
    if (!short(entry.name, 200)) continue;
    const key = hash(['garment', fold(entry.brand), fold(entry.name)]);
    garments.set(key, [...(garments.get(key) ?? []), entry]);
  }
  for (const [key, tries] of garments) {
    const [first] = tries;
    const liked = tries.some((t) => fold(t.verdict) === 'liked');
    const sizes = [...new Set(tries.map((t) => short(t.size, 80)).filter((s): s is string => Boolean(s) && fold(s) !== 'unknown'))];
    const item = {
      name: short(first.name, 200)!, brand: fold(first.brand) === 'unknown brand' ? null : short(first.brand, 200),
      category: ['tops', 'pants', 'shorts', 'shoes', 'other'].includes(first.category!) ? first.category! : null,
      size_hint: sizes.length === 1 ? sizes[0] : null, wanted: false, owned: null, liked,
    };
    const detail = [...new Set(tries.map((t) => [t.size, t.verdict].filter(Boolean).join(' ')).filter(Boolean))].join('; ');
    add(key, {
      sources: [...new Set(tries.map((t) => t.source))], detail, item,
      // Having tried something says nothing about owning it, so only an explicit like is proposed.
      decision: liked ? 'create' : 'defer',
      question: liked ? 'Do you still own this? Set owned to true or false if you know.' : 'Is this worth keeping? Choose create to add it, or skip.',
    });
  }

  return {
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
}

/** Copy the database and private files. Model logins and earlier backups are left out. */
function backup(core: Core, store: StudioStore, where: Where): string {
  const name = core.iso().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 6);
  const target = join(where.dir, 'backups', name);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  store.db.prepare('VACUUM INTO ?').run(join(target, 'studio.db'));
  for (const entry of readdirSync(where.dir)) {
    const path = join(where.dir, entry);
    if (!entry.startsWith('studio.db') && statSync(path).isFile()) copyFileSync(path, join(target, entry));
  }
  if (existsSync(where.notesDir)) cpSync(where.notesDir, join(target, 'notes'), { recursive: true, dereference: true });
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
  const done = core.ready ? core.meta<Omit<Outcome, 'replayed'>>('review.' + reviewed.plan) : undefined;
  if (done) return { ...done, replayed: true };

  const current = async (): Promise<Map<string, PlanRow>> => {
    const now = await buildPlan(core, store, where);
    if (now.snapshot !== reviewed.snapshot) throw new ServiceError(412, 'sources_changed', 'Your records changed since this review was made. Nothing was applied. Make a new one.');
    return new Map(now.rows.map((r) => [r.key, r]));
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
      core.create('import', key, { plan: reviewed.plan, decision: row.decision, item: id });
    }
    const outcome = { ...counts, backup: saved };
    core.setMeta('review.' + reviewed.plan, outcome);
    if (!core.meta('cutover.list')) core.setMeta('cutover.list', { from: 'review', at: core.iso() });
    store.db.exec('COMMIT');
    return { ...outcome, replayed: false };
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
}

/** Linking only fills what the existing item leaves open. It never overwrites. */
function merge(core: Core, call: Call, target: unknown, from: Item): string {
  if (typeof target !== 'string') throw new ServiceError(400, 'invalid_input', 'A "link" row needs a target item id');
  const doc = core.require<Item>('item', target);
  const after: Item = { ...doc.data };
  for (const key of ['brand', 'category', 'url', 'size_hint', 'note'] as const) after[key] ??= from[key];
  after.owned ??= from.owned;
  after.wanted ||= from.wanted;
  after.liked ||= from.liked;
  const diff = changes(doc.data as unknown as Row, after as unknown as Row);
  if (Object.keys(diff).length) {
    const next = core.save('item', { ...doc, data: after });
    core.activity('item', doc.id, 'import', call, diff, doc.revision, next.revision);
  }
  return doc.id;
}
