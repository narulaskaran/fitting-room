// node dist/server/fit-review.js plan|apply [-]
// `-` reads the reviewed file from stdin, for a copy edited outside a container.
// Lets the owner look over sizing records before they move into the database.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Core } from './service/core.js';
import { applyFit, type FitPlan, planFit } from './service/fit-review.js';
import { ServiceError } from './service/schema.js';
import { openStore } from './store.js';

// Relative folder settings mean the same here as in the server, which runs from the app's root.
process.chdir(fileURLToPath(new URL('../..', import.meta.url)));

const stop = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [action, source, ...extra] = process.argv.slice(2);
if (!['plan', 'apply'].includes(action) || extra.length || (source !== undefined && (action !== 'apply' || source !== '-'))) stop('Usage: fit-review.js plan | apply [-]');
const dir = process.env.FITTING_ROOM_DATA ? resolve(process.env.FITTING_ROOM_DATA) : stop('Set FITTING_ROOM_DATA to the studio’s data directory. The demo has nothing to review.');
if (!existsSync(join(dir, 'studio.db'))) stop('No studio data there yet. Start the studio once first.');

const where = { dir, notesDir: resolve(process.env.FITTING_ROOM_NOTES_DIR || join(dir, 'notes')), label: process.env.FITTING_ROOM_NOTES_LABEL || 'your notes', notesOff: process.env.FITTING_ROOM_NOTES === '0' };
const file = join(dir, 'fit-review.json');
const write = (plan: FitPlan, flag = 'w') => writeFileSync(file, JSON.stringify(plan, null, 2) + '\n', { mode: 0o600, flag });
const store = openStore(dir);
try {
  const core = new Core(store.db);
  if (action === 'plan') {
    if (existsSync(file)) stop(`A review is already waiting at ${file}. Apply it, or delete it to start over.`);
    const plan = await planFit(core, store, where);
    write(plan, 'wx');
    for (const source of plan.sources) console.log(`${source.name}: ${source.state}${source.entries ? ` (${source.entries})` : ''}`);
    console.log(`Wrote ${file} with ${plan.questions.length} question(s). Nothing else changed.`);
    console.log('Read it, edit "proposed" where it is wrong, set "approved" to true, then run: fit-review.js apply');
  } else {
    if (!source && !existsSync(file)) stop('Nothing to apply. Run: fit-review.js plan');
    const plan = JSON.parse(readFileSync(source ? 0 : file, 'utf8')) as FitPlan;
    const result = await applyFit(core, store, where, plan);
    if ('review' in result) {
      write({ ...plan, differences: result.review, approved: false });
      console.log(`Your edits change ${result.review.length} suggestion(s). They are listed under "differences". Nothing else changed.`);
      console.log(`Check them in ${file}, set "approved" to true again, then apply it the same way.`);
    } else if (result.replayed) console.log('Sizing has already moved. Nothing changed.');
    else console.log(`Moved ${result.observations} fit record(s) and ${result.rules} brand rule(s). A backup from just before is in ${join(dir, 'backups', result.backup)}`);
  }
} catch (error) {
  console.error(error instanceof ServiceError ? error.message : 'Could not review the records: ' + (error as Error).message);
  process.exitCode = 1;
} finally {
  store.close();
}
