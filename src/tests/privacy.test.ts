// Guards the public repo against personal data. See AGENTS.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';

// Generic demo assets only. Never add anything derived from a real person.
const ALLOWED_BINARIES = ['docs/screenshots/studio.png', 'docs/screenshots/phone.png', 'public/mannequin.glb', 'public/variants.glb', 'public/wardrobe.png'];
const PRIVATE_NAMES = [
  'fit.json',
  'studio.db',
  'profile.json',
  'notes-profile.json',
  'portrait.glb',
  'face.txt',
  'shape.txt',
];
const BINARY =
  /\.(glb|gltf|obj|fbx|ply|usdz|png|jpe?g|webp|gif|heic|heif|avif|bmp|tiff?|mp4|mov|pdf|zip|npz|npy)$/i;

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const text = tracked.filter(
  (f) => !BINARY.test(f) && f !== 'package-lock.json' && f !== 'src/tests/privacy.test.ts' && existsSync(f),
);

test('only allow-listed generic binary assets are tracked', () => {
  assert.deepEqual(
    tracked.filter((f) => BINARY.test(f) && !ALLOWED_BINARIES.includes(f)),
    [],
    'Photos, avatars and scans belong in FITTING_ROOM_DATA, not Git',
  );
});

test('no private data files or folders are tracked', () => {
  const bad = tracked.filter(
    (f) =>
      PRIVATE_NAMES.includes(basename(f)) ||
      /\.db(?:-.*)?$/i.test(f) ||
      /^(private|notes|data)\//.test(f) ||
      (f !== '.env.example' && /\.env/.test(f)),
  );
  assert.deepEqual(bad, []);
});

test('no personal paths or email addresses in tracked text', () => {
  const hits: string[] = [];
  for (const f of text) {
    const body = readFileSync(f, 'utf8');
    for (const m of body.matchAll(/\/(?:home|Users)\/([\w.-]+)/g)) {
      if (m[1] !== 'you') hits.push(`${f}: ${m[0]}`);
    }
    for (const m of body.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+/g)) {
      if (!/noreply|example\.(com|org)/i.test(m[0]) && !/^@/.test(m[0])) hits.push(`${f}: ${m[0]}`);
    }
  }
  assert.deepEqual(hits, []);
});

// With a private data directory available (FITTING_ROOM_DATA), also check that
// no item, brand+name pair or notes file name from it appears in tracked text.
// The denylist is built at test time and never written anywhere.
const dataDir = process.env.FITTING_ROOM_DATA;
test('no strings from the private data directory leak into tracked text', { skip: !dataDir }, () => {
  const terms = new Set<string>();
  const add = (s: unknown) => {
    const clean = String(s || '').trim();
    if (clean.length >= 8 && /[a-z]/i.test(clean)) terms.add(clean.toLowerCase());
  };
  const json = <T = Record<string, unknown>>(name: string): T | null => {
    try {
      return JSON.parse(readFileSync(join(dataDir!, name), 'utf8')) as T;
    } catch {
      return null;
    }
  };
  const fit = json<{ items?: unknown[][] }>('fit.json');
  for (const row of fit?.items || []) {
    add(row[2]);
    add(`${row[1]} ${row[2]}`);
  }
  const profile = json<{
    items?: Array<{ brand?: string; name?: string }>;
    wishlist?: Array<{ brand?: string; name?: string }>;
  }>('notes-profile.json');
  for (const r of [...(profile?.items || []), ...(profile?.wishlist || [])]) {
    add(r.name);
    add(`${r.brand} ${r.name}`);
  }
  const notes = process.env.FITTING_ROOM_NOTES_DIR || join(dataDir!, 'notes');
  if (existsSync(notes)) for (const n of readdirSync(notes)) add(n);
  const hits: string[] = [];
  for (const f of text) {
    const body = readFileSync(f, 'utf8').toLowerCase();
    for (const t of terms) if (body.includes(t)) hits.push(`${f}: a private term (${t.length} chars)`);
  }
  assert.deepEqual(hits, [], 'Personal data from FITTING_ROOM_DATA found in tracked files');
});
