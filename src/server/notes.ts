import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { styles } from '../shared/sizing.js';
import {
  isFitRow,
  type BrandRule,
  type FitHistoryRow,
  type GarmentCategory,
  type NotesItem,
  type NotesProfile,
  type ProfileData,
} from '../shared/types.js';
import { distill, type JsonSchemaNode, notesSchema } from './agent.js';

// Clothing notes are plain Markdown or text files in a private directory
// (FITTING_ROOM_NOTES_DIR, default <data>/notes). Whatever produces them, such as
// another assistant or a sync job, stays outside this project.
async function source(dir: string): Promise<string> {
  const names = (await readdir(dir)).filter((n) => /\.(md|txt)$/i.test(n) && !n.startsWith('.')).sort();
  let text = '';
  for (const name of names) {
    const content = (await readFile(join(dir, name), 'utf8')).trim();
    if (content) text += `\n\n<file name="${name.replace(/"/g, '')}">\n${content}\n</file>`;
  }
  if (!text.trim()) throw Object.assign(new Error('No notes'), { code: 'ENOENT' });
  return text.trim();
}

/** Fingerprint of the notes as they are now, or null without any. Never runs a model. */
export async function notesHash(dir: string): Promise<string | null> {
  try {
    return createHash('sha256').update(await source(dir)).digest('hex');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function valid(value: unknown, schema: JsonSchemaNode): boolean {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object') return false;
    const obj = value as Record<string, unknown>;
    return Object.entries(schema.properties || {}).every(([k, s]) => valid(obj[k], s));
  }
  if (schema.type === 'array') {
    return Array.isArray(value) && value.every((v) => valid(v, schema.items!));
  }
  return typeof value === 'string' && (!schema.enum || schema.enum.includes(value));
}

/** Whether the studio would show this cached reading of the notes. */
export const usableProfile = (value: unknown): boolean => valid(value, notesSchema);

export type NotesSyncStatus = 'updated' | 'unchanged' | 'cached' | 'unavailable';

export interface NotesManager {
  refresh(): Promise<NotesSyncStatus>;
  readonly profile: NotesProfile | undefined;
  readonly pending: Promise<NotesSyncStatus> | null;
}

export const notesLabel = process.env.FITTING_ROOM_NOTES_LABEL || 'your notes';

export async function createNotes(dir: string | undefined | ''): Promise<NotesManager | null> {
  if (!dir || process.env.FITTING_ROOM_NOTES === '0') return null;
  const notesDir = process.env.FITTING_ROOM_NOTES_DIR || join(dir, 'notes');
  const file = join(dir, 'notes-profile.json');
  let current: NotesProfile | undefined;
  let pending: Promise<NotesSyncStatus> | null = null;

  try {
    const data = JSON.parse(await readFile(file, 'utf8')) as unknown;
    if (valid(data, notesSchema)) current = data as NotesProfile;
  } catch {
    // no cached notes profile yet
  }

  async function sync(): Promise<NotesSyncStatus> {
    try {
      const notes = await source(notesDir);
      const hash = createHash('sha256').update(notes).digest('hex');
      if (current?.hash === hash) return 'unchanged';
      const profile = await distill(notes);
      if (!valid(profile, notesSchema) || !profile.items.length) throw new Error('Invalid profile');
      const next: NotesProfile = { ...profile, hash, timestamp: new Date().toISOString() };
      const temp = file + '.' + randomUUID();
      try {
        await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
        await rename(temp, file);
      } finally {
        await rm(temp, { force: true });
      }
      current = next;
      return 'updated';
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') console.warn('Notes sync unavailable', err.code || err.name);
      return current ? 'cached' : 'unavailable';
    }
  }

  const refresh = (): Promise<NotesSyncStatus> =>
    (pending ??= sync().finally(() => {
      pending = null;
    }));
  refresh();

  return {
    refresh,
    get profile() {
      return current;
    },
    get pending() {
      return pending;
    },
  };
}

const key = (s: unknown): string => String(s).toLowerCase().replace(/\s/g, '');

const CATEGORY_FALLBACK: Record<GarmentCategory, number> = {
  tops: 2,
  pants: 4,
  shorts: 7,
  shoes: 8,
  other: 12,
};

export interface MergeNotesInput {
  sizes: Partial<NotesProfile['sizes']>;
  items: NotesItem[];
  brand_rules?: BrandRule[];
  wishlist?: NotesProfile['wishlist'];
  timestamp?: string;
}

export function mergeProfile(
  base: Partial<ProfileData>,
  notes: MergeNotesInput,
  label = 'Notes',
): ProfileData {
  const { sizes, items, brand_rules, wishlist } = notes;
  const rows: FitHistoryRow[] = [...(base.items || [])];
  const identity = (brand: string, name: string): string => JSON.stringify([key(brand), key(name)]);
  const seen = new Set(rows.filter(isFitRow).map(([, brand, name]) => identity(brand, name)));

  for (const item of items) {
    const { brand, name, size, verdict, note, category, shape } = item;
    const k = identity(brand, name);
    if (seen.has(k)) continue;
    seen.add(k);
    const id = (styles as readonly string[]).indexOf(shape);
    const fallback = CATEGORY_FALLBACK[category];
    const resolvedId =
      id < 0 || Math.floor(id / 4) !== Math.floor(fallback / 4) || (id === 7) !== (fallback === 7)
        ? fallback
        : id;
    rows.push([
      resolvedId,
      brand,
      name,
      size || 'Unknown',
      verdict,
      note,
      '#777777',
      '',
      1,
      'Solid',
      label,
    ]);
  }

  return {
    ...base,
    source: base.source || label,
    items: rows,
    notesTimestamp: notes.timestamp,
    baseCount: base.items?.length || 0,
    brand_rules,
    wishlist,
    sizes: sizes as NotesProfile['sizes'],
    baseline: [sizes.tops, sizes.pants, sizes.shoes].map((s, i) => s || base.baseline?.[i] || 'Unknown'),
    notes: base.notes || ['', '', ''],
    shorts: base.shorts || sizes.shorts || '',
  };
}

export function fitContext(
  profile: {
    build_notes?: string[];
    guardrails?: string[];
    brand_rules: BrandRule[];
    items: NotesItem[];
  },
  brand: string | undefined,
): {
  build_notes: string[] | undefined;
  guardrails: string[] | undefined;
  brand_rules: BrandRule[];
  items: NotesItem[];
} {
  const same = (r: { brand: string }): boolean => Boolean(brand && key(r.brand) === key(brand));
  return {
    build_notes: profile.build_notes,
    guardrails: profile.guardrails,
    brand_rules: profile.brand_rules.filter(same),
    items: profile.items.filter((r) => same(r) && r.verdict !== 'unconfirmed'),
  };
}
