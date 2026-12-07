// Developer-controlled defaults; do not source rollout flags from URL or browser storage.
export const DEFAULT_CHAT_FEATURE_FLAGS = Object.freeze({
  toolOrchestration: false,
  toolAdapterStage: 'off'
});

// Active app rollout is controlled in source; users cannot enable later stages themselves.
export const CHAT_RUNTIME_FEATURE_FLAGS = Object.freeze({
  toolOrchestration: true,
  toolAdapterStage: 'small_moves'
});

export function resolveChatFeatureFlags(overrides = DEFAULT_CHAT_FEATURE_FLAGS) {
  const supportedStages = ['off', 'small_moves', 'reorganization'];
  const requestedStage = supportedStages.includes(overrides?.toolAdapterStage)
    ? overrides.toolAdapterStage
    : overrides?.toolOrchestration === true ? 'small_moves' : 'off';
  return Object.freeze({
    toolOrchestration: requestedStage !== 'off',
    toolAdapterStage: requestedStage
  });
}
