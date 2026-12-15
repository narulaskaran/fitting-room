const keys = { measurements: 'measurements-v1', bodyShape: 'body-shape-v1' };
const localKey = 'studio-tryons-v1';
const migrated = 'server-migrated-v1';
const collections = ['looks', 'products', 'fitchecks'];
const keyOf = (name, data) => String(name === 'products' ? data.url : data.id);
const readLocal = (key) => JSON.parse(localStorage.getItem(key) ?? 'null');
const newId = () => crypto.getRandomValues(new Uint32Array(4)).join('-');
let db, cache, failed;
function openBrowser() {
  return new Promise((res, rej) => {
    const open = indexedDB.open('fitting-room', 3);
    open.onupgradeneeded = () => {
      const d = open.result;
      if (!d.objectStoreNames.contains('looks')) d.createObjectStore('looks', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('products')) d.createObjectStore('products', { keyPath: 'url' });
      if (!d.objectStoreNames.contains('fitchecks')) d.createObjectStore('fitchecks', { keyPath: 'id' });
    };
    open.onsuccess = () => res(open.result);
    open.onerror = () => rej(open.error);
  });
}
async function browserShelf(method, arg, name) {
  db ??= openBrowser();
  const store = (await db).transaction(name, 'readwrite');
  const request = store.objectStore(name)[method](arg);
  return new Promise((res, rej) => {
    store.oncomplete = () => res(request.result);
    store.onabort = () => rej(store.error);
  });
}

async function request(path, method = 'GET', data) {
  const response = await fetch('/api/store/' + path, {
    method,
    headers: { 'X-Studio': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw Error('Storage unavailable');
  if (response.status !== 204) return response.json();
}

function legacy(id, data) {
  const updated = data.updatedAt ?? data.savedAt ?? data.at;
  return { id, data, updated: Number.isSafeInteger(updated) ? updated : 0 };
}
async function migrate(base) {
  if (localStorage.getItem(migrated)) return;
  const batch = { settings: [], tryons: [] };
  for (const [id, key] of Object.entries(keys)) {
    const data = readLocal(key);
    if (data) batch.settings.push(legacy(id, data));
  }
  // Keep ids stable if the upload succeeds but its response is lost.
  const prefix = localStorage.getItem('tryon-origin') || newId();
  const rows = readLocal(localKey) || [];
  if (rows.length) localStorage.setItem('tryon-origin', prefix);
  batch.tryons = rows.map((data, i) => legacy(prefix + '-' + i, data));
  for (const name of collections) {
    const items = await browserShelf('getAll', undefined, name);
    batch[name] = items.map((data) => {
      if (name === 'looks')
        for (const item of data.look) {
          const row = batch.tryons[item.ref - base];
          if (item.ref != null && row) {
            item.tryonRef = row.id;
            delete item.ref;
          }
        }
      return legacy(keyOf(name, data), data);
    });
  }
  if (!Object.values(batch).some((rows) => rows.length)) return;
  await request('import', 'POST', batch);
  localStorage.setItem(migrated, '1');
}

export const tryonIds = [];
export async function initialize(server, base, onFailure) {
  failed = onFailure;
  if (!server) return readLocal(localKey) || [];
  try {
    await migrate(base);
  } catch {
    onFailure('Browser import incomplete. Reload to retry.');
  }
  cache = {};
  await Promise.all(
    [...collections, 'settings', 'tryons'].map(async (name) => {
      const rows = await request(name);
      cache[name] = new Map(rows.map((row) => [row.id, row]));
    }),
  );
  tryonIds.push(...cache.tryons.keys());
  return Array.from(cache.tryons.values(), (row) => row.data);
}

let lastWrite = 0;
async function put(name, id, data) {
  const updated = (lastWrite = Math.max(Date.now(), lastWrite + 1));
  if (name === 'settings') cache.settings.set(id, { data: structuredClone(data), updated });
  const row = await request(name + '/' + encodeURIComponent(id), 'PUT', { data, updated });
  if ((cache[name].get(id)?.updated ?? 0) <= row.updated) cache[name].set(id, row);
  if (row.updated !== updated) throw Error('Newer version saved elsewhere');
}
const saveFailed = () => failed('Could not save changes. Reload and try again.');
export function saveTryon(records, index) {
  if (!cache) return localStorage.setItem(localKey, JSON.stringify(records));
  const id = (tryonIds[index] ??= newId());
  put('tryons', id, records[index]).catch(saveFailed);
}
function setting(id) {
  return cache ? structuredClone(cache.settings.get(id)?.data) : readLocal(keys[id]);
}
function setSetting(id, data) {
  if (!cache) return localStorage.setItem(keys[id], JSON.stringify(data));
  put('settings', id, data).catch(saveFailed);
}
export const refs = () => setting('measurements') || {};
export const storeRefs = (data) => setSetting('measurements', data);
export const savedShape = () => setting('bodyShape');
export const storeShape = (data) => setSetting('bodyShape', data);

export async function shelf(method, arg, name = 'looks') {
  if (!cache) return browserShelf(method, arg, name);
  const rows = cache[name];
  if (method === 'count') return rows.size;
  if (method === 'get') return structuredClone(rows.get(String(arg))?.data);
  if (method === 'getAll') {
    const all = Array.from(rows.values(), (row) => structuredClone(row.data));
    return name === 'products' ? all : all.sort((a, b) => a.id - b.id);
  }
  if (method === 'put') return put(name, keyOf(name, arg), arg);
  if (method === 'delete') {
    await request(name + '/' + encodeURIComponent(arg), 'DELETE');
    rows.delete(String(arg));
  }
}
export async function removeSaved(id, name) {
  try {
    await shelf('delete', id, name);
    return true;
  } catch {
    failed('Could not delete. Please try again.');
    return false;
  }
}
