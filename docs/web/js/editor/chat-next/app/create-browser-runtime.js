import { createOpenAIClient } from '../adapters/ai/openai-client.js?v=20261204-request-size-guard-v3';
import { createBrowserKeyValueStore, createBrowserSessionKeyValueStore, createBrowserIndexedDbKeyValueStore, getBrowserWorkStateStorageKey } from '../adapters/storage/browser-key-value-store.js?v=20261207-indexeddb-work-checkpoints-v1';
import { createApiPreferencesRepository } from '../persistence/preferences/api-preferences-repository.js';
import { createConversationRepository } from '../persistence/user-history/conversation-repository.js?v=20261203-session-persistence-v1';
import { createWorkRepository } from '../persistence/ai-state/work-repository.js?v=20261207-indexeddb-work-checkpoints-v1';
import { createApiRequestConfig } from '../settings/api/api-settings.js?v=20261203-token-control-v1';
import { createConversationStateReader } from '../conversation/conversation-state-reader.js?v=20261203-structure-mode-v1';
import { createWorkCoordinator } from '../work/work-coordinator.js?v=20261207-move-retry-v1';
import { createChatApplication } from './bootstrap.js?v=20261207-move-proposal-adapter-v5';
import { resolveChatFeatureFlags } from './feature-flags.js?v=20261207-tool-orchestration-flag-v1';

export function createBrowserChatRuntime({
  getApiKey,
  discussionResponder,
  pendingAnswerHandler,
  buildProposal,
  authorizeRequestedOperations,
  retrieveContextForPlan,
  createWorkContext,
  featureFlags,
  toolOrchestrator,
  onToolSummary,
  onUsage,
  fetchImpl
}) {
  if (typeof getApiKey !== 'function') throw new TypeError('画面からAPIキーを取得する関数が必要です。');
  const storage = createBrowserKeyValueStore();
  const apiPreferencesRepository = createApiPreferencesRepository({ storage });
  const sessionStore = createBrowserSessionKeyValueStore();
  const conversationRepository = createConversationRepository({ storage: sessionStore });
  const workRepository = createWorkRepository({
    storage: createBrowserIndexedDbKeyValueStore(),
    key: getBrowserWorkStateStorageKey()
  });
  const getConversationState = createConversationStateReader({ conversationRepository, workRepository });
  const client = createOpenAIClient({ ...(fetchImpl ? { fetchImpl } : {}), onUsage });
  const resolvedFeatureFlags = resolveChatFeatureFlags(featureFlags);
  const tabSessionId = globalThis.crypto?.randomUUID?.()
    || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const toolAdaptersPromise = resolvedFeatureFlags.toolOrchestration
    ? Promise.all([
      import('./tools/move-proposal-adapter.js?v=20261207-move-proposal-adapter-v7'),
      import('./tools/reorganization-proposal-adapter.js?v=20261207-reorganization-adapter-v1')
    ]).then(([{ createMoveProposalAdapter }, { createReorganizationProposalAdapter }]) => {
      const reorganizationAdapter = createReorganizationProposalAdapter({
        buildProposal, enabled: true, onToolSummary
      });
      return createMoveProposalAdapter({
        buildProposal: reorganizationAdapter.build,
        enabled: true,
        tabSessionId,
        onToolSummary,
        createId: () => globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
      });
    })
    : null;
  const workCoordinator = createWorkCoordinator({
    workRepository,
    buildProposal: async (input) => toolAdaptersPromise
      ? (await toolAdaptersPromise).build(input)
      : buildProposal(input)
  });
  const getApiRequestConfig = () => createApiRequestConfig({
    preferences: apiPreferencesRepository.read(),
    apiKey: getApiKey()
  });
  const app = createChatApplication({
    client,
    getApiRequestConfig,
    getConversationState,
    discussionResponder,
    pendingAnswerHandler,
    workCoordinator,
    cancelMoveWorkRef: async (workId) => toolAdaptersPromise ? (await toolAdaptersPromise).cancel(workId) : false,
    featureFlags,
    toolOrchestrator,
    authorizeRequestedOperations,
    retrieveContextForPlan,
    createWorkContext
  });
  return Object.freeze({
    app,
    repositories: Object.freeze({ conversation: conversationRepository, work: workRepository }),
    apiPreferencesRepository,
    client,
    getApiRequestConfig,
    workCoordinator,
    featureFlags: app.featureFlags
  });
}
