// Guided setup. An agent drafts measurements and adjustments to the shape; the
// owner compares them in the studio and alone can save them. No photo reaches the
// server, and rendered views show the generic mannequin, with a plain head unless
// the owner says otherwise.
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { controls, hasFace, LIMIT, type Likeness, withoutFace } from '../../shared/likeness.js';
import { bodyFields, cleanShape, shapeFromBody } from '../../shared/sizing.js';
import type { BodyFieldKey, BodyMeasurements, BodyShape, SavedShape, StoredRefs } from '../../shared/types.js';
import { type Call, type Core, type Doc, newId, type Row } from './core.js';
import { nativeFit, saveSetting, setting } from './fit.js';
import type { Operation } from './operations.js';
import { object, optional, type Schema, ServiceError, text, whole } from './schema.js';

export const views = ['front', 'quarter', 'side', 'back'] as const;
export type View = (typeof views)[number];
export type Renderer = (shape: BodyShape, likeness?: Likeness) => Promise<Record<View, string>>;
/** A plain head always, and face detail apart, which needs its own permission. */
interface Rendered {
  plain: Record<View, string>;
  face?: Record<View, string>;
}

const SHARE_MINUTES = 10;
type Template = 'current' | 'mannequin';

interface Observation {
  value: number;
  unit: 'in' | 'cm';
  source: 'reported' | 'measured' | 'estimate';
  date?: string;
  uncertainty?: number;
  /** Who sent it, kept apart from where the number came from. */
  client?: string;
}
export interface Draft {
  status: 'draft' | 'pending' | 'building' | 'ready' | 'failed' | 'applied' | 'discarded';
  measurements: Record<string, Observation>;
  adjustments: Partial<BodyShape>;
  likeness?: Likeness;
  weight?: { value: number; unit: 'lb' | 'kg' };
  preference?: StoredRefs['pref'];
  template: Template;
  /** What the profile and avatar looked like when the draft was started. */
  base: string;
  job_id?: string;
  shape?: BodyShape;
  error?: string;
}
/** What a saved avatar change replaced, so it can be put back. */
interface Look {
  shape: SavedShape | null;
  template: Template;
}

/** This process's avatar and renderer. Views and sharing codes are never written down. */
let portrait: string | undefined;
let renderer: Renderer | undefined;
const images = new Map<string, Rendered>();
const grants = new Map<string, { token: string; revision: number; until: number; face: boolean }>();
const forget = (id: string): void => {
  images.delete(id);
  grants.delete(id);
};

export function configureSetup(options: { portrait?: string; render?: Renderer }): void {
  portrait = options.portrait;
  renderer = options.render;
}
/** True once the owner has chosen the mannequin over their own portrait, which stays on disk. */
export const showsMannequin = (core: Core): boolean => core.ready && core.meta<Template>('avatarTemplate') === 'mannequin';

const look = (core: Core): Look => ({ shape: setting<SavedShape>(core, 'bodyShape') ?? null, template: core.meta<Template>('avatarTemplate') ?? 'current' });
function file(): unknown {
  if (!portrait) return null;
  const { size, mtimeMs } = statSync(portrait);
  return [size, mtimeMs];
}
const version = (core: Core): string => core.digest([core.require('sizing', 'default').revision, look(core), file()]);
const open = (core: Core): Doc<Draft> | undefined => core.docs<Draft>('draft').find((d) => !['applied', 'discarded'].includes(d.data.status));
const refuse = (message: string): never => {
  throw new ServiceError(409, 'draft_state', message);
};

// ---------- What a draft means ----------

/** Wide enough for anyone, narrow enough to catch a wrong unit. Inches. */
const plausible: Record<BodyFieldKey, [number, number]> = {
  height: [36, 100], chest: [18, 90], waist: [15, 90], hip: [20, 95], inseam: [15, 45], foot: [5, 16], footWidth: [2, 7],
} as Record<BodyFieldKey, [number, number]>;

const inches = (m: { value: number; unit: 'in' | 'cm' }): number => m.value / (m.unit === 'cm' ? 2.54 : 1);

function checkObservations(measurements: Draft['measurements']): void {
  for (const [key, m] of Object.entries(measurements)) {
    const field = 'measurements.' + key;
    const bad = (message: string): never => {
      throw new ServiceError(400, 'invalid_input', `${field}: ${message}`, { field });
    };
    const [low, high] = plausible[key as BodyFieldKey];
    if (inches(m) < low || inches(m) > high) bad(`outside ${low} to ${high} inches. Check the number and unit with the person`);
    if (m.source === 'estimate' && !m.uncertainty) bad('give an uncertainty for an estimate');
    if (m.date && new Date(Date.parse(m.date) || 0).toISOString().slice(0, 10) !== m.date) bad('use a real date, YYYY-MM-DD');
  }
}

/** Measurements as My fit keeps them. Estimates shape the preview and are never saved as fact. */
function refsWith(core: Core, draft: Draft): StoredRefs {
  const refs = setting<StoredRefs>(core, 'measurements') ?? {};
  const body = { ...refs.body };
  for (const [key, m] of Object.entries(draft.measurements)) {
    if (m.source !== 'estimate') body[bodyFields[key as BodyFieldKey]] = inches(m);
  }
  return {
    ...refs,
    body,
    ...(draft.weight ? { weightLb: Math.round((draft.weight.unit === 'kg' ? draft.weight.value * 2.20462 : draft.weight.value) * 10) / 10 } : {}),
    ...(draft.preference ? { pref: draft.preference } : {}),
  };
}

/** The current shape, reshaped by any measurements the draft brings, plus its visual adjustments once. */
function shapeFor(core: Core, draft: Draft): BodyShape {
  const saved = setting<SavedShape>(core, 'bodyShape')?.shape;
  let base = cleanShape(saved);
  if (!saved || Object.keys(draft.measurements).length) {
    const refs = refsWith(core, draft);
    const body: BodyMeasurements = {};
    for (const [key, label] of Object.entries(bodyFields) as Array<[BodyFieldKey, string]>) {
      const m = draft.measurements[key];
      const value = m ? inches(m) : refs.body?.[label];
      if (value) body[key as keyof BodyMeasurements] = value;
    }
    base = shapeFromBody(body);
  }
  return cleanShape(Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v + (draft.adjustments[k as keyof BodyShape] ?? 0)])));
}

// ---------- Commands ----------

const id = text('Draft ID', 80, { minLength: 1 });
const number = (minimum: number, maximum: number): Schema => ({ type: 'number', minimum, maximum });
const observation = object(
  {
    value: number(0.01, 300), unit: { ...text('Unit'), enum: ['cm', 'in'] },
    source: { ...text('Where the number came from'), enum: ['reported', 'measured', 'estimate'] },
    date: text('When it was measured', 10, { pattern: '^\\d{4}-\\d{2}-\\d{2}$' }), uncertainty: number(0.01, 100),
  },
  ['value', 'unit', 'source'],
);
const adjustment = optional(number(-LIMIT, LIMIT));
const fields: Record<string, Schema> = {
  measurements: object(Object.fromEntries(Object.keys(bodyFields).map((k) => [k, optional(observation)])), [], 'Only what changes. null removes a value from the draft.'),
  adjustments: object({ height: adjustment, shoulders: adjustment, chest: adjustment, waist: adjustment, hip: adjustment }, [], 'Visual only, added to the shape. 0.05 is 5% larger. null removes one.'),
  likeness: object(
    Object.fromEntries(controls.map((k) => [k, adjustment])), [],
    'Visual only, relative to the mannequin: neck, shoulder slope, upper back, head and face. 0 is neutral. null removes one.',
  ),
  weight: optional(object({ value: number(20, 900), unit: { ...text('Unit'), enum: ['lb', 'kg'] } }, ['value', 'unit'])),
  preference: { ...text('Preferred room'), enum: ['regular', 'relaxed', 'fitted'] },
  template: { ...text('current keeps the avatar in use. mannequin switches to the adjustable mannequin.'), enum: ['current', 'mannequin'] },
};

const progress = (draft: Doc<Draft>): Row => ({
  id: draft.id, revision: draft.revision, status: draft.data.status, job_id: draft.data.job_id, error: draft.data.error,
  renders: Boolean(renderer), review_url: draft.data.template === 'mannequin' && portrait ? '/?preview=mannequin#setup' : '/#setup',
});

function merge<T extends Row>(current: T, changes: Row | undefined): T {
  const next = { ...current, ...changes } as Row;
  for (const [key, value] of Object.entries(next)) if (value === null) delete next[key];
  return next as T;
}

const statusOp: Operation = {
  name: 'get_setup_status', method: 'GET', path: '/setup', title: 'Setup status', description: 'Any open draft, what is still missing and what this studio can do. No stored values.',
  input: object({}), returns: ['draft', 'missing', 'units', 'bounds', 'likeness_bounds', 'template', 'renders', 'custom_portrait', 'restorable'],
  run: (core) => {
    const draft = open(core);
    const refs = setting<StoredRefs>(core, 'measurements');
    return {
      draft: draft ? progress(draft) : null,
      missing: Object.entries(bodyFields).filter(([k, label]) => !refs?.body?.[label] && !draft?.data.measurements[k]).map(([k]) => k),
      units: ['in', 'cm'], bounds: fields.adjustments.properties, likeness_bounds: fields.likeness.properties, template: look(core).template, renders: Boolean(renderer), custom_portrait: Boolean(portrait), restorable: restorable(core),
    };
  },
};

const progressOp: Operation = {
  name: 'get_setup_progress', method: 'GET', path: '/setup/drafts/{id}', title: 'Preview progress', description: 'Check a build, then ask the person to open review_url in the studio.',
  input: object({ id }, ['id']), returns: ['id', 'revision', 'status', 'job_id', 'error', 'renders', 'review_url', 'stale', 'proposal'],
  run: (core, call, args) => {
    const draft = core.require<Draft>('draft', args.id as string);
    const { base, job_id, error, status, ...proposal } = draft.data;
    return {
      ...progress(draft),
      stale: !['applied', 'discarded'].includes(status) && base !== version(core),
      // The owner's page shows what was entered. Agents are not given it back.
      proposal: call.source === 'studio' ? proposal : undefined,
    };
  },
};

const renderOp: Operation = {
  name: 'render_avatar', method: 'POST', path: '/setup/drafts/{id}/renders', title: 'View the preview', description: 'One view of the shape on the generic mannequin. Needs the sharing code the owner gets in the studio, because your model provider may receive the image.',
  input: object({ id, revision: whole('Draft revision', 1, 1e9), view: { ...text('Camera'), enum: views }, token: text('Sharing code from the owner', 100) }, ['id', 'revision', 'view', 'token']),
  returns: ['image', 'revision', 'view'],
  run: (core, _call, args) => {
    const draft = core.require<Draft>('draft', args.id as string);
    const grant = grants.get(draft.id);
    if (!grant || grant.until <= core.now() || grant.token !== args.token || grant.revision !== draft.revision) {
      throw new ServiceError(403, 'consent_required', 'Ask the owner to share this preview in the studio');
    }
    const rendered = images.get(draft.id);
    if (args.revision !== draft.revision || !rendered || draft.data.base !== version(core)) refuse('Build this draft again before viewing it');
    return { revision: draft.revision, view: args.view, image: (grant!.face ? rendered!.face! : rendered!.plain)[args.view as View] };
  },
};

function change(core: Core, name: string, call: Call, args: Row): Row {
  return core.mutate(name, call, args, () => {
    const { id: draftId, ...changes } = args as Row & { id?: string };
    const starting = name === 'start_setup';
    if (starting && open(core)) refuse('A draft is already open. Resume or discard it');
    const draft = starting
      ? core.create<Draft>('draft', newId('draft'), { status: 'draft', measurements: {}, adjustments: {}, likeness: look(core).shape?.likeness ?? {}, template: 'current', base: version(core) })
      : core.require<Draft>('draft', draftId!);
    const data = draft.data;
    if (!starting) core.expect(call, draft);
    if (['discarded', 'applied'].includes(data.status)) refuse('This draft is closed. Start another');
    if (name !== 'discard_setup' && data.base !== version(core)) refuse('Sizing or the avatar changed since this draft started. Discard it and start again');

    if (starting || name === 'update_setup') {
      const measured = Object.fromEntries(
        Object.entries((changes.measurements ?? {}) as Record<string, Observation | null>).map(([k, m]) => [k, m && { ...m, client: call.client }]),
      );
      data.measurements = merge(data.measurements, measured);
      data.adjustments = merge(data.adjustments as Row, changes.adjustments as Row);
      data.likeness = merge((data.likeness ?? {}) as Row, changes.likeness as Row);
      if (changes.weight !== undefined) data.weight = (changes.weight as Draft['weight']) ?? undefined;
      if (changes.preference) data.preference = changes.preference as Draft['preference'];
      if (changes.template) data.template = changes.template as Template;
      checkObservations(data.measurements);
      data.status = 'draft';
      delete data.shape;
      delete data.job_id;
      delete data.error;
    } else if (name === 'build_avatar_preview') {
      data.shape = shapeFor(core, data);
      data.job_id = newId('job');
      // Without a renderer the owner still compares the shape live in the studio.
      data.status = renderer ? 'pending' : 'ready';
      delete data.error;
    } else if (name === 'discard_setup') {
      data.status = 'discarded';
      data.measurements = {};
      data.adjustments = {};
      delete data.likeness;
      delete data.weight;
      delete data.shape;
    } else {
      if (call.source !== 'studio') throw new ServiceError(403, 'approval_required', 'Only the owner can save a preview, in the studio');
      const selection = changes.selection as 'sizing' | 'avatar' | 'both';
      if (selection !== 'sizing') {
        if (data.status !== 'ready') refuse('Build the preview before saving the avatar');
        core.setMeta('previousLook', look(core));
        saveSetting(core, 'bodyShape', { shape: data.shape!, likeness: data.likeness, source: 'manual', at: core.now() } satisfies SavedShape);
        if (data.template === 'mannequin') core.setMeta('avatarTemplate', 'mannequin');
      }
      if (selection !== 'avatar') {
        saveSetting(core, 'measurements', refsWith(core, data));
        core.save('sizing', core.require('sizing', 'default'));
      }
      data.status = 'applied';
    }
    forget(draft.id);
    if (starting) core.touch('draft', draft);
    return { id: draft.id, revision: starting ? draft.revision : core.save('draft', draft).revision, job_id: data.job_id };
  });
}

const write = (name: string, path: string, title: string, description: string, input: Schema): Operation => ({
  name, path, title, description, input, method: name === 'update_setup' ? 'PATCH' : 'POST', write: true, revision: name !== 'start_setup',
  returns: ['id', 'revision', 'replayed', 'job_id'], run: (core, call, args) => change(core, name, call, args),
});
const draftPath = '/setup/drafts/{id}';

export const setupOps: Operation[] = [
  statusOp,
  progressOp,
  renderOp,
  write('start_setup', '/setup/drafts', 'Start a setup draft', 'Draft only what the person told you. Nothing is saved to their profile until they approve it.', object(fields)),
  write('update_setup', draftPath, 'Change the draft', 'Change only what you mean to. Every change needs a new preview.', object({ id, ...fields }, ['id'])),
  write('build_avatar_preview', draftPath + '/previews', 'Build a preview', 'Work out the shape for this draft revision.', object({ id }, ['id'])),
  write('apply_setup', draftPath + '/apply', 'Save a preview', 'Only the owner can do this, in the studio.', object({ id, selection: { ...text('What to save'), enum: ['sizing', 'avatar', 'both'] } }, ['id', 'selection'])),
  write('discard_setup', draftPath + '/discard', 'Discard the draft', 'Forget the draft and anything shared for it.', object({ id }, ['id'])),
];

// ---------- The owner's page only ----------

/** A code that lets an agent see this revision's views for a few minutes. */
export function share(core: Core, draftId: string, revision: number, face = false): string {
  const draft = core.require<Draft>('draft', draftId);
  const rendered = images.get(draftId);
  if (draft.revision !== revision || draft.data.status !== 'ready' || !rendered || (face && !rendered.face)) refuse('Review the latest preview first');
  const token = randomBytes(24).toString('hex');
  grants.set(draftId, { token, revision, face, until: core.now() + SHARE_MINUTES * 60_000 });
  return token;
}

export const restorable = (core: Core): boolean => core.ready && Boolean(core.meta<Look>('previousLook'));

/** Puts the avatar back as it was. Measurements saved since are left alone. Running it again redoes the change. */
export function restoreAvatar(core: Core): void {
  core.transaction(() => {
    const previous = core.meta<Look>('previousLook');
    if (!previous) refuse('There is no earlier avatar to restore');
    core.setMeta('previousLook', look(core));
    saveSetting(core, 'bodyShape', previous!.shape);
    core.setMeta('avatarTemplate', previous!.template);
  });
}

// ---------- Rendering ----------

export function startBuilder(core: Core): void {
  if (!renderer) return;
  // Views are only held in memory, so a restart renders ready drafts again.
  if (nativeFit(core)) {
    const draft = open(core);
    if (draft && ['ready', 'building'].includes(draft.data.status)) {
      draft.data.status = 'pending';
      core.touch('draft', draft);
    }
  }
  let busy = false;
  setInterval(() => {
    if (busy || !nativeFit(core)) return;
    const draft = open(core);
    if (draft?.data.status !== 'pending' || !draft.data.shape) return;
    busy = true;
    draft.data.status = 'building';
    core.touch('draft', draft);
    const { shape, likeness } = draft.data;
    const render = async (): Promise<Rendered> => ({
      plain: await renderer!(shape!, withoutFace(likeness)),
      ...(hasFace(likeness) ? { face: await renderer!(shape!, likeness) } : {}),
    });
    void render()
      .catch((error) => {
        console.error('Preview render failed:', (error as Error).message);
        return null;
      })
      .then((result) => {
        const latest = core.require<Draft>('draft', draft.id);
        // Changed or closed while rendering: these views belong to nothing now.
        if (latest.revision !== draft.revision) return;
        if (result) images.set(draft.id, result);
        draft.data.status = result ? 'ready' : 'failed';
        if (!result) draft.data.error = 'The renderer failed. Build the preview again, and check the studio’s log if it keeps failing';
        core.touch('draft', draft);
      })
      .catch((error) => console.error('Preview could not be recorded:', (error as Error).message))
      .finally(() => (busy = false));
  }, 500).unref();
}
