// Developer-controlled defaults; do not source rollout flags from URL or browser storage.
export const DEFAULT_CHAT_FEATURE_FLAGS = Object.freeze({
  toolOrchestration: false,
  toolAdapterStage: 'off'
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
