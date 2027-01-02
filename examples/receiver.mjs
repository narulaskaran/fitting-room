// A receiver for Fitting Room notifications, using only Node 24.
//   WEBHOOK_SECRET=whsec_... node examples/receiver.mjs
// Optional: HOST (default 127.0.0.1), PORT (default 8787), INBOX (default
// fitting-room-receiver/inbox.db in your private data folder, ~/.local/share).
// It verifies and stores each message once, then works through the stored ones.
// Put your own delivery in `deliver`.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const LIMIT = 16 * 1024;
const TOLERANCE = 5 * 60;
const KEEP = 8 * 86_400_000;
const types = new Set(['price.qualified', 'watch.degraded', 'webhook.test']);

// Two secrets separated by a space accept both, if you prefer to switch that way.
const keys = (process.env.WEBHOOK_SECRET ?? '')
  .split(/\s+/)
  .filter(Boolean)
  .map((secret) => Buffer.from(secret.replace(/^whsec_/, ''), 'base64'));
if (!keys.length || keys.some((key) => key.length < 24)) {
  console.error('Set WEBHOOK_SECRET to the whsec_ value from the studio.');
  process.exit(1);
}

// Only you can read what is stored, and it stays out of whatever folder this was started from.
process.umask(0o077);
let path = process.env.INBOX;
if (!path) {
  const folder = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'fitting-room-receiver');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  path = join(folder, 'inbox.db');
}
const inbox = new DatabaseSync(path);
inbox.exec('CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, received INTEGER NOT NULL, body TEXT NOT NULL, handled INTEGER)');

/** Signed over the raw bytes, and recent enough not to be a replay. */
function verified(headers, body) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  if (typeof id !== 'string' || !/^\d{1,12}$/.test(timestamp ?? '') || Math.abs(Date.now() / 1000 - Number(timestamp)) > TOLERANCE) return false;
  const given = String(headers['webhook-signature'] ?? '').split(' ').filter((s) => s.startsWith('v1,')).map((s) => Buffer.from(s.slice(3), 'base64'));
  return keys.some((key) => {
    const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest();
    return given.some((signature) => signature.length === expected.length && timingSafeEqual(signature, expected));
  });
}

function accept(headers, body) {
  if (!verified(headers, body)) return 401;
  let event;
  try {
    event = JSON.parse(body.toString('utf8'));
  } catch {
    return 400;
  }
  if (event?.version !== 1 || event.id !== headers['webhook-id'] || !types.has(event.type) || typeof event.data !== 'object') return 400;
  // One statement both remembers the id and queues the message. Work happens afterwards.
  inbox.prepare('DELETE FROM inbox WHERE handled IS NOT NULL AND received < ?').run(Date.now() - KEEP);
  inbox.prepare('INSERT OR IGNORE INTO inbox (id,received,body) VALUES (?,?,?)').run(event.id, Date.now(), body.toString('utf8'));
  setImmediate(work);
  return 204;
}

/**
 * Your delivery step. A fixed message: nothing from the event is treated as an
 * instruction or an address. It may run twice for one id if this process stops
 * between delivering and recording it, so make a real one tolerate that.
 */
async function deliver(event) {
  const line = { 'price.qualified': 'A watched price met your limit.', 'watch.degraded': 'A price watch needs attention.', 'webhook.test': 'Test received.' };
  console.log(`${line[event.type]} (${event.id})`);
}

// Anything stored but not yet delivered is tried again, including after a restart.
let working = false;
async function work() {
  if (working) return;
  working = true;
  try {
    for (const row of inbox.prepare('SELECT id,body FROM inbox WHERE handled IS NULL ORDER BY received').all()) {
      try {
        await deliver(JSON.parse(row.body));
        inbox.prepare('UPDATE inbox SET handled=? WHERE id=?').run(Date.now(), row.id);
      } catch (error) {
        console.error(`Will try ${row.id} again:`, error.message);
      }
    }
  } finally {
    working = false;
  }
}

const server = createServer((req, res) => {
  const reply = (status) => res.writeHead(status, status === 413 ? { Connection: 'close' } : {}).end();
  if (req.method !== 'POST') return reply(405);
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size <= LIMIT) chunks.push(chunk);
    else if (!res.headersSent) reply(413);
  });
  req.on('end', () => {
    if (res.headersSent) return;
    try {
      reply(accept(req.headers, Buffer.concat(chunks)));
    } catch (error) {
      // Not stored, so ask for it again.
      console.error('Could not store a message:', error.message);
      reply(500);
    }
  });
});
server.requestTimeout = 10_000;
server.listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? '127.0.0.1', () => {
  const { address, port } = server.address();
  console.log(`Listening on http://${address}:${port}/`);
  void work();
  setInterval(work, 5_000);
});
