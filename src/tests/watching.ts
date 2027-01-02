// A studio's watches with a fake clock and a made-up store.
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { startList } from '../server/service/access.js';
import { Checker } from '../server/service/checker.js';
import { type Call, Core, type Row } from '../server/service/core.js';
import { findOffer, type Target, UnknownOffer } from '../server/service/offers.js';
import { execute } from '../server/service/operations.js';
import { group, page, URL_, variant } from './pages.js';
import { scratch } from './studio.js';

export const MINUTE = 60_000;
let keys = 0;
export const nextKey = (): number => ++keys;

export function lab(t: TestContext, { file = '', from = Date.UTC(2030, 0, 1) } = {}) {
  const db = new DatabaseSync(file || join(scratch(t), 'studio.db'));
  db.exec('PRAGMA busy_timeout=5000');
  t.after(() => db.close());
  let time = from;
  const core = new Core(db, () => time);
  startList(core, () => []);
  const store = { price: '80.00', stock: 'InStock', fail: '', requests: 0 };
  const source = async (target: Target) => {
    store.requests++;
    if (store.fail) throw new UnknownOffer(store.fail as 'blocked');
    return findOffer(page(group([variant('11', 'Black', 'M', store.price, store.stock, store.price ? {} : { price: null }), variant('13', 'White', 'M', '1.00')])), URL_, target);
  };
  let checker = new Checker(core, source);
  const call = (extra: Partial<Call> = {}): Call => ({ client: 'agent-a', source: 'http', requestId: 'k' + ++keys, ...extra });
  const run = (name: string, args: Row = {}, extra: Partial<Call> = {}) => execute(core, name, call(extra), args) as any;
  const item = run('create_item', { name: 'Plain Tee', url: URL_, options: { Color: 'Black', Size: 'M' } }).id as string;
  const create = (extra: Row = {}) => run('create_watch', { item_id: item, item_revision: run('get_item', { id: item }).revision, currency: 'USD', max_minor: 7500, ...extra });
  const advance = async (minutes: number) => {
    time += minutes * MINUTE;
    checker.tick();
    await checker.idle();
  };
  const watch = (id: string) => run('get_watch', { id });
  const edit = (id: string, args: Row) => run('update_watch', { id, ...args }, { expectedRevision: watch(id).revision });
  /** A confirmed watch that has already run its first active check. */
  const active = async (extra: Row = {}) => {
    const { id } = create(extra);
    await advance(0);
    edit(id, { confirm: { product_id: 'g1', variant_id: '11' } });
    await advance(0);
    return id as string;
  };
  const events = (type: string, after = 0) => (run('list_alerts', { after }).alerts as any[]).filter((a) => a.type === type);
  const alerts = (after = 0) => events('price.qualified', after);
  const incidents = () => events('watch.degraded');
  return { core, store, run, item, create, advance, watch, edit, active, alerts, incidents, source, restart: () => (checker = new Checker(new Core(db, () => time), source)) };
}
