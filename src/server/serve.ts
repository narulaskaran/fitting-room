import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeChart, styles } from '../shared/sizing.js';
import type { NormalizedChart, Product, ProfileData } from '../shared/types.js';
import { type AiProductReading, ask, backend, describe, fitCheck } from './agent.js';
import { createNotes, fitContext, mergeProfile, notesLabel } from './notes.js';
import { extract, FetchError, readProduct, safeGet } from './product.js';
import { sameSite } from './origin.js';
import { listStarted, olderRecords } from './service/access.js';
import { Core } from './service/core.js';
import { apiRoute, healthRoute, mcpRoute, studioStart, watchingRoute } from './service/http.js';
import { Checker } from './service/checker.js';
import { deploymentKey, Sender } from './service/webhooks.js';
import { contextOf, linkTryon, nativeFit, projectFit } from './service/fit.js';
import { wishes } from './service/items.js';
import { templateRenderer } from './service/preview.js';
import { configureSetup, showsMannequin, startBuilder } from './service/setup.js';
import { InvalidRecord, openStore } from './store.js';

// Compiled server lives at dist/server/serve.js; chdir to the repo root.
process.chdir(fileURLToPath(new URL('../..', import.meta.url)));

const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');

const personal = process.env.FITTING_ROOM_DATA ? resolve(process.env.FITTING_ROOM_DATA) : '';
if (personal) mkdirSync(resolve(personal, 'notes'), { recursive: true, mode: 0o700 });
const store = personal ? openStore(personal) : null;
// The demo has no shared list. Otherwise agents stay out until agent-access.ts lets them in.
const list = store ? new Core(store.db) : null;
// Price checks run here, with or without agents connected. FITTING_ROOM_WATCHES=0 stops them.
const watching = process.env.FITTING_ROOM_WATCHES !== '0';
if (list && watching) new Checker(list).start();
// Sends nothing until the owner sets a destination with webhook.ts.
if (list) new Sender(list, () => deploymentKey(personal)).start();
const portrait = personal ? resolve(personal, 'portrait.glb') : '';
const avatar = portrait && existsSync(portrait) ? portrait : 'public/mannequin.glb';
const profilePath = personal ? resolve(personal, 'fit.json') : '';
if (!existsSync(avatar)) throw new Error('Missing avatar: ' + avatar);

/** True once the owner has moved sizing into the database. The move can happen while this runs. */
const native = (): boolean => Boolean(list && nativeFit(list));
const notes = native() ? null : await createNotes(personal);

const CLIENT_MODULES = [
  'app.js',
  'body.js',
  'dom.js',
  'fit.js',
  'fitcheck.js',
  'landmarks.js',
  'looks.js',
  'modals.js',
  'photos.js',
  'setup.js',
  'shared-list.js',
  'studio-api.js',
  'watches.js',
  'storage.js',
  'viewer.js',
  'weight.js',
] as const;

const SHARED_MODULES = ['html.js', 'likeness.js', 'money.js', 'options.js', 'sizing.js', 'types.js', 'weight.js'] as const;

const THREE_JSM_MODULES = [
  'loaders/GLTFLoader.js',
  'controls/OrbitControls.js',
  'utils/BufferGeometryUtils.js',
  'utils/SkeletonUtils.js',
] as const;

const files: Record<string, string> = {
  '/': 'public/index.html',
  '/portrait.glb': avatar,
  '/mannequin.glb': 'public/mannequin.glb',
  ...Object.fromEntries(
    ['studio.css', 'variants.glb', 'wardrobe.png'].map((p) => ['/' + p, 'public/' + p]),
  ),
  ...Object.fromEntries(CLIENT_MODULES.map((p) => ['/client/' + p, 'dist/client/' + p])),
  ...Object.fromEntries(SHARED_MODULES.map((p) => ['/shared/' + p, 'dist/shared/' + p])),
  '/three.module.js': 'node_modules/three/build/three.module.js',
  '/three.core.js': 'node_modules/three/build/three.core.js',
  ...Object.fromEntries(
    THREE_JSM_MODULES.map((path) => ['/three-jsm/' + path, 'node_modules/three/examples/jsm/' + path]),
  ),
};

if (list) {
  const chromium = process.env.FITTING_ROOM_CHROMIUM;
  configureSetup({ portrait: avatar === portrait ? avatar : undefined, render: chromium ? templateRenderer(chromium, files) : undefined });
  startBuilder(list);
}
// Tailscale always uses separate, source-restricted listeners, even in the image.
const tailscale = Boolean(personal && process.env.FITTING_ROOM_TAILSCALE === '1');
const bind = tailscale ? '127.0.0.1' : process.env.FITTING_ROOM_HOST || '127.0.0.1';
const ips = [bind];
const allowed = new Set(['127.0.0.1', '::1']);

if (tailscale) {
  interface TailscalePeer {
    UserID: number;
    TailscaleIPs: string[];
  }
  const { Self, Peer } = JSON.parse(
    execFileSync('tailscale', ['status', '--json'], { timeout: 5000, encoding: 'utf8' }),
  ) as { Self: TailscalePeer; Peer: Record<string, TailscalePeer> };
  const local = (networkInterfaces().tailscale0 || []).find((i) => i.family === 'IPv4');
  if (!Self.UserID || !local) throw new Error('Waiting for Tailscale');
  ips.push(local.address);
  for (const peer of [Self, ...Object.values(Peer)]) {
    if (peer.UserID === Self.UserID) peer.TailscaleIPs.forEach((ip) => allowed.add(ip));
  }
}

const hosts = new Set(['localhost', '127.0.0.1', '[::1]']);
if (tailscale) hosts.add(ips[1] + ':' + port);
for (const entry of (process.env.FITTING_ROOM_ALLOWED_HOSTS || '').split(',')) {
  if (entry.trim()) hosts.add(entry.trim().toLowerCase());
}

function allowedHost(header = ''): boolean {
  const host = header.toLowerCase();
  return hosts.has(host) || hosts.has(host.replace(/:\d{1,5}$/, ''));
}

const mime: Record<string, string> = {
  css: 'text/css',
  png: 'image/png',
  js: 'text/javascript',
  html: 'text/html',
  glb: 'model/gltf-binary',
};

function serve(req: IncomingMessage, res: ServerResponse): void {
  const path = (req.url || '/').split('?')[0];
  const remote = req.socket.remoteAddress || '';
  if (!allowedHost(req.headers.host) || (bind !== '0.0.0.0' && !allowed.has(remote))) {
    res.writeHead(403).end();
    return;
  }
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (personal) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');

  if (list && path === '/api/v1/health') {
    healthRoute(list, req, res, watching);
    return;
  }

  if (list && (path === '/mcp' || path.startsWith('/api/v1/'))) {
    void (path === '/mcp' ? mcpRoute : apiRoute)(list, req, res);
    return;
  }

  if (list && store && path.startsWith('/api/studio/')) {
    if (path === '/api/studio/list') studioStart(list, req, res, () => olderRecords(personal, store.db, process.env.FITTING_ROOM_NOTES_DIR || undefined));
    else if (path.startsWith('/api/studio/watching')) void watchingRoute(list, req, res, watching);
    else void apiRoute(list, req, res, () => olderRecords(personal, store.db, process.env.FITTING_ROOM_NOTES_DIR || undefined));
    return;
  }

  // Writes store personal data or spend model time. Other websites must not trigger them.
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameSite(req.headers)) {
    req.resume();
    res.writeHead(403).end();
    return;
  }

  const refresh = Boolean(path === '/api/notes' && req.method === 'POST' && notes);
  if (path === '/profile' || refresh) {
    if (req.headers['x-studio'] !== '1') {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    void sendProfile(res, refresh);
    return;
  }
  if (path === '/api/product' && req.method === 'POST') {
    if (req.headers['x-studio'] !== '1') {
      res.writeHead(404).end();
      return;
    }
    void productRoute(req, res);
    return;
  }
  if (path === '/api/fitcheck' && req.method === 'POST') {
    if (req.headers['x-studio'] !== '1') {
      res.writeHead(404).end();
      return;
    }
    void fitRoute(req, res);
    return;
  }
  if (store && path.startsWith('/api/store/') && req.headers['x-studio'] === '1') {
    void storeRoute(req, res, path);
    return;
  }
  if (path === '/api/image') {
    void imageRoute(req, res);
    return;
  }
  if (path === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    const ai = describe();
    res.end(
      JSON.stringify({
        ai,
        store: Boolean(store),
        message: ai
          ? undefined
          : 'Basic reading only. No model configured. Sign in to Codex or set ANTHROPIC_API_KEY.',
      }),
    );
    return;
  }
  if (!Object.hasOwn(files, path)) {
    res.writeHead(404).end();
    return;
  }
  const file = path === '/portrait.glb' && list && showsMannequin(list) ? 'public/mannequin.glb' : files[path];
  const ext = file.split('.').pop() || '';
  res.writeHead(200, {
    'Content-Type': mime[ext] || 'application/octet-stream',
    'Content-Length': statSync(file).size,
    'Cache-Control': personal && path === '/portrait.glb' ? 'no-store' : 'private, no-cache',
  });
  createReadStream(file).pipe(res);
}

async function storeRoute(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (!store) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  try {
    if (path === '/api/store/import' && req.method === 'POST') {
      const batch = JSON.parse(await readBody(req, 20 * 1024 * 1024)) as Record<string, unknown>;
      // A browser's older sizing records would overwrite reviewed ones, so they stay in that browser.
      if (native() && ['settings', 'tryons', 'fitchecks'].some((name) => (batch?.[name] as unknown[] | undefined)?.length)) {
        res.writeHead(409).end();
        return;
      }
      store.importMany(batch);
      res.writeHead(204).end();
      return;
    }
    const [collection, key, ...extra] = path.slice('/api/store/'.length).split('/');
    if (extra.length) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'GET' && key === undefined) {
      res.end(JSON.stringify(store.list(collection)));
      return;
    }
    if (key !== undefined) {
      const id = decodeURIComponent(key);
      if (req.method === 'PUT') {
        const row = JSON.parse(await readBody(req, 4 * 1024 * 1024)) as StorePut;
        const saved = putRecord(collection, id, row);
        if (saved === 'stale') res.writeHead(409).end();
        else res.end(JSON.stringify(saved));
        return;
      }
      if (req.method === 'DELETE') {
        store.remove(collection, id);
        res.writeHead(204).end();
        return;
      }
    }
    res.writeHead(404).end();
  } catch (error) {
    const invalid =
      error instanceof InvalidRecord || error instanceof SyntaxError || error instanceof URIError;
    res.writeHead(error instanceof FetchError ? 413 : invalid ? 400 : 500).end();
  }
}

interface StorePut {
  data?: unknown;
  updated?: unknown;
  /** The version the page last saw, which decides once sizing has moved. */
  expected?: unknown;
  /** The try-on that belongs to a fit check, saved with it. */
  tryon?: { id?: unknown; data?: unknown; updated?: unknown };
}

const fitCollections = ['settings', 'tryons', 'fitchecks'];

/** Saves one record, and with a fit check its try-on, or neither. */
function putRecord(collection: string, id: string, row: StorePut): unknown {
  const save = () => {
    const saved = store!.put(collection, id, row?.data, row?.updated);
    const tryon = collection === 'fitchecks' && row?.tryon ? store!.put('tryons', row.tryon.id, row.tryon.data, row.tryon.updated) : undefined;
    return { saved, tryon };
  };
  if (!list) {
    if (!row?.tryon) return save().saved;
    store!.db.exec('BEGIN IMMEDIATE');
    try {
      const both = save();
      store!.db.exec('COMMIT');
      return { ...both.saved, tryon: both.tryon };
    } catch (error) {
      store!.db.exec('ROLLBACK');
      throw error;
    }
  }
  return list.transaction(() => {
    const moved = native() && fitCollections.includes(collection);
    // A newer clock must not win: the page has to have seen what it replaces.
    if (moved && (store!.get(collection, id)?.updated ?? 0) !== row?.expected) return 'stale';
    const { saved, tryon } = save();
    if (moved) {
      if (collection === 'tryons' && saved) linkTryon(list, id, saved.data);
      if (tryon) linkTryon(list, tryon.id, tryon.data);
      if (collection === 'settings' && id === 'measurements') list.save('sizing', list.require('sizing', 'default'));
    }
    return tryon ? { ...saved, tryon } : saved;
  });
}

async function sendProfile(res: ServerResponse, refresh: boolean): Promise<void> {
  const status = refresh && notes && !native() ? await notes.refresh() : undefined;
  try {
    if (native()) {
      // Notes are no longer read into the profile, so there is nothing to refresh.
      if (refresh) {
        res.writeHead(409).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ...projectFit(list!), nativeFit: true, wishlist: wishes(list!), wishlistFromList: true, notesEnabled: false }));
      return;
    }
    const base =
      profilePath && existsSync(profilePath)
        ? (JSON.parse(readFileSync(profilePath, 'utf8')) as Partial<ProfileData>)
        : null;
    // A started list is shown even without any clothing files. The studio keeps its own defaults for the rest.
    const listed = list && listStarted(list) ? { wishlist: wishes(list), wishlistFromList: true } : null;
    if (!base && !notes?.profile && !notes?.pending && !refresh && !listed) {
      if (notes) res.setHeader('X-Notes-Enabled', '1');
      res.writeHead(204).end();
      return;
    }
    const data = notes?.profile ? mergeProfile(base || {}, notes.profile, notesLabel) : base;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ...data,
        // Once the shared list exists it alone says what is wanted. A notes refresh cannot change that.
        ...listed,
        notesEnabled: Boolean(notes),
        notesPending: Boolean(notes?.pending),
        notesLabel,
        status,
      }),
    );
  } catch {
    res.writeHead(500).end();
  }
}

function readBody(req: IncomingMessage, limit = 200_000): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new FetchError('Request too large'));
        chunks.length = 0;
      } else {
        chunks.push(c);
      }
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Merge the model's reading of the page into the extracted product.
function merge(p: Product, ai: AiProductReading | null | undefined): Product {
  if (!ai) return p;
  const shape = (styles as readonly string[]).indexOf(ai.category);
  if (shape >= 0) p.shape = shape;
  p.name ||= ai.name;
  p.brand ||= ai.brand;
  p.material ||= ai.material;
  if (!p.price && ai.price) {
    p.price = ai.price.replace(/[^\d.,]/g, '');
    p.currency ||= ai.currency;
  }
  p.colorName = ai.color_name || p.colorName;
  if (/^#[0-9a-f]{6}$/i.test(ai.color_hex)) p.colorHex = ai.color_hex;
  const seen = new Set<string>();
  p.fitNotes = [...(ai.fit_notes || []), ...p.fitNotes]
    .filter((n) => {
      const k = String(n)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
      return Boolean(k && !seen.has(k) && seen.add(k));
    })
    .slice(0, 8);
  if (!p.sizes.length) p.sizes = (ai.sizes || []).slice(0, 40);
  if (!p.charts.length) {
    p.charts = (ai.charts || [])
      .map(normalizeChart)
      .filter((c): c is NormalizedChart => Boolean(c));
  }
  return p;
}

const MODE_LABELS = { codex: 'Codex', claude: 'Claude', api: 'Claude' } as const;

async function productRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
  const send = (o: unknown) => res.write(JSON.stringify(o) + '\n');
  try {
    const { url, text } = JSON.parse(await readBody(req)) as { url?: string; text?: string };
    const product = await readProduct(url, { text, onStep: (step) => send({ step }) });
    const mode = backend();
    if (mode) {
      const who = MODE_LABELS[mode];
      send({ step: `Asking ${who} to read the sizing and fit details` });
      try {
        if (!native() && notes && !notes.profile && notes.pending) {
          send({ step: 'Reading your fit profile' });
          await notes.pending;
        }
        const ai = await ask(product.digest || '', native() ? contextOf(list!) : notes?.profile);
        if (ai?.style) product.style = ai.style;
        merge(product, ai);
        product.ai = mode;
        // One follow-up: open the size guide the model pointed to.
        const follow = ai?.follow_url;
        if (!product.charts.length && follow && product.links.some((l) => l.url === follow)) {
          send({ step: 'Opening the size guide' });
          const r = await safeGet(follow);
          if (r.status === 200 && /html/.test(r.type)) {
            const guide = await extract(r.body.toString('utf8'), r.url, { follow: false });
            if (!guide.charts.length) {
              send({ step: 'Reading the size guide' });
              const more = await ask(guide.digest || '');
              guide.charts = (more?.charts || [])
                .map(normalizeChart)
                .filter((c): c is NormalizedChart => Boolean(c));
            }
            if (guide.charts.length) {
              product.charts = guide.charts;
              product.sources.push('size guide page');
            }
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        product.warnings = [who + ' could not read this page: ' + msg.slice(0, 160)];
      }
    }
    delete product.digest;
    send({ product });
  } catch (e) {
    send({ error: e instanceof FetchError ? e.message : 'Could not read that page.' });
    if (!(e instanceof FetchError)) console.error(e);
  }
  res.end();
}

// Fit photos go to the model and are not stored here.
async function fitRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
  const send = (o: unknown) => res.write(JSON.stringify(o) + '\n');
  try {
    if (!backend()) throw new FetchError('Fit checks need a model. Install and sign in to the Codex CLI.');
    const { photos, context } = JSON.parse(await readBody(req, 25e6)) as {
      photos?: unknown[];
      context?: { garment?: { brand?: string }; [key: string]: unknown };
    };
    const images = (photos || []).slice(0, 4).map((u) => {
      const m = String(u).match(/^data:(image\/(?:jpeg|png));base64,([a-z0-9+/=]+)$/i);
      if (!m) throw new FetchError('Photos must be JPEG or PNG images.');
      return { type: m[1].toLowerCase(), data: Buffer.from(m[2], 'base64') };
    });
    if (!images.length) throw new FetchError('Add at least one photo.');
    send({ step: 'The model is studying how the garment sits on you' });
    if (!native() && notes && !notes.profile) await notes.pending;
    const known = native() ? contextOf(list!) : notes?.profile;
    const prior = known && fitContext(known, context?.garment?.brand);
    const result = await fitCheck({ photos: images, context: { ...context, prior } });
    send({ result });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    send({
      error: e instanceof FetchError ? e.message : 'The fit check failed: ' + msg.slice(0, 200),
    });
    if (!(e instanceof FetchError)) console.error(e);
  }
  res.end();
}

// Proxies product photos so the browser can sample their colors.
async function imageRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') {
    res.writeHead(403).end();
    return;
  }
  const u = new URL(req.url || '/', 'http://x').searchParams.get('u');
  try {
    const r = await safeGet(u, { accept: 'image/webp,image/jpeg,image/png,image/*;q=0.8', maxBytes: 12e6 });
    const type = r.type.split(';')[0].trim();
    if (r.status !== 200 || !/^image\/(jpeg|png|webp|avif|gif)$/.test(type)) {
      res.writeHead(502).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': r.body.length,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(r.body);
  } catch {
    res.writeHead(502).end();
  }
}

for (const ip of ips) {
  http.createServer(serve).listen(port, ip, () => console.log('http://' + ip + ':' + port + '/'));
}
