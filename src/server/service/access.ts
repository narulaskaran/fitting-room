// Whether agents may use the shared list. Off until the person turns it on from
// the machine itself. No web address can change this, so no page or agent can.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Core } from './core.js';
import { ServiceError } from './schema.js';

export const listStarted = (core: Core): boolean => Boolean(core.meta('cutover.list'));
export const agentsAllowed = (core: Core): boolean => listStarted(core) && core.meta('agents') === true;

/** Older clothing records that an empty list would leave behind. */
export function olderRecords(dir: string, db: DatabaseSync, notesDir = join(dir, 'notes')): string[] {
  const found = ['fit.json', 'notes-profile.json'].filter((name) => existsSync(join(dir, name)));
  if (existsSync(notesDir) && readdirSync(notesDir).some((name) => /\.(md|txt)$/i.test(name) && !name.startsWith('.'))) found.push('notes');
  // Deleted try-ons stay behind as empty rows, which hold nothing to review.
  const saved = db.prepare("SELECT 1 FROM records WHERE collection=? AND data NOT IN ('[]','{}','null') LIMIT 1");
  if (saved.get('tryons')) found.push('saved try-ons');
  if (saved.get('fitchecks')) found.push('saved fit checks');
  return found;
}

/** Starts an empty list, unless older records would be left behind. Agents stay shut out. */
export function startList(core: Core, older: () => string[]): void {
  // Checked and started under one write lock, so nothing can appear in between.
  core.transaction(() => {
    if (listStarted(core)) return;
    const found = older();
    if (found.length) {
      throw new ServiceError(409, 'review_first', `This studio already has clothing records (${found.join(', ')}). Review them first with list-review.js plan. Nothing was changed.`);
    }
    core.install();
    core.setMeta('cutover.list', { from: 'empty', at: core.iso() });
  });
}

/** Turning access on starts an empty list the first time. Turning it off keeps every record. */
export function setAgents(core: Core, on: boolean, older: () => string[]): void {
  if (on) startList(core, older);
  if (listStarted(core)) core.setMeta('agents', on);
}
