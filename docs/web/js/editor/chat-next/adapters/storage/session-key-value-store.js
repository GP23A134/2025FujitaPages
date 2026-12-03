export function createSessionKeyValueStore() {
  const values = new Map();
  return Object.freeze({
    get(key) { return values.has(key) ? values.get(key) : null; },
    set(key, value) { values.set(key, String(value)); return true; },
    remove(key) { return values.delete(key); }
  });
}
