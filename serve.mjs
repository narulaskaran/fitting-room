import { execFileSync } from 'node:child_process';
import { openStore, InvalidRecord } from './store.mjs';
import { resolve } from 'node:path';
import { createNotes, mergeProfile, fitContext, notesLabel } from './notes.mjs';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readProduct, safeGet, extract, FetchError } from './product.mjs';
import { ask, backend, describe, fitCheck } from './agent.mjs';
import { normalizeChart, styles } from './public/sizing.js';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
const personal = process.env.FITTING_ROOM_DATA && resolve(process.env.FITTING_ROOM_DATA);
if (personal) mkdirSync(resolve(personal, 'notes'), { recursive: true, mode: 0o700 });
const store = personal && openStore(personal);
const portrait = personal && resolve(personal, 'portrait.glb');
const avatar = portrait && existsSync(portrait) ? portrait : 'public/mannequin.glb';
const profile = personal && resolve(personal, 'fit.json');
if (!existsSync(avatar)) throw new Error('Missing avatar: ' + avatar);

const notes = await createNotes(personal);
const files = {
  '/': 'public/index.html',
  '/viewer.js': 'public/viewer.js',
  '/portrait.glb': avatar,
  ...Object.fromEntries(
    ['studio.css', 'storage.js', 'app.js', 'fit.js', 'sizing.js', 'variants.glb', 'wardrobe.png'].map((p) => [
      '/' + p,
      'public/' + p,
    ]),
  ),
  '/three.module.js': 'node_modules/three/build/three.module.js',
  '/three.core.js': 'node_modules/three/build/three.core.js',
  ...Object.fromEntries(
    [
      'loaders/GLTFLoader.js',
      'controls/OrbitControls.js',
      'utils/BufferGeometryUtils.js',
      'utils/SkeletonUtils.js',
    ].map((path) => ['/' + path, 'node_modules/three/examples/jsm/' + path]),
  ),
};
// Tailscale always uses separate, source-restricted listeners, even in the image.
const tailscale = personal && process.env.FITTING_ROOM_TAILSCALE === '1';
const bind = tailscale ? '127.0.0.1' : process.env.FITTING_ROOM_HOST || '127.0.0.1';
const ips = [bind];
const allowed = new Set(['127.0.0.1', '::1']);
if (tailscale) {
  const { Self, Peer } = JSON.parse(execFileSync('tailscale', ['status', '--json'], { timeout: 5000 }));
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
function allowedHost(header = '') {
  const host = header.toLowerCase();
  return hosts.has(host) || hosts.has(host.replace(/:\d{1,5}$/, ''));
}
const mime = {
  css: 'text/css',
  png: 'image/png',
  js: 'text/javascript',
  html: 'text/html',
  glb: 'model/gltf-binary',
};
function serve(req, res) {
  const path = req.url.split('?')[0];
  if (!allowedHost(req.headers.host) || (bind !== '0.0.0.0' && !allowed.has(req.socket.remoteAddress)))
    return res.writeHead(403).end();
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (personal) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const refresh = path === '/api/notes' && req.method === 'POST' && notes;
  if (path === '/profile' || refresh) {
    if (req.headers['x-studio'] !== '1') return res.writeHead(404).end();
    res.setHeader('Cache-Control', 'no-store');
    return sendProfile(res, refresh);
  }
  if (path === '/api/product' && req.method === 'POST') {
    if (req.headers['x-studio'] !== '1') return res.writeHead(404).end();
    return productRoute(req, res);
  }
  if (path === '/api/fitcheck' && req.method === 'POST') {
    if (req.headers['x-studio'] !== '1') return res.writeHead(404).end();
    return fitRoute(req, res);
  }
  if (store && path.startsWith('/api/store/') && req.headers['x-studio'] === '1')
    return storeRoute(req, res, path);
  if (path === '/api/image') return imageRoute(req, res);
  if (path === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    const ai = describe();
    return res.end(
      JSON.stringify({
        ai,
        store: !!store,
        message: ai
          ? undefined
          : 'Basic reading only. No model configured. Sign in to Codex or set ANTHROPIC_API_KEY.',
      }),
    );
  }
  if (!Object.hasOwn(files, path)) return res.writeHead(404).end();
  const file = files[path];
  res.writeHead(200, {
    'Content-Type': mime[file.split('.').pop()],
    'Content-Length': statSync(file).size,
    'Cache-Control': personal && path === '/portrait.glb' ? 'no-store' : 'private, no-cache',
  });
  createReadStream(file).pipe(res);
}
async function storeRoute(req, res, path) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  try {
    if (path === '/api/store/import' && req.method === 'POST') {
      store.importMany(JSON.parse(await readBody(req, 20 * 1024 * 1024)));
      return res.writeHead(204).end();
    }
    const [collection, key, ...extra] = path.slice('/api/store/'.length).split('/');
    if (extra.length) return res.writeHead(404).end();
    if (req.method === 'GET' && key === undefined) return res.end(JSON.stringify(store.list(collection)));
    if (key !== undefined) {
      const id = decodeURIComponent(key);
      if (req.method === 'PUT') {
        const row = JSON.parse(await readBody(req, 4 * 1024 * 1024));
        return res.end(JSON.stringify(store.put(collection, id, row?.data, row?.updated)));
      }
      if (req.method === 'DELETE') {
        store.remove(collection, id);
        return res.writeHead(204).end();
      }
    }
    res.writeHead(404).end();
  } catch (error) {
    const invalid =
      error instanceof InvalidRecord || error instanceof SyntaxError || error instanceof URIError;
    res.writeHead(error instanceof FetchError ? 413 : invalid ? 400 : 500).end();
  }
}
async function sendProfile(res, refresh) {
  const status = refresh ? await notes.refresh() : undefined;
  try {
    const base = profile && existsSync(profile) ? JSON.parse(readFileSync(profile, 'utf8')) : null;
    if (!base && !notes?.profile && !notes?.pending && !refresh) {
      if (notes) res.setHeader('X-Notes-Enabled', '1');
      return res.writeHead(204).end();
    }
    const data = notes?.profile ? mergeProfile(base || {}, notes.profile, notesLabel) : base;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({ ...data, notesEnabled: !!notes, notesPending: !!notes?.pending, notesLabel, status }),
    );
  } catch {
    res.writeHead(500).end();
  }
}
function readBody(req, limit = 200_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new FetchError('Request too large'));
        chunks.length = 0;
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Merge the model's reading of the page into the extracted product.
function merge(p, ai) {
  if (!ai) return p;
  const shape = styles.indexOf(ai.category);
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
  const seen = new Set();
  p.fitNotes = [...(ai.fit_notes || []), ...p.fitNotes]
    .filter((n) => {
      const k = String(n)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
      return k && !seen.has(k) && seen.add(k);
    })
    .slice(0, 8);
  if (!p.sizes.length) p.sizes = (ai.sizes || []).slice(0, 40);
  if (!p.charts.length) p.charts = (ai.charts || []).map(normalizeChart).filter(Boolean);
  return p;
}

async function productRoute(req, res) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
  const send = (o) => res.write(JSON.stringify(o) + '\n');
  try {
    const { url, text } = JSON.parse(await readBody(req));
    const product = await readProduct(url, { text, onStep: (step) => send({ step }) });
    const mode = backend();
    const who = { codex: 'Codex', claude: 'Claude', api: 'Claude' }[mode];
    if (mode) {
      send({ step: `Asking ${who} to read the sizing and fit details` });
      try {
        if (notes && !notes.profile && notes.pending) {
          send({ step: 'Reading your fit profile' });
          await notes.pending;
        }
        const ai = await ask(product.digest, notes?.profile);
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
              const more = await ask(guide.digest);
              guide.charts = (more?.charts || []).map(normalizeChart).filter(Boolean);
            }
            if (guide.charts.length) {
              product.charts = guide.charts;
              product.sources.push('size guide page');
            }
          }
        }
      } catch (e) {
        product.warnings = [who + ' could not read this page: ' + String(e.message || e).slice(0, 160)];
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
async function fitRoute(req, res) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
  const send = (o) => res.write(JSON.stringify(o) + '\n');
  try {
    if (!backend()) throw new FetchError('Fit checks need a model. Install and sign in to the Codex CLI.');
    const { photos, context } = JSON.parse(await readBody(req, 25e6));
    const images = (photos || []).slice(0, 4).map((u) => {
      const m = String(u).match(/^data:(image\/(?:jpeg|png));base64,([a-z0-9+/=]+)$/i);
      if (!m) throw new FetchError('Photos must be JPEG or PNG images.');
      return { type: m[1].toLowerCase(), data: Buffer.from(m[2], 'base64') };
    });
    if (!images.length) throw new FetchError('Add at least one photo.');
    send({ step: 'The model is studying how the garment sits on you' });
    if (notes && !notes.profile) await notes.pending;
    const prior = notes?.profile && fitContext(notes.profile, context?.garment?.brand);
    const result = await fitCheck({ photos: images, context: { ...context, prior } });
    send({ result });
  } catch (e) {
    send({
      error:
        e instanceof FetchError ? e.message : 'The fit check failed: ' + String(e.message || e).slice(0, 200),
    });
    if (!(e instanceof FetchError)) console.error(e);
  }
  res.end();
}

// Proxies product photos so the browser can sample their colors.
async function imageRoute(req, res) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return res.writeHead(403).end();
  const u = new URL(req.url, 'http://x').searchParams.get('u');
  try {
    const r = await safeGet(u, { accept: 'image/webp,image/jpeg,image/png,image/*;q=0.8', maxBytes: 12e6 });
    const type = r.type.split(';')[0].trim();
    if (r.status !== 200 || !/^image\/(jpeg|png|webp|avif|gif)$/.test(type)) return res.writeHead(502).end();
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

for (const ip of ips)
  http.createServer(serve).listen(port, ip, () => console.log('http://' + ip + ':' + port + '/'));
