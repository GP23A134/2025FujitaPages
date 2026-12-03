export function createRecordId(prefix = 'rec') {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') return `${prefix}_${globalThis.crypto.randomUUID()}`;
  } catch { /* Use a local fallback where Web Crypto is unavailable. */ }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}
