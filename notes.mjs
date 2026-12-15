import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { distill, notesSchema } from './agent.mjs';
import { styles } from './public/sizing.js';

// Clothing notes are plain Markdown or text files in a private directory
// (FITTING_ROOM_NOTES_DIR, default <data>/notes). Whatever produces them, such as
// another assistant or a sync job, stays outside this project.
async function source(dir) {
  const names = (await readdir(dir)).filter((n) => /\.(md|txt)$/i.test(n) && !n.startsWith('.')).sort();
  let text = '';
  for (const name of names) {
    const content = (await readFile(join(dir, name), 'utf8')).trim();
    if (content) text += `\n\n<file name="${name.replace(/"/g, '')}">\n${content}\n</file>`;
  }
  if (!text.trim()) throw Object.assign(Error('No notes'), { code: 'ENOENT' });
  return text.trim();
}

function valid(value, schema) {
  if (schema.type === 'object')
    return value && Object.entries(schema.properties).every(([k, s]) => valid(value[k], s));
  if (schema.type === 'array') return Array.isArray(value) && value.every((v) => valid(v, schema.items));
  return typeof value === 'string' && (!schema.enum || schema.enum.includes(value));
}

export const notesLabel = process.env.FITTING_ROOM_NOTES_LABEL || 'your notes';
export async function createNotes(dir) {
  if (!dir || process.env.FITTING_ROOM_NOTES === '0') return null;
  const notesDir = process.env.FITTING_ROOM_NOTES_DIR || join(dir, 'notes');
  const file = join(dir, 'notes-profile.json');
  let current, pending;
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (valid(data, notesSchema)) current = data;
  } catch {}
  async function sync() {
    try {
      const notes = await source(notesDir);
      const hash = createHash('sha256').update(notes).digest('hex');
      if (current?.hash === hash) return 'unchanged';
      const profile = await distill(notes);
      if (!valid(profile, notesSchema) || !profile.items.length) throw Error('Invalid profile');
      const next = { ...profile, hash, timestamp: new Date().toISOString() };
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
      if (e.code !== 'ENOENT') console.warn('Notes sync unavailable', e.code || e.name);
      return current ? 'cached' : 'unavailable';
    }
  }
  const refresh = () =>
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

const key = (s) => String(s).toLowerCase().replace(/\s/g, '');
export function mergeProfile(base, notes, label = 'Notes') {
  const { sizes, items, brand_rules, wishlist } = notes;
  const rows = [...(base.items || [])];
  const identity = (brand, name) => JSON.stringify([key(brand), key(name)]);
  const seen = new Set(rows.map(([, brand, name]) => identity(brand, name)));
  for (const item of items) {
    const { brand, name, size, verdict, note, category, shape } = item;
    const k = identity(brand, name);
    if (seen.has(k)) continue;
    seen.add(k);
    const id = styles.indexOf(shape);
    const fallback = { tops: 2, pants: 4, shorts: 7, shoes: 8, other: 12 }[category];
    rows.push([
      id < 0 || Math.floor(id / 4) !== Math.floor(fallback / 4) || (id === 7) !== (fallback === 7)
        ? fallback
        : id,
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
    sizes,
    baseline: [sizes.tops, sizes.pants, sizes.shoes].map((s, i) => s || base.baseline?.[i] || 'Unknown'),
    notes: base.notes || ['', '', ''],
    shorts: base.shorts || sizes.shorts,
  };
}

export function fitContext(profile, brand) {
  const same = (r) => brand && key(r.brand) === key(brand);
  return {
    build_notes: profile.build_notes,
    guardrails: profile.guardrails,
    brand_rules: profile.brand_rules.filter(same),
    items: profile.items.filter((r) => same(r) && r.verdict !== 'unconfirmed'),
  };
}
