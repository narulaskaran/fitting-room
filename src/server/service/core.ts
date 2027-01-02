// Transactions, receipts, revisions and activity for the clothing service.
// Every command from the studio, HTTP and MCP goes through `mutate`.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { ServiceError } from './schema.js';

export type Row = Record<string, unknown>;

/** Who is calling. The client id is an unverified label used to group retries. */
export interface Call {
  client: string;
  source: 'studio' | 'http' | 'mcp';
  requestId?: string;
  expectedRevision?: number;
}

export interface Receipt {
  id: string;
  revision: number;
  replayed: boolean;
  [extra: string]: unknown;
}

export interface Doc<T = Row> {
  seq: number;
  id: string;
  revision: number;
  data: T;
  created_at: string;
  updated_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS svc_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS svc_docs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL, parent TEXT,
  revision INTEGER NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(kind, id));
CREATE INDEX IF NOT EXISTS svc_docs_parent ON svc_docs(kind, parent);
CREATE TABLE IF NOT EXISTS svc_receipts (
  client TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY(client, key));
CREATE TABLE IF NOT EXISTS svc_activity (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL, operation TEXT NOT NULL,
  client TEXT NOT NULL, source TEXT NOT NULL, fields TEXT NOT NULL, from_revision INTEGER, to_revision INTEGER NOT NULL,
  at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS svc_activity_id ON svc_activity(kind, id);
CREATE TABLE IF NOT EXISTS svc_attempts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, watch_id TEXT NOT NULL, config INTEGER NOT NULL,
  lease INTEGER, queued_at INTEGER NOT NULL, started_at INTEGER, deadline INTEGER, finished_at INTEGER,
  outcome TEXT NOT NULL, reason TEXT, evidence TEXT);
CREATE INDEX IF NOT EXISTS svc_attempts_watch ON svc_attempts(watch_id, seq);
CREATE TABLE IF NOT EXISTS svc_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, watch_id TEXT NOT NULL,
  at INTEGER NOT NULL, data TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE, ended_at INTEGER, ended_reason TEXT);
CREATE TABLE IF NOT EXISTS svc_deliveries (
  event_id TEXT PRIMARY KEY, generation INTEGER NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL, next_at INTEGER NOT NULL,
  deadline INTEGER NOT NULL, lease_until INTEGER, last_error TEXT, updated_at INTEGER NOT NULL);
`;

export class Core {
  readonly db: DatabaseSync;
  readonly now: () => number;
  private installed = false;
  private depth = 0;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    // Another connection may be in the middle of a write.
    db.exec('PRAGMA busy_timeout=5000');
    // A list started by an earlier version gains the tables added since.
    if (this.ready) db.exec(SCHEMA);
  }

  /** Tables appear only once the person starts a shared list, so an untouched studio stays untouched. */
  install(): void {
    this.transaction(() => {
      this.db.exec(SCHEMA);
      this.run('INSERT OR IGNORE INTO svc_meta VALUES (?,?)', 'instance', JSON.stringify({ id: randomUUID(), key: randomBytes(32).toString('base64') }));
    });
    this.installed = true;
  }

  /** Looked up until true, because the list can be started by another process while the studio runs. */
  get ready(): boolean {
    this.installed ||= Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='svc_meta'").get());
    return this.installed;
  }

  iso(at = this.now()): string {
    return new Date(at).toISOString();
  }

  get(sql: string, ...args: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...args) as Row | undefined;
  }
  all(sql: string, ...args: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...args) as Row[];
  }
  run(sql: string, ...args: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...args).changes);
  }

  transaction<T>(work: () => T): T {
    if (this.depth) return work();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      // The tables themselves may have just been undone, so look for them again.
      this.installed = false;
      throw error;
    } finally {
      this.depth--;
    }
  }

  meta<T>(key: string): T | undefined {
    if (!this.ready) return undefined;
    const row = this.get('SELECT value FROM svc_meta WHERE key=?', key);
    return row ? (JSON.parse(row.value as string) as T) : undefined;
  }

  setMeta(key: string, value: unknown): void {
    this.run('INSERT INTO svc_meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
  }

  /** Keyed digest: receipts and cursors never expose what was submitted. */
  digest(value: unknown): string {
    const key = Buffer.from(this.meta<{ key: string }>('instance')!.key, 'base64');
    return createHmac('sha256', key).update(JSON.stringify(canonical(value))).digest('base64url');
  }

  // ---------- Documents ----------

  private decode<T>(row: Row | undefined): Doc<T> | undefined {
    return row ? ({ ...row, data: JSON.parse(row.data as string) } as unknown as Doc<T>) : undefined;
  }

  doc<T = Row>(kind: string, id: string): Doc<T> | undefined {
    return this.decode<T>(this.get('SELECT * FROM svc_docs WHERE kind=? AND id=?', kind, id));
  }
  require<T = Row>(kind: string, id: string): Doc<T> {
    const doc = this.doc<T>(kind, id);
    if (!doc) throw new ServiceError(404, 'not_found', `No ${kind} with that id`);
    return doc;
  }
  docs<T = Row>(kind: string, parent?: string): Array<Doc<T>> {
    const rows = parent
      ? this.all('SELECT * FROM svc_docs WHERE kind=? AND parent=? ORDER BY seq', kind, parent)
      : this.all('SELECT * FROM svc_docs WHERE kind=? ORDER BY seq', kind);
    return rows.map((r) => this.decode<T>(r)!);
  }
  create<T>(kind: string, id: string, data: T, parent: string | null = null): Doc<T> {
    const at = this.iso();
    this.run('INSERT INTO svc_docs(kind,id,parent,revision,data,created_at,updated_at) VALUES (?,?,?,1,?,?,?)', kind, id, parent, JSON.stringify(data), at, at);
    return this.doc<T>(kind, id)!;
  }
  /** Save a new revision, unless the record moved on since `doc` was read. */
  save<T>(kind: string, doc: Doc<T>): Doc<T> {
    const next = { ...doc, revision: doc.revision + 1, updated_at: this.iso() };
    const changed = this.run(
      'UPDATE svc_docs SET data=?, revision=?, updated_at=? WHERE kind=? AND id=? AND revision=?',
      JSON.stringify(doc.data), next.revision, next.updated_at, kind, doc.id, doc.revision,
    );
    if (!changed) throw this.conflict(this.require(kind, doc.id).revision);
    return next;
  }

  /** Record progress on a document without a new revision, so nobody's pending edit turns stale. */
  touch<T>(kind: string, doc: Doc<T>): void {
    this.run('UPDATE svc_docs SET data=? WHERE kind=? AND id=?', JSON.stringify(doc.data), kind, doc.id);
  }

  // ---------- Commands ----------

  conflict(current: number): ServiceError {
    return new ServiceError(412, 'revision_conflict', 'This record changed. Read it again before editing.', { current_revision: current });
  }
  expect(call: Call, doc: { revision: number }): void {
    if (call.expectedRevision === undefined) {
      throw new ServiceError(428, 'revision_required', 'Send the revision you last read', { current_revision: doc.revision });
    }
    if (call.expectedRevision !== doc.revision) throw this.conflict(doc.revision);
  }

  /** Run one logical change. An identical retry returns the first receipt, even after later edits. */
  mutate(operation: string, call: Call, args: unknown, work: () => { id: string; revision: number; [extra: string]: unknown }): Receipt {
    if (!call.client) throw new ServiceError(400, 'client_required', 'Identify this client with a stable client id');
    if (!call.requestId) throw new ServiceError(400, 'request_key_required', 'Send a fresh request key with every change');
    return this.transaction(() => {
      const digest = this.digest({ operation, args, revision: call.expectedRevision ?? null });
      const prior = this.get('SELECT digest,result FROM svc_receipts WHERE client=? AND key=?', call.client, call.requestId!);
      if (prior) {
        if (prior.digest !== digest) {
          throw new ServiceError(409, 'key_reused', 'This request key was already used for a different change');
        }
        return { ...(JSON.parse(prior.result as string) as Receipt), replayed: true };
      }
      const result = { ...work(), replayed: false };
      this.run('INSERT INTO svc_receipts VALUES (?,?,?,?,?)', call.client, call.requestId!, digest, JSON.stringify(result), this.iso());
      return result;
    });
  }

  /** `fields` holds names, plus before/after values only for plain yes/no facts. */
  activity(kind: string, id: string, operation: string, call: Call, fields: Record<string, unknown>, from: number | null, to: number): void {
    this.run(
      'INSERT INTO svc_activity(kind,id,operation,client,source,fields,from_revision,to_revision,at) VALUES (?,?,?,?,?,?,?,?,?)',
      kind, id, operation, call.client, call.source, JSON.stringify(fields), from, to, this.iso(),
    );
  }
  history(kind: string, id: string, limit = 50): Row[] {
    return this.all('SELECT seq,operation,client,source,fields,from_revision,to_revision,at FROM svc_activity WHERE kind=? AND id=? ORDER BY seq DESC LIMIT ?', kind, id, limit).map(
      (r) => ({ ...r, seq: undefined, fields: JSON.parse(r.fields as string) }),
    );
  }

  // ---------- Paging ----------

  page<T extends { seq: number }>(rows: T[], call: Call, query: Row): { rows: T[]; next_cursor: string | null } {
    const { cursor, limit = 25, ...filters } = query as { cursor?: string; limit?: number };
    const bound = this.digest({ filters, client: call.client }).slice(0, 16);
    let after = 0;
    if (cursor) {
      const [seq, mark, sign] = cursor.split('.');
      if (mark !== bound || sign !== this.digest([seq, mark]).slice(0, 12)) {
        throw new ServiceError(400, 'invalid_cursor', 'This cursor belongs to a different query');
      }
      after = parseInt(seq, 36);
    }
    const rest = rows.filter((r) => r.seq > after);
    const shown = rest.slice(0, limit);
    const last = shown.at(-1)?.seq.toString(36);
    return { rows: shown, next_cursor: rest.length > shown.length && last ? `${last}.${bound}.${this.digest([last, bound]).slice(0, 12)}` : null };
  }
}

export const newId = (prefix: string): string => prefix + '_' + randomUUID().replaceAll('-', '');

export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

/** Changed field names. Yes/no facts keep their values, everything else stays out of the log. */
export function changes(before: Row, after: Row): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[key] ?? null;
    const b = after[key] ?? null;
    if (JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))) continue;
    const plain = (v: unknown) => v === null || typeof v === 'boolean';
    out[key] = plain(a) && plain(b) ? [a, b] : true;
  }
  return out;
}
