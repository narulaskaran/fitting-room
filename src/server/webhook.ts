// node dist/server/webhook.js [status|set <url>|test|off]
// Chooses where the running studio sends price and failure notifications.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Core } from './service/core.js';
import { ServiceError } from './service/schema.js';
import { configure, deploymentKey, remove, sendTest, status } from './service/webhooks.js';
import { openStore } from './store.js';

process.chdir(fileURLToPath(new URL('../..', import.meta.url)));

const stop = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [action = 'status', url, ...extra] = process.argv.slice(2);
if (!['status', 'set', 'test', 'off'].includes(action) || extra.length || (action === 'set') !== Boolean(url)) stop('Usage: webhook.js [status|set <url>|test|off]');
const dir = process.env.FITTING_ROOM_DATA ? resolve(process.env.FITTING_ROOM_DATA) : stop('Set FITTING_ROOM_DATA to the studio’s data directory. The demo sends nothing.');
if (!existsSync(resolve(dir, 'studio.db'))) stop('No studio data there yet. Start the studio once first.');

const store = openStore(dir);
try {
  const core = new Core(store.db);
  if (action === 'set') {
    const secret = configure(core, () => deploymentKey(dir), url);
    console.log('Destination saved. Give your receiver this signing secret now. It is not shown again.\n' + secret);
  } else if (action === 'test') {
    console.log(`Test ${sendTest(core)} queued. The running studio sends it within seconds. See "status".`);
  } else if (action === 'off') {
    remove(core);
    console.log('Notifications are off. Alerts are still recorded.');
  } else {
    const { url: destination, recent } = status(core);
    console.log(destination ? `Sending to ${destination}` : 'Notifications are off.');
    for (const r of recent) console.log([r.at, r.type, r.event_id, r.state, `attempts: ${r.attempts}`, r.last_error, r.next_attempt_at && `next: ${r.next_attempt_at}`].filter(Boolean).join('  '));
  }
} catch (error) {
  console.error(error instanceof ServiceError ? error.message : 'That did not work: ' + (error as Error).message);
  process.exitCode = 1;
} finally {
  store.close();
}
