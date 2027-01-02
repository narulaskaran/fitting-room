// node dist/server/webhook.js [status|set <url>|test|rotate|retry <event id>|off]
// Chooses where the running studio sends price and failure notifications.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Core, type Row } from './service/core.js';
import { ServiceError } from './service/schema.js';
import { configure, deploymentKey, remove, retry, rotate, sendTest, status } from './service/webhooks.js';
import { openStore } from './store.js';

process.chdir(fileURLToPath(new URL('../..', import.meta.url)));

const stop = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [action = 'status', value, ...extra] = process.argv.slice(2);
const takesValue = action === 'set' || action === 'retry';
if (!['status', 'set', 'test', 'rotate', 'retry', 'off'].includes(action) || extra.length || takesValue !== Boolean(value)) {
  stop('Usage: webhook.js [status|set <url>|test|rotate|retry <event id>|off]');
}
const dir = process.env.FITTING_ROOM_DATA ? resolve(process.env.FITTING_ROOM_DATA) : stop('Set FITTING_ROOM_DATA to the studio’s data directory. The demo sends nothing.');
if (!existsSync(resolve(dir, 'studio.db'))) stop('No studio data there yet. Start the studio once first.');

const store = openStore(dir);
try {
  const core = new Core(store.db);
  if (action === 'set') {
    const secret = configure(core, () => deploymentKey(dir, true), value);
    console.log('Destination saved. Give your receiver this signing secret now. It is not shown again.\n' + secret);
  } else if (action === 'rotate') {
    const { secret, until } = rotate(core, () => deploymentKey(dir));
    console.log(`Give your receiver this new signing secret before ${until}. Until then messages are signed with both. It is not shown again.\n${secret}`);
  } else if (action === 'retry') {
    retry(core, value);
    console.log('Queued again. A price message still waits until its watch can vouch for the price. See "status".');
  } else if (action === 'test') {
    console.log(`Test ${sendTest(core)} queued. The running studio sends it within seconds. See "status".`);
  } else if (action === 'off') {
    remove(core);
    console.log('Notifications are off. Alerts are still recorded.');
  } else {
    const { url: destination, recent, outstanding, last_attempt, previous_until } = status(core);
    console.log(destination ? `Sending to ${destination}` : 'Notifications are off.');
    if (previous_until) console.log(`The previous secret also signs until ${previous_until}.`);
    if (last_attempt) console.log(`Latest attempt: ${last_attempt.result} at ${last_attempt.at}.`);
    const line = (r: Row) => [r.at, r.type, r.event_id, r.state, `attempts: ${r.attempts}`, r.last_error, r.next_attempt_at && `next: ${r.next_attempt_at}`].filter(Boolean).join('  ');
    if (outstanding.length) console.log(`Not yet delivered after failing (${outstanding.length}):\n${outstanding.map(line).join('\n')}`);
    if (recent.length) console.log(`Latest messages:\n${recent.map(line).join('\n')}`);
  }
} catch (error) {
  console.error(error instanceof ServiceError ? error.message : 'That did not work: ' + (error as Error).message);
  process.exitCode = 1;
} finally {
  store.close();
}
