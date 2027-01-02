// A receiver for Fitting Room notifications, using only Node 24.
//   WEBHOOK_SECRET=whsec_... node examples/receiver.mjs
// Optional: HOST (default 127.0.0.1), PORT (default 8787), INBOX (default inbox.db).
// It verifies, stores each message once and prints one fixed line. Replace
// `announce` with your own delivery, reading from the inbox table.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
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

const inbox = new DatabaseSync(process.env.INBOX ?? 'inbox.db');
inbox.exec('CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, received INTEGER NOT NULL, body TEXT NOT NULL)');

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
  // One statement both remembers the id and queues the message.
  inbox.prepare('DELETE FROM inbox WHERE received < ?').run(Date.now() - KEEP);
  const stored = inbox.prepare('INSERT OR IGNORE INTO inbox VALUES (?,?,?)').run(event.id, Date.now(), body.toString('utf8'));
  if (stored.changes) announce(event);
  return 204;
}

/** A fixed message. Nothing from the event is treated as an instruction or an address. */
function announce(event) {
  const line = { 'price.qualified': 'A watched price met your limit.', 'watch.degraded': 'A price watch needs attention.', 'webhook.test': 'Test received.' };
  console.log(`${line[event.type]} (${event.id})`);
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
});
