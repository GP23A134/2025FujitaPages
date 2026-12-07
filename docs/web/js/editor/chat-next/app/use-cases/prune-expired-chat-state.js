export const CHAT_STATE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const CHAT_SESSION_STORAGE_KEYS = Object.freeze([
  'classEditorChatNextConversations-v1',
  'classEditorChatNextWorkState-v1'
]);
export const LEGACY_WORK_STORAGE_KEYS = Object.freeze(['classEditorChatNextWorkState-v1']);
export const WORK_STORAGE_KEY_PREFIX = 'classEditorChatNextWorkState-v2:';

function parseRecords(raw) {
  if (typeof raw !== 'string' || !raw) return { valid: true, records: [] };
  try {
    const records = JSON.parse(raw);
    return Array.isArray(records) ? { valid: true, records } : { valid: false, records: [] };
  } catch { return { valid: false, records: [] }; }
}

function pruneRecords(records, cutoff) {
  const retained = [];
  let discarded = 0;
  for (const record of records) {
    if (Number.isFinite(record?.updatedAt) && record.updatedAt < cutoff) discarded += 1;
    else retained.push(record);
  }
  return { retained, discarded };
}

async function pruneKeys(storage, keys, cutoff) {
  let discarded = 0;
  let errors = 0;
  for (const key of keys) {
    try {
      const parsed = parseRecords(await storage.get(key));
      if (!parsed.valid || parsed.records.length === 0) continue;
      const result = pruneRecords(parsed.records, cutoff);
      if (!result.discarded) continue;
      const saved = result.retained.length
        ? await storage.set(key, JSON.stringify(result.retained))
        : await storage.remove(key);
      if (saved) discarded += result.discarded;
      else errors += 1;
    } catch { errors += 1; }
  }
  return { discarded, errors };
}

/** Remove only parseable records older than the retention window; preserve unknown or recent state. */
export async function pruneExpiredChatState({ sessionStorage, workStorage, now = Date.now, maxAgeMs = CHAT_STATE_MAX_AGE_MS }) {
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0) throw new TypeError('保存期間は正のミリ秒で指定してください。');
  const cutoff = now() - maxAgeMs;
  const session = await pruneKeys(sessionStorage, CHAT_SESSION_STORAGE_KEYS, cutoff);
  let work = { discarded: 0, errors: 0 };
  try {
    if (typeof workStorage.keys !== 'function') work.errors += 1;
    else {
      const keys = await workStorage.keys();
      const ownedKeys = keys.filter((key) => key === LEGACY_WORK_STORAGE_KEYS[0] || key.startsWith(WORK_STORAGE_KEY_PREFIX));
      work = await pruneKeys(workStorage, ownedKeys, cutoff);
    }
  } catch { work.errors += 1; }
  return Object.freeze({
    status: session.errors || work.errors ? 'partial' : 'completed',
    discardedRecords: session.discarded + work.discarded,
    preservedUnknownRecords: true,
    errors: session.errors + work.errors
  });
}
