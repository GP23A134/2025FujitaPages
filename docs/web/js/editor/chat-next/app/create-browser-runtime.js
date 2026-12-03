import { createOpenAIClient } from '../adapters/ai/openai-client.js?v=20261203-core-controls-v1';
import { createBrowserKeyValueStore } from '../adapters/storage/browser-key-value-store.js';
import { createSessionKeyValueStore } from '../adapters/storage/session-key-value-store.js';
import { createApiPreferencesRepository } from '../persistence/preferences/api-preferences-repository.js';
import { createConversationRepository } from '../persistence/user-history/conversation-repository.js?v=20261203-token-control-v1';
import { createWorkRepository } from '../persistence/ai-state/work-repository.js?v=20261203-batch-jobs-v1';
import { createApiRequestConfig } from '../settings/api/api-settings.js?v=20261203-token-control-v1';
import { createConversationStateReader } from '../conversation/conversation-state-reader.js?v=20261203-token-control-v1';
import { createWorkCoordinator } from '../work/work-coordinator.js?v=20261203-batch-jobs-v1';
import { createChatApplication } from './bootstrap.js?v=20261203-token-control-v1';

export function createBrowserChatRuntime({
  getApiKey,
  discussionResponder,
  pendingAnswerHandler,
  buildProposal,
  authorizeRequestedOperations,
  retrieveContextForPlan,
  createWorkContext,
  onUsage,
  fetchImpl
}) {
  if (typeof getApiKey !== 'function') throw new TypeError('画面からAPIキーを取得する関数が必要です。');
  const storage = createBrowserKeyValueStore();
  const apiPreferencesRepository = createApiPreferencesRepository({ storage });
  const sessionStorage = createSessionKeyValueStore();
  const conversationRepository = createConversationRepository({ storage: sessionStorage });
  const workRepository = createWorkRepository({ storage: sessionStorage });
  const getConversationState = createConversationStateReader({ conversationRepository, workRepository });
  const client = createOpenAIClient({ ...(fetchImpl ? { fetchImpl } : {}), onUsage });
  const workCoordinator = createWorkCoordinator({ workRepository, buildProposal });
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
    workCoordinator
  });
}
