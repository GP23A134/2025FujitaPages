import { validateTurnPlan } from '../../conversation/turn-plan.js';

function invoke(dependency, method, input) {
  if (typeof dependency === 'function') return dependency(input);
  if (typeof dependency?.[method] === 'function') return dependency[method](input);
  throw new TypeError(`処理 ${method} が接続されていません。`);
}

export function createHandleTurn({
  planTurn,
  getConversationState,
  discussionResponder,
  pendingAnswerHandler,
  workCoordinator,
  authorizeRequestedOperations = async () => [],
  createWorkContext = async ({ conversationState }) => ({ conversationId: conversationState.id })
}) {
  if (typeof planTurn !== 'function' || typeof getConversationState !== 'function') {
    throw new TypeError('計画作成と会話状態取得の依存が必要です。');
  }

  return async function handleTurn({ conversationId, message, signal, uiSnapshot = null }) {
    if (typeof conversationId !== 'string' || !conversationId.trim()) throw new TypeError('会話IDが必要です。');
    if (typeof message !== 'string' || !message.trim()) throw new TypeError('送信文が必要です。');

    const conversationState = await getConversationState({ conversationId });
    const receivedPlan = await planTurn({ conversationState, message: message.trim(), signal, uiSnapshot });
    // A broad subclass-reorganization request authorizes drafting common structural
    // options for preview. It does not authorize applying them; the editor scope,
    // proposal validator, and explicit preview approval still gate every change.
    const reorganizationOperations = ['move_target_class', 'move_middle_class', 'add_middle_class', 'rename_target_class', 'rename_middle_class'];
    const plan = receivedPlan?.turnDisposition === 'start_work'
      && receivedPlan?.status !== 'needs_clarification'
      && Array.isArray(receivedPlan.changeOperations)
      && receivedPlan.changeOperations.length === 0
      && receivedPlan.reorganizationStyle === 'rebuild_subclasses'
      ? { ...receivedPlan, changeOperations: reorganizationOperations }
      : receivedPlan;
    const validation = validateTurnPlan(plan, conversationState);
    if (!validation.valid) return { status: 'invalid_turn_plan', errors: validation.errors };

    if (plan.status === 'needs_clarification') {
      return { status: 'needs_clarification', questions: plan.questions, plan };
    }
    if (plan.status === 'unsupported') {
      return { status: 'unsupported', unsupportedParts: plan.unsupportedParts, plan };
    }

    if (plan.turnDisposition === 'respond') {
      const needsData = plan.dataNeeds.hierarchyIndex || plan.dataNeeds.selectedClassDetails
        || plan.dataNeeds.parentContext !== 'none' || plan.dataNeeds.instanceContext !== 'none';
      if (!needsData && plan.reply.trim()) return { status: 'responded', message: plan.reply, plan };
      return invoke(discussionResponder, 'respond', {
        conversationState, message, plan, signal,
        scopeSnapshot: uiSnapshot?.scopeSnapshot || null,
        expandedScopeSnapshot: uiSnapshot?.expandedScopeSnapshot || null
      });
    }
    if (plan.turnDisposition === 'answer_pending') {
      return invoke(pendingAnswerHandler, 'answer', {
        conversationState,
        pendingInteraction: conversationState.pendingInteraction,
        message,
        plan,
        signal
      });
    }

    const requestedOperations = [...new Set(plan.changeOperations.length
      ? plan.changeOperations
      : plan.turnDisposition === 'continue_work' ? conversationState.activeWork?.requestedOperations || [] : [])];
    const effectiveOperations = await authorizeRequestedOperations({
      conversationState,
      plan,
      requestedOperations,
      uiSnapshot
    });
    if (!Array.isArray(effectiveOperations)) throw new TypeError('操作許可判定は操作配列を返す必要があります。');
    const uniqueEffectiveOperations = [...new Set(effectiveOperations)];
    if (uniqueEffectiveOperations.some((operation) => !requestedOperations.includes(operation))) {
      throw new Error('許可判定が依頼されていない操作を追加しました。');
    }
    const blockedOperations = requestedOperations.filter((operation) => !uniqueEffectiveOperations.includes(operation));
    if (requestedOperations.length && uniqueEffectiveOperations.length === 0) {
      return { status: 'scope_blocked', requestedOperations, blockedOperations, plan };
    }
    const executablePlan = Object.freeze({
      ...plan,
      requestedOperations: Object.freeze(requestedOperations),
      effectiveOperations: Object.freeze(uniqueEffectiveOperations),
      blockedOperations: Object.freeze(blockedOperations)
    });
    const workContext = await createWorkContext({ conversationState, plan: executablePlan, uiSnapshot });

    if (plan.turnDisposition === 'continue_work') {
      return invoke(workCoordinator, 'continueWork', {
        conversationId,
        workId: conversationState.activeWorkId,
        message,
        plan: executablePlan,
        workContext,
        signal
      });
    }
    return invoke(workCoordinator, 'startWork', {
      conversationId,
      message,
      plan: executablePlan,
      workContext,
      signal
    });
  };
}
