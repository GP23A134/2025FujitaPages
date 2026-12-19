import { createOpenAIClient } from '../adapters/ai/openai-client.js?v=20261210-fetch-retry-v1';
import { createInstrumentedAiClient } from '../diagnostics/ai-request-instrumentation.js?v=20261211-task-labeled-requests-v1';
import { createBrowserKeyValueStore, createBrowserSessionKeyValueStore, createBrowserIndexedDbKeyValueStore, getBrowserWorkStateStorageKey } from '../adapters/storage/browser-key-value-store.js?v=20261207-indexeddb-work-checkpoints-v1';
import { createApiPreferencesRepository } from '../persistence/preferences/api-preferences-repository.js';
import { createConversationRepository } from '../persistence/user-history/conversation-repository.js?v=20261215-conversation-memo-v2';
import { createWorkRepository } from '../persistence/ai-state/work-repository.js?v=20261221-instance-structure-checkpoint-v1';
import { createApiRequestConfig } from '../settings/api/api-settings.js?v=20261208-remove-output-token-setting-v1';
import { createConversationStateReader } from '../conversation/conversation-state-reader.js?v=20261216-conversation-draft-bridge-v1';
import { createWorkCoordinator } from '../work/work-coordinator.js?v=20261215-conversation-scoped-memo-v1';
import { authorizeWorkExecution } from './authorize-work-execution.js?v=20261209-authorized-work-execution-v1';
import { createChatApplication } from './bootstrap.js?v=20261221-instance-structure-decision-action-v1';
import { resolveChatFeatureFlags } from './feature-flags.js?v=20261207-tool-rollout-stages-v1';

export function createBrowserChatRuntime({
  getApiKey,
  discussionResponder,
  pendingAnswerHandler,
  buildProposal,
  searchClasses,
  authorizeRequestedOperations,
  retrieveContextForPlan,
  expandReorganizationScope,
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
  const client = createInstrumentedAiClient(createOpenAIClient({ ...(fetchImpl ? { fetchImpl } : {}), onUsage }));
  const resolvedFeatureFlags = resolveChatFeatureFlags(featureFlags);
  const toolOrchestratorPromise = resolvedFeatureFlags.toolOrchestration && typeof searchClasses === 'function'
    ? import('./tool-orchestrator.js?v=20261216-conversation-draft-bridge-v1').then(({ createToolOrchestrator }) => createToolOrchestrator({
      client, getApiRequestConfig, searchClasses, onToolSummary
    }))
    : null;
  const resolvedToolOrchestrator = toolOrchestratorPromise
    ? { handleTurn: async (input) => (await toolOrchestratorPromise).handleTurn(input) }
    : toolOrchestrator;
  const tabSessionId = globalThis.crypto?.randomUUID?.()
    || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const createMoveAdapter = (createMoveProposalAdapter, proposalBuilder) => createMoveProposalAdapter({
    buildProposal: proposalBuilder,
    enabled: true,
    tabSessionId,
    onToolSummary,
    createId: () => globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  });
  const toolAdaptersPromise = resolvedFeatureFlags.toolAdapterStage === 'small_moves'
    ? import('./tools/move-proposal-adapter.js?v=20261207-move-proposal-adapter-v8')
      .then(({ createMoveProposalAdapter }) => createMoveAdapter(createMoveProposalAdapter, buildProposal))
    : resolvedFeatureFlags.toolAdapterStage === 'reorganization'
      ? Promise.all([
        import('./tools/move-proposal-adapter.js?v=20261207-move-proposal-adapter-v8'),
        import('./tools/reorganization-proposal-adapter.js?v=20261207-reorganization-adapter-v1')
      ]).then(([{ createMoveProposalAdapter }, { createReorganizationProposalAdapter }]) => {
        const reorganizationAdapter = createReorganizationProposalAdapter({
          buildProposal, enabled: true, onToolSummary
        });
        return createMoveAdapter(createMoveProposalAdapter, reorganizationAdapter.build);
      })
      : null;
  const workCoordinator = createWorkCoordinator({
    workRepository,
    authorizeExecution: authorizeWorkExecution,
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
    updateConversationMemo: ({ conversationId, memo }) =>
      conversationRepository.updateConversationMemo({ conversationId, memo }),
    discussionResponder,
    pendingAnswerHandler,
    workCoordinator,
    cancelMoveWorkRef: async (workId) => toolAdaptersPromise ? (await toolAdaptersPromise).cancel(workId) : false,
    cancelWork: async ({ conversationId, workId }) => {
      if (typeof workId !== 'string' || !workId) return { status: 'responded', message: '中止する作業がありません。' };
      if (toolAdaptersPromise) await (await toolAdaptersPromise).cancel(workId);
      const work = await workRepository.get({ conversationId, workId });
      if (!work) return { status: 'responded', message: '中止する作業が見つかりません。' };
      const saved = await workRepository.update({ id: workId, patch: {
        status: 'cancelled', pendingInteraction: null, updatedAt: Date.now()
      } });
      if (!saved) throw new Error('作業を中止状態として保存できませんでした。');
      return { status: 'cancelled', message: '作業を中止しました。変更案は適用していません。', workId };
    },
    featureFlags,
    toolOrchestrator: resolvedToolOrchestrator,
    authorizeRequestedOperations,
    retrieveContextForPlan,
    expandReorganizationScope,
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
