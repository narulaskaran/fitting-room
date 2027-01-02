// node dist/server/list-review.js plan|apply|apply -
// `apply -` reads the reviewed file from standard input.
// Lets the person look over older clothing records before they join the shared list.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Core } from './service/core.js';
import { applyPlan, buildPlan, type Plan } from './service/review.js';
import { ServiceError } from './service/schema.js';
import { openStore } from './store.js';

// Relative folder settings mean the same here as in the server, which runs from the app's root.
process.chdir(fileURLToPath(new URL('../..', import.meta.url)));

const stop = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [action, ...extra] = process.argv.slice(2);
const piped = action === 'apply' && extra.length === 1 && extra[0] === '-';
if (!['plan', 'apply'].includes(action) || (extra.length && !piped)) stop('Usage: list-review.js plan | apply | apply -');
const dir = process.env.FITTING_ROOM_DATA ? resolve(process.env.FITTING_ROOM_DATA) : stop('Set FITTING_ROOM_DATA to the studio’s data directory. The demo has nothing to review.');
if (!existsSync(join(dir, 'studio.db'))) stop('No studio data there yet. Start the studio once first.');

const where = { dir, notesDir: resolve(process.env.FITTING_ROOM_NOTES_DIR || join(dir, 'notes')), label: process.env.FITTING_ROOM_NOTES_LABEL || 'your notes' };
const file = join(dir, 'list-review.json');
const store = openStore(dir);
try {
  const core = new Core(store.db);
  if (action === 'plan') {
    if (existsSync(file)) {
      const old = JSON.parse(readFileSync(file, 'utf8')) as Plan;
      // One with no rows holds no decisions, so nothing is lost by replacing it.
      if (old.rows?.length !== 0 && !(core.ready && core.meta('review.' + old.plan))) stop(`A review is already waiting at ${file}. Apply it, or delete it to start over.`);
      rmSync(file);
    }
    const { plan } = await buildPlan(core, store, where);
    for (const source of plan.sources) console.log(`${source.name}: ${source.state} (${source.entries})`);
    if (!plan.rows.length) console.log(`Nothing new to review. ${plan.reviewed_before} already decided.`);
    writeFileSync(file, JSON.stringify(plan, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    const count = (decision: string) => plan.rows.filter((r) => r.decision === decision).length;
    console.log(`Wrote ${file}: ${count('create')} to add, ${count('defer')} left for you to decide. Nothing else changed.`);
    console.log('Read it, set each "decision" to create, link, skip or defer, then run: list-review.js apply');
  } else {
    if (!piped && !existsSync(file)) stop('Nothing to apply. Run: list-review.js plan');
    // The waiting file is never written here. It may hold a different review than the one piped in.
    const result = await applyPlan(core, store, where, JSON.parse(readFileSync(piped ? 0 : file, 'utf8')) as Plan);
    console.log(`${result.replayed ? 'Already applied' : 'Applied'}: ${result.created} added, ${result.linked} linked, ${result.skipped} skipped, ${result.unresolved} left undecided.`);
    console.log(`A backup from just before is in ${join(dir, 'backups', result.backup)}`);
  }
} catch (error) {
  console.error(error instanceof ServiceError ? error.message : 'Could not review the records: ' + (error as Error).message);
  process.exitCode = 1;
} finally {
  store.close();
}
