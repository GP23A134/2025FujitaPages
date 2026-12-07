function browserLocalStorage() {
  try { return globalThis.localStorage; } catch { return null; }
}

export function createBrowserKeyValueStore(storage = browserLocalStorage()) {
  return Object.freeze({
    get(key) {
      try { return storage?.getItem(key) ?? null; } catch { return null; }
    },
    set(key, value) {
      try { storage?.setItem(key, String(value)); return Boolean(storage); } catch { return false; }
    },
    remove(key) {
      try { storage?.removeItem(key); return Boolean(storage); } catch { return false; }
    }
  });
}

function browserSessionStorage() {
  try { return globalThis.sessionStorage; } catch { return null; }
}

export function createBrowserSessionKeyValueStore(storage = browserSessionStorage()) {
  return createBrowserKeyValueStore(storage);
}

const WORK_DB_NAME = 'classEditorChatNextWorkState';
const WORK_DB_VERSION = 1;
const WORK_STORE_NAME = 'records';
const WORK_STATE_STORAGE_KEY = 'classEditorChatNextWorkState-v2';
const WORK_RUNTIME_ID = globalThis.crypto?.randomUUID?.()
  || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function getBrowserWorkStateStorageKey() {
  return `${WORK_STATE_STORAGE_KEY}:${WORK_RUNTIME_ID}`;
}

export function getBrowserWorkStateStorageKeyPrefix() {
  return `${WORK_STATE_STORAGE_KEY}:`;
}

export function createBrowserIndexedDbKeyValueStore(indexedDb = globalThis.indexedDB) {
  let databasePromise;
  const openDatabase = () => {
    if (!indexedDb) return Promise.reject(new Error('IndexedDBを利用できません。'));
    if (!databasePromise) {
      const opening = new Promise((resolve, reject) => {
        let request;
        let settled = false;
        try { request = indexedDb.open(WORK_DB_NAME, WORK_DB_VERSION); }
        catch (error) { settled = true; reject(error); return; }
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(WORK_STORE_NAME)) database.createObjectStore(WORK_STORE_NAME);
        };
        request.onsuccess = () => {
          if (settled) {
            request.result.close();
            return;
          }
          settled = true;
          resolve(request.result);
        };
        request.onerror = () => {
          if (settled) return;
          settled = true;
          reject(request.error || new Error('IndexedDBを開けません。'));
        };
        // A blocked open request can still succeed after the older connection closes.
      });
      const trackedOpening = opening.catch((error) => {
        if (databasePromise === trackedOpening) databasePromise = null;
        throw error;
      });
      databasePromise = trackedOpening;
    }
    return databasePromise;
  };
  const run = async (mode, action) => {
    try {
      const database = await openDatabase();
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(WORK_STORE_NAME, mode);
        const store = transaction.objectStore(WORK_STORE_NAME);
        let result;
        try { result = action(store); }
        catch (error) { reject(error); return; }
        transaction.oncomplete = () => resolve(result?.result);
        transaction.onerror = () => reject(transaction.error || new Error('IndexedDBの処理に失敗しました。'));
        transaction.onabort = () => reject(transaction.error || new Error('IndexedDBの処理が中断されました。'));
      });
    } catch (error) {
      if (mode === 'readwrite') return false;
      throw error;
    }
  };
  return Object.freeze({
    get(key) { return run('readonly', (store) => store.get(key)); },
    async keys() { return (await run('readonly', (store) => store.getAllKeys())) || []; },
    async set(key, value) { return (await run('readwrite', (store) => store.put(String(value), key))) !== false; },
    async remove(key) { return (await run('readwrite', (store) => store.delete(key))) !== false; }
  });
}
