import { DatabaseSync } from 'node:sqlite';
import { chmodSync, closeSync, openSync } from 'node:fs';
import { join } from 'node:path';

export class InvalidRecord extends Error {}
function validateCollection(collection) {
  if (!['looks', 'products', 'fitchecks', 'tryons', 'settings'].includes(collection))
    throw new InvalidRecord('Invalid collection');
}
function validate(collection, id) {
  validateCollection(collection);
  if (typeof id !== 'string' || !id || id.length > 512 || id.includes('\0'))
    throw new InvalidRecord('Invalid id');
}
const decode = (row) => row && { ...row, data: JSON.parse(row.data) };

export function openStore(directory) {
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
  function get(collection, id) {
    validate(collection, id);
    return decode(select.get(collection, id));
  }
  function put(collection, id, data, updated) {
    validate(collection, id);
    const json = JSON.stringify(data);
    if (!json || Buffer.byteLength(json) > 2 * 1024 * 1024 || !Number.isSafeInteger(updated) || updated < 0)
      throw new InvalidRecord('Invalid data or timestamp');
    upsert.run(collection, id, json, updated);
    return get(collection, id);
  }
  return {
    get,
    put,
    list(collection) {
      validateCollection(collection);
      return db
        .prepare('SELECT id,data,updated FROM records WHERE collection=? ORDER BY rowid')
        .all(collection)
        .map(decode);
    },
    remove(collection, id) {
      validate(collection, id);
      db.prepare('DELETE FROM records WHERE collection=? AND id=?').run(collection, id);
    },
    importMany(batch) {
      if (!batch || typeof batch !== 'object' || Array.isArray(batch))
        throw new InvalidRecord('Invalid batch');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [collection, rows] of Object.entries(batch)) {
          validateCollection(collection);
          if (!Array.isArray(rows)) throw new InvalidRecord('Expected records');
          for (const row of rows) put(collection, row?.id, row?.data, row?.updated);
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
