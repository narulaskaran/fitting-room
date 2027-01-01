// node dist/server/agent-access.js [status|on|off]
// Lets agents use the shared list, or stops them. A running studio follows at once.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentsAllowed, listStarted, olderRecords, setAgents } from './service/access.js';
import { Core } from './service/core.js';
import { ServiceError } from './service/schema.js';
import { openStore } from './store.js';

// Relative folder settings mean the same here as in the server, which runs from the app's root.
process.chdir(fileURLToPath(new URL('../..', import.meta.url)));

const stop = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [action = 'status', ...extra] = process.argv.slice(2);
if (!['status', 'on', 'off'].includes(action) || extra.length) stop('Usage: agent-access.js [status|on|off]');
const dir = process.env.FITTING_ROOM_DATA ? resolve(process.env.FITTING_ROOM_DATA) : stop('Set FITTING_ROOM_DATA to the studio’s data directory. The demo has no agent access.');
if (!existsSync(resolve(dir, 'studio.db'))) stop('No studio data there yet. Start the studio once first.');

const store = openStore(dir);
try {
  const core = new Core(store.db);
  if (action !== 'status') setAgents(core, action === 'on', () => olderRecords(dir, store.db, process.env.FITTING_ROOM_NOTES_DIR || undefined));
  console.log(`Agent access is ${agentsAllowed(core) ? 'on' : 'off'}. ${listStarted(core) ? 'The shared list has been started.' : 'No shared list has been started.'}`);
  if (agentsAllowed(core)) console.log('Any program that can reach the studio can now read and change the list, at /mcp or /api/v1 on its address.');
} catch (error) {
  console.error(error instanceof ServiceError ? error.message : 'Could not change agent access: ' + (error as Error).message);
  process.exitCode = 1;
} finally {
  store.close();
}
