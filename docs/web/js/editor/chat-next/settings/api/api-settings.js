const PROVIDERS = Object.freeze(['openai']);

export function normalizeApiPreferences(value) {
  const maxInputCharacters = value?.maxInputCharacters === null ? null
    : Number.isSafeInteger(value?.maxInputCharacters) && value.maxInputCharacters > 0
      ? value.maxInputCharacters : value?.maxInputCharacters === undefined ? 1200 : null;
  return Object.freeze({
    provider: PROVIDERS.includes(value?.provider) ? value.provider : 'openai',
    model: typeof value?.model === 'string' ? value.model.trim() : '',
    maxInputCharacters
  });
}

export function toPersistedApiPreferences(preferences) {
  const normalized = normalizeApiPreferences(preferences);
  return {
    provider: normalized.provider,
    model: normalized.model,
    maxInputCharacters: normalized.maxInputCharacters
  };
}

export function createApiRequestConfig({ preferences, apiKey }) {
  if (preferences?.provider !== undefined && !PROVIDERS.includes(preferences.provider)) {
    throw new TypeError('未対応のAPIプロバイダーです。');
  }
  const normalized = normalizeApiPreferences(preferences);
  if (!PROVIDERS.includes(normalized.provider)) throw new TypeError('未対応のAPIプロバイダーです。');
  if (!normalized.model) throw new TypeError('モデルを選択してください。');
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new TypeError('APIキーを入力してください。');
  return Object.freeze({
    provider: normalized.provider,
    model: normalized.model,
    apiKey: apiKey.trim(),
    ...(normalized.maxInputCharacters ? { maxInputCharacters: normalized.maxInputCharacters } : { maxInputCharacters: null })
  });
}
