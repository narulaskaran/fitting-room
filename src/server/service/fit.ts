// Native fit records. Once the owner has reviewed and moved them, the studio,
// its size suggestions and agents all read this one set. Before that, nothing
// here is offered and the original files stay in charge.
import { normalizeKey } from '../../shared/html.js';
import { suggestFor } from '../../shared/sizing.js';
import type { BrandRule, FitCheckRecord, FitHistoryRow, NotesProfile, ProfileData, StoredProduct, StoredRefs } from '../../shared/types.js';
import { type Call, type Core, newId, type Row } from './core.js';
import { categories, type Item, listingUrl } from './items.js';
import { flag, object, optional, ServiceError, text, whole } from './schema.js';
import type { Operation } from './operations.js';

export const nativeFit = (core: Core): boolean => core.ready && core.meta<boolean>('nativeFit') === true;

// ---------- The studio's own records ----------

export const records = <T = unknown>(core: Core, collection: string): Array<{ id: string; data: T; updated: number }> =>
  core.all('SELECT id,data,updated FROM records WHERE collection=? ORDER BY rowid', collection).map((r) => ({ id: r.id as string, data: JSON.parse(r.data as string) as T, updated: r.updated as number }));
/** One of the studio's own settings, such as measurements or the body shape. */
export const setting = <T>(core: Core, id: string): T | undefined => records<T>(core, 'settings').find((r) => r.id === id)?.data;
const refsOf = (core: Core): StoredRefs => setting<StoredRefs>(core, 'measurements') ?? {};
export const saveSetting = (core: Core, id: string, data: unknown): void => saveRecord(core, 'settings', id, data);
function saveRecord(core: Core, collection: string, id: string, data: unknown): void {
  core.run(
    'INSERT INTO records VALUES (?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data,updated=max(records.updated+1,excluded.updated)',
    collection, id, JSON.stringify(data), core.now(),
  );
}

// ---------- Observations ----------

/** One experience with a garment. `row` is the shape the studio reads, kept whole so nothing is lost. */
export interface Observation {
  row: FitHistoryRow;
  category: string;
  /** Only words written for agents are shown to them. Imported and model-written notes are not. */
  note_shared: boolean;
  origin: 'imported' | 'studio' | 'agent';
  item_id?: string;
  date?: string;
}
export interface Rule extends BrandRule {
  active: boolean;
}
type Sizes = NonNullable<ProfileData['sizes']>;

const categoryOfShape = (shape: number): string => (shape < 4 ? 'tops' : shape < 7 ? 'pants' : shape === 7 ? 'shorts' : shape < 12 ? 'shoes' : 'other');
const shapeOf: Record<string, number> = { tops: 0, pants: 4, shorts: 7, shoes: 8, other: 12 };
const isRow = (v: unknown): v is FitHistoryRow => Array.isArray(v) && (v.length === 0 || (typeof v[0] === 'number' && v.length >= 5 && v.slice(1, 5).every((x) => typeof x === 'string')));

/**
 * Keeps one record for each try-on the studio saves, so agents see it and can
 * correct it. The studio still reads the try-on itself, so it is counted once.
 */
export function linkTryon(core: Core, tryon: string, data: unknown): void {
  if (!isRow(data)) return;
  const [doc] = core.docs<Observation>('fit', tryon);
  if (!doc) {
    if (data.length) core.create<Observation>('fit', newId('fit'), { row: data, category: categoryOfShape(data[0]), note_shared: false, origin: 'studio' }, tryon);
    return;
  }
  if (JSON.stringify(doc.data.row) === JSON.stringify(data)) return;
  core.create('history', newId('prior'), doc.data, doc.id);
  doc.data = { ...doc.data, row: data, category: data.length ? categoryOfShape(data[0]) : doc.data.category, note_shared: false };
  core.save('fit', doc);
}

/** Records the studio has no try-on of its own for, in the order saved looks refer to them. */
const historyRows = (core: Core): FitHistoryRow[] => core.all("SELECT data FROM svc_docs WHERE kind='fit' AND parent IS NULL ORDER BY seq").map((r) => (JSON.parse(r.data as string) as Observation).row);

const usual = (core: Core): Sizes => core.require<Sizes>('sizing', 'default').data;

export function projectFit(core: Core): ProfileData {
  const sizes = usual(core);
  const baseline = [sizes.tops, sizes.pants, sizes.shoes];
  return {
    ...core.meta<Partial<ProfileData>>('fitBase'),
    items: historyRows(core),
    sizes,
    // Without any usual size the studio keeps its own placeholders.
    ...(baseline.some(Boolean) ? { baseline: baseline.map((s) => s || 'Unknown') } : {}),
    brand_rules: core.docs<Rule>('rule').filter((d) => d.data.active).map(({ data: { active, ...rule } }) => rule),
  } as ProfileData;
}

/** What a model may be told, from the same approved records as the suggestions. */
export function contextOf(core: Core): NotesProfile {
  const profile = projectFit(core);
  const own = core.meta<Partial<NotesProfile>>('fitContext') ?? {};
  const items = core.docs<Observation>('fit').flatMap(({ data }) => {
    const row = data.row;
    return row.length ? [{ brand: row[1], name: row[2], category: data.category as never, shape: '', size: row[3], verdict: row[4] as never, note: row[5] ?? '' }] : [];
  });
  return { ...(own as NotesProfile), sizes: profile.sizes as NotesProfile['sizes'], brand_rules: profile.brand_rules ?? [], items, wishlist: [] };
}

// ---------- Moving in ----------

export type Proposal = Partial<ProfileData> & { context?: { build_notes?: string[]; guardrails?: string[]; style?: unknown } };

export function installFit(core: Core, proposal: Proposal): { observations: number; rules: number } {
  if (nativeFit(core)) throw new ServiceError(409, 'already_started', 'Sizing already moved');
  const { items = [], brand_rules = [], sizes, baseline = [], context = {}, wishlist, notesTimestamp, status, ...rest } = proposal;
  core.create<Sizes>('sizing', 'default', {
    tops: sizes?.tops || baseline[0] || '', pants: sizes?.pants || baseline[1] || '', shorts: sizes?.shorts || '', shoes: sizes?.shoes || baseline[2] || '',
  });
  core.setMeta('fitBase', { ...rest, baseCount: rest.baseCount ?? items.length });
  core.setMeta('fitContext', context);
  for (const rule of brand_rules) core.create<Rule>('rule', newId('rule'), { ...rule, active: true });
  for (const row of items) {
    core.create<Observation>('fit', newId('fit'), { row, category: row.length ? categoryOfShape(row[0]) : 'other', note_shared: false, origin: 'imported' });
  }
  for (const tryon of records(core, 'tryons')) linkTryon(core, tryon.id, tryon.data);
  core.setMeta('nativeFit', true);
  return { observations: items.filter((r) => r.length).length, rules: brand_rules.length };
}

// ---------- Commands ----------

const label = text('Label', 200, { minLength: 1 });
const recordId = text('Identifier returned by an earlier call', 80, { minLength: 1 });
const category = { ...text('Kind of garment'), enum: categories };
const verdict = { ...text('How it actually fit'), enum: ['liked', 'mixed', 'disliked', 'unconfirmed'] };
const size = text('Size label as tried', 80, { minLength: 1 });
const paging = { limit: { ...whole('Results per page', 1, 100), default: 25 }, cursor: text('next_cursor from the previous page of the same query', 200) };
const observed = { brand: label, category, name: label, size, verdict, item_id: recordId, date: text('When it was tried, YYYY-MM-DD, if known', 10, { pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }), note: text('What the person said about the fit. Visible to connected agents.', 2000) };
const guidance = { brand: label, category, rule: text('When this applies and what to do', 1000, { minLength: 1 }), size: text('Single recommended size, or empty', 80), confidence: { ...text('How sure'), enum: ['low', 'medium', 'high'] }, active: flag('Use for suggestions') };
const usualSizes = { tops: size, pants: size, shorts: size, shoes: size, preference: { ...text('Preferred room'), enum: ['regular', 'fitted', 'relaxed'] } };
const receipt = ['id', 'revision', 'replayed'] as const;

const recordView = ({ id, revision, data }: { id: string; revision: number; data: Observation }): Row => {
  const [, brand, name, tried, how, note] = data.row as string[];
  return { id, revision, brand, name, category: data.category, size: tried, verdict: how, item_id: data.item_id, date: data.date, origin: data.origin, ...(data.note_shared ? { note } : {}) };
};
const ruleView = ({ id, revision, data }: { id: string; revision: number; data: Rule }): Row => ({ id, revision, ...data });

const matches = (view: Row, filters: Row): boolean => Object.entries(filters).every(([k, v]) => k === 'limit' || k === 'cursor' || normalizeKey(view[k]) === normalizeKey(v));

function checkDate(value: unknown): void {
  if (value === undefined) return;
  const at = Date.parse(value as string);
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== value) throw new ServiceError(400, 'invalid_input', 'date: use a real date, YYYY-MM-DD', { field: 'date' });
}

function record(core: Core, call: Call, args: Row): Row {
  return core.mutate('record_fit', call, args, () => {
    checkDate(args.date);
    if (args.item_id) core.require<Item>('item', args.item_id as string);
    const a = args as Record<string, string>;
    const row: FitHistoryRow = [shapeOf[a.category], a.brand, a.name, a.size, a.verdict, a.note ?? '', '#777777', '', 1, 'Solid', 'agent'];
    const doc = core.create<Observation>('fit', newId('fit'), { row, category: a.category, note_shared: true, origin: 'agent', ...(a.item_id ? { item_id: a.item_id } : {}), ...(a.date ? { date: a.date } : {}) });
    core.activity('fit', doc.id, 'record_fit', call, {}, null, 1);
    return { id: doc.id, revision: 1 };
  });
}

function correct(core: Core, call: Call, args: Row): Row {
  return core.mutate('correct_fit', call, args, () => {
    checkDate(args.date);
    if (args.item_id) core.require<Item>('item', args.item_id as string);
    const { id, ...a } = args as Record<string, string>;
    const doc = core.require<Observation>('fit', id);
    core.expect(call, doc);
    const data = doc.data;
    if (!data.row.length) throw new ServiceError(409, 'record_deleted', 'This record was deleted');
    // The superseded version stays in history and out of advice.
    core.create('history', newId('prior'), data, doc.id);
    const row = [...data.row] as unknown[];
    if (a.category && a.category !== data.category) row[0] = shapeOf[a.category];
    (['brand', 'name', 'size', 'verdict'] as const).forEach((k, i) => a[k] !== undefined && (row[i + 1] = a[k]));
    if (a.note !== undefined) row[5] = a.note;
    doc.data = { ...data, row: row as FitHistoryRow, category: a.category ?? data.category, note_shared: a.note !== undefined || data.note_shared, ...(a.item_id ? { item_id: a.item_id } : {}), ...(a.date ? { date: a.date } : {}) };
    const parent = core.get('SELECT parent FROM svc_docs WHERE kind=? AND id=?', 'fit', id)?.parent as string | null;
    // A try-on the studio saved is corrected where the studio reads it.
    if (parent) saveRecord(core, 'tryons', parent, doc.data.row);
    const next = core.save('fit', doc);
    core.activity('fit', id, 'correct_fit', call, Object.fromEntries(Object.keys(a).map((k) => [k, true])), doc.revision, next.revision);
    return { id, revision: next.revision };
  });
}

/** One active default per brand and category, so advice never depends on which was read first. */
function onlyActive(core: Core, id: string, rule: Rule): void {
  if (!rule.active) return;
  const other = core.docs<Rule>('rule').find((d) => d.id !== id && d.data.active && d.data.category === rule.category && normalizeKey(d.data.brand) === normalizeKey(rule.brand));
  if (other) throw new ServiceError(409, 'duplicate_rule', 'An active rule already covers this brand and category', { rule_id: other.id });
}

function listingProduct(core: Core, url: string | null): StoredProduct | undefined {
  if (!url) return undefined;
  const same = (other: string) => {
    try {
      return listingUrl(other) === listingUrl(url);
    } catch {
      return other === url;
    }
  };
  return records<StoredProduct>(core, 'products').find((r) => same(r.id))?.data;
}

function suggest(core: Core, id: string): Row {
  const item = core.require<Item>('item', id).data;
  const product = listingProduct(core, item.url);
  if (!product) throw new ServiceError(409, 'missing_chart', 'Check this item’s listing in the studio first');
  const profile = projectFit(core);
  // The same history the studio reads: approved records, then its own try-ons.
  const items = [...profile.items, ...records<FitHistoryRow>(core, 'tryons').map((r) => r.data).filter(isRow)];
  const result = suggestFor(product, product.shape ?? shapeOf[item.category ?? 'tops'] ?? 0, { ...profile, items }, refsOf(core), records<FitCheckRecord>(core, 'fitchecks').map((r) => r.data));
  // Never the reasons: they can quote a body measurement.
  return { size: result.size, confidence: result.confidence, method: result.method, missing: result.missing, alternate: result.alternate };
}

export const fitOps: readonly Operation[] = [
  {
    name: 'get_sizing', method: 'GET', path: '/sizing', title: 'Usual sizes', description: 'Approved usual size labels and fit preference. No measurements.',
    input: object({}), returns: ['revision', ...Object.keys(usualSizes)],
    run: (core) => ({ ...usual(core), revision: core.require('sizing', 'default').revision, preference: refsOf(core).pref ?? 'regular' }),
  },
  {
    name: 'update_sizing', method: 'PATCH', path: '/sizing', title: 'Update usual sizes', description: 'Set usual labels or fit preference the person confirmed.', write: true, revision: true,
    input: object(usualSizes), returns: receipt,
    run: (core, call, args) => core.mutate('update_sizing', call, args, () => {
      const doc = core.require<Sizes>('sizing', 'default');
      core.expect(call, doc);
      const { preference, ...labels } = args as Record<string, string>;
      if (preference) saveRecord(core, 'settings', 'measurements', { ...refsOf(core), pref: preference });
      Object.assign(doc.data, labels);
      const next = core.save('sizing', doc);
      core.activity('sizing', 'default', 'update_sizing', call, Object.fromEntries(Object.keys(args).map((k) => [k, true])), doc.revision, next.revision);
      return { id: doc.id, revision: next.revision };
    }),
  },
  {
    name: 'search_fits', method: 'GET', path: '/fits', title: 'Fit history', description: 'Recorded experiences of how garments actually fit. Liking or owning is not a fit verdict.',
    input: object({ brand: label, category, item_id: recordId, verdict, ...paging }), returns: ['records', 'next_cursor'],
    run: (core, call, args) => {
      const page = core.page(core.docs<Observation>('fit').filter((d) => d.data.row.length && matches(recordView(d), args)), call, args);
      return { records: page.rows.map(recordView), next_cursor: page.next_cursor };
    },
  },
  {
    name: 'record_fit', method: 'POST', path: '/fits', title: 'Record a try-on', description: 'Record how a garment the person actually tried fit. Never infer a verdict from a purchase or return.', write: true,
    input: object(observed, ['brand', 'category', 'name', 'size', 'verdict']), returns: receipt, run: record,
  },
  {
    name: 'correct_fit', method: 'POST', path: '/fits/{id}/corrections', title: 'Correct a fit record', description: 'Replace a mistaken record. The earlier version stays out of advice.', write: true, revision: true,
    input: object({ id: recordId, ...observed }, ['id']), returns: receipt, run: correct,
  },
  {
    name: 'list_brand_rules', method: 'GET', path: '/rules', title: 'Brand rules', description: 'Explicit sizing guidance by brand and category.',
    input: object({ brand: label, category, ...paging }), returns: ['records', 'next_cursor'],
    run: (core, call, args) => {
      const page = core.page(core.docs<Rule>('rule').filter((d) => matches(ruleView(d), args)), call, args);
      return { records: page.rows.map(ruleView), next_cursor: page.next_cursor };
    },
  },
  {
    name: 'create_brand_rule', method: 'POST', path: '/rules', title: 'Add a brand rule', description: 'Add guidance the person stated. Never generalize from one garment.', write: true,
    input: object(guidance, ['brand', 'category', 'rule', 'confidence']), returns: receipt,
    run: (core, call, args) => core.mutate('create_brand_rule', call, args, () => {
      const rule = { size: '', active: true, ...args } as unknown as Rule;
      onlyActive(core, '', rule);
      const doc = core.create<Rule>('rule', newId('rule'), rule);
      core.activity('rule', doc.id, 'create_brand_rule', call, {}, null, 1);
      return { id: doc.id, revision: 1 };
    }),
  },
  {
    name: 'update_brand_rule', method: 'PATCH', path: '/rules/{id}', title: 'Change a brand rule', description: 'Edit or deactivate guidance.', write: true, revision: true,
    input: object({ id: recordId, ...guidance, size: optional(guidance.size) }, ['id']), returns: receipt,
    run: (core, call, args) => core.mutate('update_brand_rule', call, args, () => {
      const { id, ...changes } = args as Row & { id: string };
      const doc = core.require<Rule>('rule', id);
      core.expect(call, doc);
      Object.assign(doc.data, changes, changes.size === null ? { size: '' } : {});
      onlyActive(core, id, doc.data);
      const next = core.save('rule', doc);
      core.activity('rule', id, 'update_brand_rule', call, Object.fromEntries(Object.keys(changes).map((k) => [k, true])), doc.revision, next.revision);
      return { id, revision: next.revision };
    }),
  },
  {
    name: 'suggest_size', method: 'GET', path: '/items/{id}/recommendation', title: 'Suggest a size', description: 'The studio’s suggestion from a listing it has already checked. Fetches nothing and reveals no measurements.',
    input: object({ id: recordId }, ['id']), returns: ['size', 'confidence', 'method', 'missing', 'alternate'], run: (core, _call, args) => suggest(core, args.id as string),
  },
];
