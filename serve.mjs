import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const port = Number(process.env.PORT || 4173);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
const personal = process.env.FITTING_ROOM_DATA && resolve(process.env.FITTING_ROOM_DATA);
const avatar = personal ? resolve(personal, 'portrait.glb') : 'public/mannequin.glb';
const profile = personal && resolve(personal, 'fit.json');
if (!existsSync(avatar)) throw new Error('Missing avatar: ' + avatar);

const files = {
  '/': 'public/index.html',
  '/viewer.js': 'public/viewer.js',
  '/portrait.glb': avatar,
  ...Object.fromEntries(
    ['studio.css', 'app.js', 'fit.js', 'variants.glb', 'wardrobe.png'].map((p) => ['/' + p, 'public/' + p]),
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
// The demo always runs on loopback. The private service can additionally
// listen on Tailscale, restricted to devices belonging to the same user.
const ips = ['127.0.0.1'];
const allowed = new Set(ips);
if (personal && process.env.FITTING_ROOM_TAILSCALE === '1') {
  const { Self, Peer } = JSON.parse(execFileSync('tailscale', ['status', '--json'], { timeout: 5000 }));
  const local = (networkInterfaces().tailscale0 || []).find((i) => i.family === 'IPv4');
  if (!Self.UserID || !local) throw new Error('Waiting for Tailscale');
  ips.push(local.address);
  for (const peer of [Self, ...Object.values(Peer)]) {
    if (peer.UserID === Self.UserID) peer.TailscaleIPs.forEach((ip) => allowed.add(ip));
  }
}
const hosts = new Set([...ips, 'localhost'].map((ip) => ip + ':' + port));
const mime = {
  css: 'text/css',
  png: 'image/png',
  js: 'text/javascript',
  html: 'text/html',
  glb: 'model/gltf-binary',
};
function serve(req, res) {
  const path = req.url.split('?')[0];
  if (!hosts.has(req.headers.host) || !allowed.has(req.socket.remoteAddress)) return res.writeHead(403).end();
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (personal) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (path === '/profile') {
    if (req.headers['x-studio'] !== '1') return res.writeHead(404).end();
    res.setHeader('Cache-Control', 'no-store');
    if (!profile || !existsSync(profile)) return res.writeHead(204).end();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return createReadStream(profile).pipe(res);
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
for (const ip of ips)
  http.createServer(serve).listen(port, ip, () => console.log('http://' + ip + ':' + port + '/'));
