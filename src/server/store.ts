import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const COLLECTIONS = ['looks', 'products', 'fitchecks', 'tryons', 'settings'] as const;
export type CollectionName = (typeof COLLECTIONS)[number];

export interface StoreRow<T = unknown> {
  id: string;
  data: T;
  updated: number;
}

interface RawDbRow {
  id: string;
  data: string;
  updated: number;
}

export class InvalidRecord extends Error {}

function validateCollection(collection: unknown): asserts collection is CollectionName {
  if (typeof collection !== 'string' || !(COLLECTIONS as readonly string[]).includes(collection)) {
    throw new InvalidRecord('Invalid collection');
  }
}

function validate(collection: unknown, id: unknown): asserts id is string {
  validateCollection(collection);
  if (typeof id !== 'string' || !id || id.length > 512 || id.includes('\0')) {
    throw new InvalidRecord('Invalid id');
  }
}

function decode<T = unknown>(row: RawDbRow | undefined): StoreRow<T> | undefined {
  return row ? { ...row, data: JSON.parse(row.data) as T } : undefined;
}

export interface StudioStore {
  /** Shared with the clothing service, so there is one private database. */
  readonly db: DatabaseSync;
  get<T = unknown>(collection: string, id: string): StoreRow<T> | undefined;
  put<T = unknown>(collection: string, id: unknown, data: T, updated: unknown): StoreRow<T> | undefined;
  list<T = unknown>(collection: string): Array<StoreRow<T>>;
  remove(collection: string, id: string): void;
  importMany(batch: unknown): void;
  close(): void;
}

export function openStore(directory: string): StudioStore {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'studio.db');
  closeSync(openSync(file, 'a', 0o600));
  chmodSync(file, 0o600);

  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT, id TEXT, data TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY(collection,id)
    )`);

  const select = db.prepare('SELECT id,data,updated FROM records WHERE collection=? AND id=?');
  const upsert = db.prepare(`INSERT INTO records VALUES (?,?,?,?)
    ON CONFLICT(collection,id) DO UPDATE SET data=excluded.data, updated=excluded.updated
    WHERE excluded.updated > records.updated`);

  function get<T = unknown>(collection: string, id: string): StoreRow<T> | undefined {
    validate(collection, id);
    return decode<T>(select.get(collection, id) as RawDbRow | undefined);
  }

  function put<T = unknown>(
    collection: string,
    id: unknown,
    data: T,
    updated: unknown,
  ): StoreRow<T> | undefined {
    validate(collection, id);
    const json = JSON.stringify(data);
    if (
      !json ||
      Buffer.byteLength(json) > 2 * 1024 * 1024 ||
      typeof updated !== 'number' ||
      !Number.isSafeInteger(updated) ||
      updated < 0
    ) {
      throw new InvalidRecord('Invalid data or timestamp');
    }
    upsert.run(collection, id, json, updated);
    return get<T>(collection, id);
  }

  return {
    db,
    get,
    put,
    list<T = unknown>(collection: string): Array<StoreRow<T>> {
      validateCollection(collection);
      const rows = db
        .prepare('SELECT id,data,updated FROM records WHERE collection=? ORDER BY rowid')
        .all(collection) as unknown as RawDbRow[];
      return rows.map((row) => decode<T>(row)!);
    },
    remove(collection: string, id: string): void {
      validate(collection, id);
      db.prepare('DELETE FROM records WHERE collection=? AND id=?').run(collection, id);
    },
    importMany(batch: unknown): void {
      if (!batch || typeof batch !== 'object' || Array.isArray(batch)) {
        throw new InvalidRecord('Invalid batch');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [collection, rows] of Object.entries(batch as Record<string, unknown>)) {
          validateCollection(collection);
          if (!Array.isArray(rows)) throw new InvalidRecord('Expected records');
          for (const row of rows as Array<{ id?: unknown; data?: unknown; updated?: unknown }>) {
            put(collection, row?.id, row?.data, row?.updated);
          }
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close(),
  };
}
