import { createOpenAIClient } from '../adapters/ai/openai-client.js';
import { createBrowserKeyValueStore } from '../adapters/storage/browser-key-value-store.js';
import { createApiPreferencesRepository } from '../persistence/preferences/api-preferences-repository.js';
import { createConversationRepository } from '../persistence/user-history/conversation-repository.js';
import { createWorkRepository } from '../persistence/ai-state/work-repository.js';
import { createApiRequestConfig } from '../settings/api/api-settings.js';
import { createConversationStateReader } from '../conversation/conversation-state-reader.js';
import { createWorkCoordinator } from '../work/work-coordinator.js';
import { createChatApplication } from './bootstrap.js';

export function createBrowserChatRuntime({
  getApiKey,
  discussionResponder,
  pendingAnswerHandler,
  buildProposal,
  authorizeRequestedOperations,
  createWorkContext,
  fetchImpl
}) {
  if (typeof getApiKey !== 'function') throw new TypeError('画面からAPIキーを取得する関数が必要です。');
  const storage = createBrowserKeyValueStore();
  const apiPreferencesRepository = createApiPreferencesRepository({ storage });
  const conversationRepository = createConversationRepository({ storage });
  const workRepository = createWorkRepository({ storage });
  const getConversationState = createConversationStateReader({ conversationRepository, workRepository });
  const client = createOpenAIClient(fetchImpl ? { fetchImpl } : {});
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
