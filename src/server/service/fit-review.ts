// Moves a studio's sizing records into the database after the owner has looked
// them over. Planning only reads. Applying checks nothing moved, backs up the
// private folder and saves everything together.
import { normalizeKey } from '../../shared/html.js';
import { suggestFor } from '../../shared/sizing.js';
import { isFitRow, type FitCheckRecord, type FitHistoryRow, type NotesProfile, type ProfileData, type SavedLook, type StoredProduct, type StoredRefs } from '../../shared/types.js';
import { mergeProfile, notesHash, usableProfile } from '../notes.js';
import type { StudioStore } from '../store.js';
import { listStarted } from './access.js';
import { canonical, type Core } from './core.js';
import { installFit, nativeFit, type Proposal } from './fit.js';
import { backup, baseShape, isObject, isTuple, notesShape, readJson, type Where } from './review.js';
import { ServiceError } from './schema.js';

export interface Difference {
  listing: string;
  now: string;
  after: string;
}
export interface FitPlan {
  snapshot: string;
  created_at: string;
  sources: Array<{ name: string; state: string; entries: number }>;
  /** Disagreements and gaps to settle before approving. */
  questions: string[];
  /** Size suggestions on checked pages that would change. */
  differences: Difference[];
  proposed: Proposal;
  approved: boolean;
}

const invalid = (message: string) => new ServiceError(400, 'invalid_input', message);

/** The studio leaves notes out when they are turned off, so the move does too. */
export type FitWhere = Where & { notesOff?: boolean };

async function gather(core: Core, store: StudioStore, where: FitWhere) {
  const base = readJson<Partial<ProfileData>>(where.dir, 'fit.json', baseShape);
  const cached = where.notesOff ? null : readJson<NotesProfile>(where.dir, 'notes-profile.json', notesShape);
  const notes = where.notesOff ? undefined : await notesHash(where.notesDir);
  const settings = store.list<StoredRefs>('settings');
  const tryons = store.list<FitHistoryRow>('tryons');
  const checks = store.list<FitCheckRecord>('fitchecks');
  const snapshot = core.digest(canonical([base?.text ?? null, cached?.text ?? null, notes, settings, tryons, checks]));
  const unreadable = Boolean(cached && !usableProfile(cached.data));
  return { unreadable, base: base?.data, cached: unreadable ? undefined : cached?.data, notes, settings, tryons, checks, snapshot };
}
type Evidence = Awaited<ReturnType<typeof gather>>;

/** What the studio serves today, which is what moves unless the owner edits it. */
function current({ base, cached }: Evidence, label: string): Proposal {
  const merged = cached ? mergeProfile(base ?? {}, cached, label) : { ...base };
  const { wishlist, notesTimestamp, status, notesEnabled, notesPending, notesLabel, wishlistFromList, ...rest } = merged as Partial<ProfileData>;
  return {
    ...rest,
    items: rest.items ?? [],
    baseCount: base?.items?.length ?? 0,
    context: cached ? { build_notes: cached.build_notes, guardrails: cached.guardrails, style: cached.style } : {},
  };
}

function suggestions(evidence: Evidence, store: StudioStore, profile: Proposal): Map<string, string> {
  const refs = evidence.settings.find((r) => r.id === 'measurements')?.data ?? {};
  const items = [...(profile.items ?? []), ...evidence.tryons.map((r) => r.data)];
  return new Map(store.list<StoredProduct>('products').map(({ data: product }) => {
    const r = suggestFor(product, product.shape ?? 2, { items, baseline: profile.baseline ?? [], sizes: profile.sizes, brand_rules: profile.brand_rules }, refs, evidence.checks.map((c) => c.data));
    return [product.name || product.url, r.size ? `${r.size} (${r.method}, ${r.confidence})` : 'no suggestion'];
  }));
}

function differences(evidence: Evidence, store: StudioStore, label: string, proposed: Proposal): Difference[] {
  const now = suggestions(evidence, store, current(evidence, label));
  const after = suggestions(evidence, store, proposed);
  return [...now].filter(([listing, value]) => after.get(listing) !== value).map(([listing, value]) => ({ listing, now: value, after: after.get(listing)! }));
}

function questions(evidence: Evidence, store: StudioStore, proposed: Proposal): string[] {
  const { base, cached } = evidence;
  const out: string[] = [];
  const categories = ['tops', 'pants', 'shorts', 'shoes'] as const;
  categories.forEach((category) => {
    const inFile = base?.sizes?.[category] || (category === 'shorts' ? '' : base?.baseline?.[['tops', 'pants', 'shoes'].indexOf(category)]);
    const inNotes = cached?.sizes[category];
    if (inFile && inNotes && normalizeKey(inFile) !== normalizeKey(inNotes)) out.push(`Usual ${category}: fit.json says ${inFile}, your notes say ${inNotes}. The studio uses ${inNotes}.`);
  });
  const identity = (brand: string, name: string) => normalizeKey(brand) + '|' + normalizeKey(name);
  for (const note of cached?.items ?? []) {
    const kept = (base?.items ?? []).filter(isFitRow).find((r) => identity(r[1], r[2]) === identity(note.brand, note.name));
    if (kept && (normalizeKey(kept[3]) !== normalizeKey(note.size) || normalizeKey(kept[4]) !== normalizeKey(note.verdict))) {
      out.push(`${note.brand} ${note.name}: your notes say size ${note.size || 'unknown'}, ${note.verdict}, but only the fit.json row (size ${kept[3]}, ${kept[4]}) is used. Add a row to keep both.`);
    }
  }
  (proposed.items ?? []).forEach((r, i) => {
    if (isFitRow(r) && /unconfirmed|returned/i.test(r[4])) out.push(`Row ${i}, ${r[1]} ${r[2]}: "${r[4]}" does not say how it fit. Correct it, or keep it as it is.`);
  });
  const rules = new Set<string>();
  for (const rule of proposed.brand_rules ?? []) {
    const key = identity(rule.brand, rule.category);
    if (rules.has(key)) out.push(`${rule.brand} ${rule.category} has more than one rule. Keep one.`);
    rules.add(key);
  }
  // Saved looks keep pointing by brand and name, or by try-on.
  const ids = new Set(evidence.tryons.map((r) => r.id));
  for (const { data: look } of store.list<SavedLook>('looks')) {
    for (const piece of look.look ?? []) {
      const byName = piece.notesRef && !(proposed.items ?? []).some((r) => isFitRow(r) && r[1] === piece.notesRef![0] && r[2] === piece.notesRef![1]);
      if (byName || (piece.tryonRef && !ids.has(piece.tryonRef))) out.push(`A saved look refers to a fit record that no longer exists: ${byName ? piece.notesRef!.join(' ') : 'a deleted try-on'}.`);
    }
  }
  return [...new Set(out)];
}

function ready(core: Core): void {
  if (!listStarted(core)) throw new ServiceError(409, 'not_started', 'Start the shared list first: review older records with list-review.js, or save a first piece in the studio');
}

export async function planFit(core: Core, store: StudioStore, where: FitWhere): Promise<FitPlan> {
  ready(core);
  const evidence = await gather(core, store, where);
  const { base, cached, notes } = evidence;
  const proposed = current(evidence, where.label);
  const notesState = where.notesOff ? 'turned off, so nothing from the notes moves' : evidence.unreadable ? 'in a form the studio does not show, so nothing from it moves' : !cached ? (notes ? 'not read yet, so nothing from the notes moves' : 'missing') : !notes ? 'cached only: the note files are gone' : cached.hash === notes ? 'matches the note files' : 'older than the note files';
  return {
    snapshot: evidence.snapshot,
    created_at: core.iso(),
    sources: [
      { name: 'fit.json', state: base ? 'present' : 'missing', entries: base?.items?.length ?? 0 },
      { name: 'notes-profile.json', state: notesState, entries: cached?.items.length ?? 0 },
      { name: 'measurements', state: evidence.settings.some((r) => r.id === 'measurements') ? 'present' : 'none', entries: 0 },
      { name: 'try-ons', state: 'saved in the studio', entries: evidence.tryons.filter((r) => isFitRow(r.data)).length },
      { name: 'fit checks', state: 'saved in the studio', entries: evidence.checks.length },
    ],
    questions: questions(evidence, store, proposed),
    differences: [],
    proposed,
    approved: false,
  };
}

const strings = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'));

function validate(proposed: Proposal, original: Proposal): void {
  if (!isObject(proposed) || !Array.isArray(proposed.items)) throw invalid('proposed.items must be a list');
  if (!proposed.items.every(isTuple)) throw invalid('Each proposed item is a row, or [] to leave it out');
  const before = original.items ?? [];
  if (proposed.items.length < before.length) throw invalid('Keep every row in place. Use [] to leave one out.');
  before.forEach((row, i) => {
    const next = proposed.items![i];
    if (isFitRow(row) && isFitRow(next) && (row[1] !== next[1] || row[2] !== next[2])) throw invalid(`Row ${i} became a different garment. Saved looks point at rows by position.`);
  });
  if (!strings(proposed.baseline) || !strings(proposed.notes) || (proposed.sizes !== undefined && !(isObject(proposed.sizes) && Object.values(proposed.sizes).every((x) => typeof x === 'string')))) {
    throw invalid('Sizes and notes must be text');
  }
  const rule = (r: unknown) => isObject(r) && ['brand', 'category', 'rule', 'confidence', 'size'].every((k) => typeof r[k] === 'string') && ['tops', 'pants', 'shorts', 'shoes', 'other'].includes(r.category as string) && ['low', 'medium', 'high'].includes(r.confidence as string);
  if (proposed.brand_rules !== undefined && !(Array.isArray(proposed.brand_rules) && proposed.brand_rules.every(rule))) throw invalid('Each brand rule needs brand, category, rule, confidence and size');
}

export type Applied = { replayed: true } | { replayed: false; backup: string; observations: number; rules: number };

export async function applyFit(core: Core, store: StudioStore, where: FitWhere, plan: FitPlan): Promise<Applied | { review: Difference[] }> {
  ready(core);
  if (nativeFit(core)) return { replayed: true };
  if (!plan || typeof plan.snapshot !== 'string' || !isObject(plan.proposed)) throw invalid('This is not a review file');
  const evidence = await gather(core, store, where);
  if (evidence.snapshot !== plan.snapshot) throw new ServiceError(409, 'sources_changed', 'The records changed since the plan was made. Nothing was changed. Plan again.');
  validate(plan.proposed, current(evidence, where.label));
  if (plan.approved !== true) throw new ServiceError(409, 'not_approved', 'Set "approved" to true after reviewing. Nothing was changed.');
  // The owner approves what the edits do to suggestions, not only the edits.
  const changed = differences(evidence, store, where.label, plan.proposed);
  if (JSON.stringify(changed) !== JSON.stringify(plan.differences ?? [])) return { review: changed };
  const saved = backup(core, store, where);
  return core.transaction(() => {
    if (nativeFit(core)) return { replayed: true as const };
    const now = [store.list('settings'), store.list('tryons'), store.list('fitchecks')];
    if (JSON.stringify(now) !== JSON.stringify([evidence.settings, evidence.tryons, evidence.checks])) throw new ServiceError(409, 'sources_changed', 'The records changed while applying. Nothing was changed.');
    const counts = installFit(core, plan.proposed);
    core.setMeta('cutover.fit', { at: core.iso(), snapshot: plan.snapshot, backup: saved });
    return { replayed: false as const, backup: saved, ...counts };
  });
}
