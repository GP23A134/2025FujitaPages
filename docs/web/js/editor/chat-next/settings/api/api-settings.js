const PROVIDERS = Object.freeze(['openai']);

export function normalizeApiPreferences(value) {
  return Object.freeze({
    provider: PROVIDERS.includes(value?.provider) ? value.provider : 'openai',
    model: typeof value?.model === 'string' ? value.model.trim() : ''
  });
}

export function toPersistedApiPreferences(preferences) {
  const normalized = normalizeApiPreferences(preferences);
  return { provider: normalized.provider, model: normalized.model };
}

export function createApiRequestConfig({ preferences, apiKey }) {
  if (preferences?.provider !== undefined && !PROVIDERS.includes(preferences.provider)) {
    throw new TypeError('未対応のAPIプロバイダーです。');
  }
  const normalized = normalizeApiPreferences(preferences);
  if (!PROVIDERS.includes(normalized.provider)) throw new TypeError('未対応のAPIプロバイダーです。');
  if (!normalized.model) throw new TypeError('モデルを選択してください。');
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new TypeError('APIキーを入力してください。');
  return Object.freeze({ provider: normalized.provider, model: normalized.model, apiKey: apiKey.trim() });
}
