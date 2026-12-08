import { normalizeApiPreferences, toPersistedApiPreferences } from '../../settings/api/api-settings.js?v=20261208-remove-output-token-setting-v1';

const DEFAULT_KEY = 'classEditorChatNextApiPreferences-v1';

export function createApiPreferencesRepository({ storage, key = DEFAULT_KEY }) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') {
    throw new TypeError('設定保存アダプターが必要です。');
  }
  return Object.freeze({
    read() {
      try { return normalizeApiPreferences(JSON.parse(storage.get(key) || '{}')); }
      catch { return normalizeApiPreferences(null); }
    },
    save(preferences) {
      const safe = toPersistedApiPreferences(preferences);
      return storage.set(key, JSON.stringify(safe));
    },
    clear() {
      return typeof storage.remove === 'function' ? storage.remove(key) : false;
    }
  });
}
