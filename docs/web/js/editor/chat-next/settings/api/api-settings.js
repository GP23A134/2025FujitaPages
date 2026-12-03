const PROVIDERS = Object.freeze(['openai']);

export function normalizeApiPreferences(value) {
  const maxOutputTokens = Number.isSafeInteger(value?.maxOutputTokens) && value.maxOutputTokens > 0
    ? value.maxOutputTokens : null;
  const maxInputCharacters = value?.maxInputCharacters === null ? null
    : Number.isSafeInteger(value?.maxInputCharacters) && value.maxInputCharacters > 0
      ? value.maxInputCharacters : value?.maxInputCharacters === undefined ? 1200 : null;
  return Object.freeze({
    provider: PROVIDERS.includes(value?.provider) ? value.provider : 'openai',
    model: typeof value?.model === 'string' ? value.model.trim() : '',
    maxOutputTokens,
    maxInputCharacters
  });
}

export function toPersistedApiPreferences(preferences) {
  const normalized = normalizeApiPreferences(preferences);
  return {
    provider: normalized.provider,
    model: normalized.model,
    ...(normalized.maxOutputTokens ? { maxOutputTokens: normalized.maxOutputTokens } : {}),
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
    ...(normalized.maxOutputTokens ? { maxOutputTokens: normalized.maxOutputTokens } : {}),
    ...(normalized.maxInputCharacters ? { maxInputCharacters: normalized.maxInputCharacters } : { maxInputCharacters: null })
  });
}
