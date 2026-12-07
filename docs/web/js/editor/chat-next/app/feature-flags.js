// Developer-controlled defaults; do not source rollout flags from URL or browser storage.
export const DEFAULT_CHAT_FEATURE_FLAGS = Object.freeze({
  toolOrchestration: false
});

export function resolveChatFeatureFlags(overrides = DEFAULT_CHAT_FEATURE_FLAGS) {
  return Object.freeze({
    toolOrchestration: overrides?.toolOrchestration === true
  });
}
