import type { FitCheckRecord, FitHistoryRow, SavedLook, SavedShape, StoredProduct, StoredRefs } from '../shared/types.js';

const SETTING_KEYS = { measurements: 'measurements-v1', bodyShape: 'body-shape-v1' } as const;
type SettingId = keyof typeof SETTING_KEYS;

const LOCAL_TRYONS_KEY = 'studio-tryons-v1';
const MIGRATED_KEY = 'server-migrated-v1';
const SHELF_COLLECTIONS = ['looks', 'products', 'fitchecks'] as const;

export type ShelfCollection = (typeof SHELF_COLLECTIONS)[number];
type AllCollections = ShelfCollection | 'settings' | 'tryons';
type ShelfMethod = 'count' | 'get' | 'getAll' | 'put' | 'delete';

interface StoreRow<T = unknown> {
  id: string;
  data: T;
  updated: number;
}

const keyOf = (name: ShelfCollection, data: { url?: string; id?: number | string }): string =>
  String(name === 'products' ? data.url : data.id);

const readLocal = <T = unknown>(key: string): T | null =>
  JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;

const newId = (): string => crypto.getRandomValues(new Uint32Array(4)).join('-');

let db: Promise<IDBDatabase> | undefined;
let cache: Record<AllCollections, Map<string, StoreRow>> | undefined;
let onFail: ((message: string) => void) | undefined;

function openBrowser(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('fitting-room', 3);
    open.onupgradeneeded = () => {
      const d = open.result;
      if (!d.objectStoreNames.contains('looks')) d.createObjectStore('looks', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('products')) d.createObjectStore('products', { keyPath: 'url' });
      if (!d.objectStoreNames.contains('fitchecks')) d.createObjectStore('fitchecks', { keyPath: 'id' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function browserShelf<T = unknown>(
  method: ShelfMethod,
  arg: unknown,
  name: ShelfCollection,
): Promise<T> {
  db ??= openBrowser();
  const tx = (await db).transaction(name, 'readwrite');
  const os = tx.objectStore(name);
  let req: IDBRequest;
  switch (method) {
    case 'count':
      req = os.count();
      break;
    case 'get':
      req = os.get(arg as IDBValidKey);
      break;
    case 'getAll':
      req = os.getAll();
      break;
    case 'put':
      req = os.put(arg);
      break;
    case 'delete':
      req = os.delete(arg as IDBValidKey);
      break;
  }
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(req.result as T);
    tx.onabort = () => reject(tx.error);
  });
}

class Refused extends Error {}

async function request<T = unknown>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const response = await fetch('/api/store/' + path, {
    method,
    headers: { 'X-Studio': '1', 'Content-Type': 'application/json' },
    body: data !== undefined ? JSON.stringify(data) : undefined,
  });
  if (response.status === 409) throw new Refused('Changed elsewhere');
  if (!response.ok) throw new Error('Storage unavailable');
  if (response.status !== 204) return response.json() as Promise<T>;
  return undefined as T;
}

function legacy(id: string, data: Record<string, unknown> | unknown): StoreRow {
  const obj = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const updated = obj.updatedAt ?? obj.savedAt ?? obj.at;
  return { id, data, updated: typeof updated === 'number' && Number.isSafeInteger(updated) ? updated : 0 };
}

async function migrate(base: number): Promise<void> {
  if (localStorage.getItem(MIGRATED_KEY)) return;
  const batch: Record<AllCollections, StoreRow[]> = {
    settings: [],
    tryons: [],
    looks: [],
    products: [],
    fitchecks: [],
  };
  for (const [id, key] of Object.entries(SETTING_KEYS)) {
    const data = readLocal(key);
    if (data) batch.settings.push(legacy(id, data));
  }
  // Keep ids stable if the upload succeeds but its response is lost.
  const prefix = localStorage.getItem('tryon-origin') || newId();
  const rows = readLocal<FitHistoryRow[]>(LOCAL_TRYONS_KEY) || [];
  if (rows.length) localStorage.setItem('tryon-origin', prefix);
  batch.tryons = rows.map((data, i) => legacy(prefix + '-' + i, data));
  for (const name of SHELF_COLLECTIONS) {
    const items = await browserShelf<Array<Record<string, unknown>>>('getAll', undefined, name);
    batch[name] = items.map((data) => {
      if (name === 'looks') {
        for (const item of (data as unknown as SavedLook).look) {
          const row = item.ref != null ? batch.tryons[item.ref - base] : undefined;
          if (item.ref != null && row) {
            item.tryonRef = row.id;
            delete item.ref;
          }
        }
      }
      return legacy(keyOf(name, data as { url?: string; id?: number | string }), data);
    });
  }
  if (!Object.values(batch).some((r) => r.length)) return;
  await request('import', 'POST', batch);
  localStorage.setItem(MIGRATED_KEY, '1');
}

export const tryonIds: string[] = [];

export async function initialize(
  server: boolean,
  base: number,
  onFailure: (message: string) => void,
): Promise<FitHistoryRow[]> {
  onFail = onFailure;
  if (!server) return readLocal<FitHistoryRow[]>(LOCAL_TRYONS_KEY) || [];
  try {
    await migrate(base);
  } catch (error) {
    onFailure(error instanceof Refused
      ? 'This browser holds older sizing records. Sizing has moved into the studio, so they were not imported.'
      : 'Browser import incomplete. Reload to retry.');
  }
  const nextCache = {} as Record<AllCollections, Map<string, StoreRow>>;
  await Promise.all(
    ([...SHELF_COLLECTIONS, 'settings', 'tryons'] as const).map(async (name) => {
      const rows = await request<StoreRow[]>(name);
      nextCache[name] = new Map(rows.map((row) => [row.id, row]));
    }),
  );
  cache = nextCache;
  confirmed.clear();
  for (const [name, rows] of Object.entries(nextCache)) for (const row of rows.values()) confirmed.set(name + '/' + row.id, row.updated);
  tryonIds.length = 0;
  tryonIds.push(...cache.tryons.keys());
  return Array.from(cache.tryons.values(), (row) => row.data as FitHistoryRow);
}

let lastWrite = 0;
/** What the server last confirmed for each record, which is what the next save replaces. */
const confirmed = new Map<string, number>();
const writes = new Map<string, Promise<void>>();

const stamp = (after = 0): number => (lastWrite = Math.max(Date.now(), lastWrite + 1, after + 1));

/** Saves of one record go one at a time, so each names the version before it. */
function inTurn(key: string, save: () => Promise<void>): Promise<void> {
  const job = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(save);
  writes.set(key, job);
  return job.finally(() => {
    if (writes.get(key) === job) writes.delete(key);
  });
}

function keep(name: AllCollections, id: string, row: StoreRow): void {
  confirmed.set(name + '/' + id, row.updated);
  if ((cache![name].get(id)?.updated ?? 0) <= row.updated) cache![name].set(id, row);
}

function put(name: AllCollections, id: string, data: unknown): Promise<void> {
  if (!cache) return Promise.resolve();
  const key = name + '/' + id;
  const value = structuredClone(data);
  const wanted = stamp(confirmed.get(key));
  // Read back right away, before the server has answered.
  if (name === 'settings') cache.settings.set(id, { id, data: value, updated: wanted });
  return inTurn(key, async () => {
    const expected = confirmed.get(key) ?? 0;
    const updated = wanted > expected ? wanted : stamp(expected);
    const row = await request<StoreRow>(name + '/' + encodeURIComponent(id), 'PUT', { data: value, updated, expected });
    keep(name, id, row);
    if (row.updated !== updated) throw new Error('Newer version saved elsewhere');
  });
}

/** A fit check and its try-on are saved together or not at all. */
export async function saveCheck(check: FitCheckRecord, records: FitHistoryRow[], record: FitHistoryRow): Promise<void> {
  if (!cache) {
    await shelf('put', check, 'fitchecks');
    records.push(record);
    localStorage.setItem(LOCAL_TRYONS_KEY, JSON.stringify(records));
    return;
  }
  const id = String(check.id);
  const tryon = (tryonIds[records.length] ??= newId());
  const updated = stamp(confirmed.get('fitchecks/' + id));
  const row = await request<StoreRow & { tryon: StoreRow }>('fitchecks/' + encodeURIComponent(id), 'PUT', {
    data: check, updated, expected: confirmed.get('fitchecks/' + id) ?? 0, tryon: { id: tryon, data: record, updated: stamp() },
  });
  const { tryon: saved, ...own } = row;
  keep('fitchecks', id, own);
  keep('tryons', tryon, saved);
  records.push(record);
}

const saveFailed = (): void => onFail?.('Could not save changes. Reload and try again.');

export function saveTryon(records: FitHistoryRow[], index: number): void {
  if (!cache) {
    localStorage.setItem(LOCAL_TRYONS_KEY, JSON.stringify(records));
    return;
  }
  const id = (tryonIds[index] ??= newId());
  put('tryons', id, records[index]).catch(saveFailed);
}

function setting<T>(id: SettingId): T | null {
  if (cache) {
    const data = cache.settings.get(id)?.data;
    return data !== undefined ? (structuredClone(data) as T) : null;
  }
  return readLocal<T>(SETTING_KEYS[id]);
}

function setSetting(id: SettingId, data: unknown): void {
  if (!cache) {
    localStorage.setItem(SETTING_KEYS[id], JSON.stringify(data));
    return;
  }
  put('settings', id, data).catch(saveFailed);
}

export const refs = (): StoredRefs => setting<StoredRefs>('measurements') || {};
export const storeRefs = (data: StoredRefs): void => setSetting('measurements', data);
export const savedShape = (): SavedShape | null => setting<SavedShape>('bodyShape');
export const storeShape = (data: SavedShape): void => setSetting('bodyShape', data);

export interface ShelfItemMap {
  looks: SavedLook;
  products: StoredProduct;
  fitchecks: FitCheckRecord;
}

export async function shelf(method: 'count', arg?: undefined, name?: ShelfCollection): Promise<number>;
export async function shelf<K extends ShelfCollection = 'looks'>(
  method: 'get',
  arg: string | number,
  name?: K,
): Promise<ShelfItemMap[K] | undefined>;
export async function shelf<K extends ShelfCollection = 'looks'>(
  method: 'getAll',
  arg?: undefined,
  name?: K,
): Promise<Array<ShelfItemMap[K]>>;
export async function shelf<K extends ShelfCollection = 'looks'>(
  method: 'put',
  arg: ShelfItemMap[K],
  name?: K,
): Promise<void>;
export async function shelf(
  method: 'delete',
  arg: string | number,
  name?: ShelfCollection,
): Promise<void>;
export async function shelf(
  method: ShelfMethod,
  arg?: unknown,
  name: ShelfCollection = 'looks',
): Promise<unknown> {
  if (!cache) return browserShelf(method, arg, name);
  const rows = cache[name];
  if (method === 'count') return rows.size;
  if (method === 'get') {
    const data = rows.get(String(arg))?.data;
    return data !== undefined ? structuredClone(data) : undefined;
  }
  if (method === 'getAll') {
    const all = Array.from(rows.values(), (row) => structuredClone(row.data) as { id?: number });
    return name === 'products' ? all : all.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  }
  if (method === 'put') {
    return put(name, keyOf(name, arg as { url?: string; id?: number | string }), arg);
  }
  if (method === 'delete') {
    await request(name + '/' + encodeURIComponent(String(arg)), 'DELETE');
    rows.delete(String(arg));
    confirmed.delete(name + '/' + String(arg));
  }
}

export async function removeSaved(id: string | number, name: ShelfCollection = 'looks'): Promise<boolean> {
  try {
    await shelf('delete', id, name);
    return true;
  } catch {
    onFail?.('Could not delete. Please try again.');
    return false;
  }
}
