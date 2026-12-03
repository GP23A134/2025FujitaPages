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
