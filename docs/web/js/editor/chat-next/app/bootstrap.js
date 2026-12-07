import { createHandleTurn } from './use-cases/handle-turn.js?v=20261207-tool-orchestration-flag-v1';
import { createTurnPlanner } from '../conversation/turn-planner.js?v=20261207-structure-reorganization-v1';
import { resolveChatFeatureFlags } from './feature-flags.js?v=20261207-tool-orchestration-flag-v1';

function hasHandler(value, method) {
  return typeof value === 'function' || typeof value?.[method] === 'function';
}

export function createChatApplication(dependencies) {
  const featureFlags = resolveChatFeatureFlags(dependencies?.featureFlags);
  const planTurn = dependencies?.planTurn || (dependencies?.client && dependencies?.getApiRequestConfig
    ? createTurnPlanner({ client: dependencies.client, getApiRequestConfig: dependencies.getApiRequestConfig }) : null);
  if (typeof planTurn !== 'function') throw new TypeError('ターン計画機能またはAIクライアント/API設定が必要です。');
  if (typeof dependencies?.getConversationState !== 'function') throw new TypeError('会話状態取得機能が必要です。');
  if (!hasHandler(dependencies?.discussionResponder, 'respond')) throw new TypeError('相談応答機能が必要です。');
  if (!hasHandler(dependencies?.pendingAnswerHandler, 'answer')) throw new TypeError('保留中の回答機能が必要です。');
  if (typeof dependencies?.workCoordinator?.startWork !== 'function'
    || typeof dependencies?.workCoordinator?.continueWork !== 'function'
    || typeof dependencies?.workCoordinator?.awaitUser !== 'function') throw new TypeError('作業コーディネーターが必要です。');
  if (featureFlags.toolOrchestration && !hasHandler(dependencies?.toolOrchestrator, 'handleTurn')) {
    throw new TypeError('ツール方式が有効ですが、ツール調整役が接続されていません。');
  }
  return Object.freeze({
    featureFlags,
    handleTurn: createHandleTurn({ ...dependencies, featureFlags, planTurn })
  });
}
