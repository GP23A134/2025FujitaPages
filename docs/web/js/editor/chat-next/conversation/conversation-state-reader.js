const ACTIVE_WORK_STATUSES = new Set(['running', 'awaiting_user', 'proposal_review', 'interrupted']);

export function createConversationStateReader({ conversationRepository, workRepository }) {
  if (!conversationRepository || typeof conversationRepository.get !== 'function'
    || !workRepository || typeof workRepository.list !== 'function') {
    throw new TypeError('会話・作業リポジトリが必要です。');
  }
  return async function getConversationState({ conversationId }) {
    const [conversation, works] = await Promise.all([
      conversationRepository.get({ conversationId }),
      workRepository.list({ conversationId })
    ]);
    if (!conversation) throw new Error('会話が見つかりません。');
    const activeWork = works.find((work) => ACTIVE_WORK_STATUSES.has(work.status)) || null;
    const linkedMessages = activeWork
      ? conversation.messages.filter((message) => message.workId === activeWork.id)
      : conversation.messages;
    return Object.freeze({
      id: conversation.id,
      aiSummary: activeWork ? [activeWork.objective, activeWork.policy].filter(Boolean).join('\n') : '',
      conversationMemo: conversation.conversationMemo || null,
      relevantMessages: linkedMessages.map(({ role, text }) => ({ role, text })),
      activeWorkId: activeWork?.id || null,
      activeWork: activeWork ? {
        objective: activeWork.objective,
        policy: activeWork.policy,
        structureMode: activeWork.structureMode,
        reorganizationStyle: activeWork.reorganizationStyle,
        targetTypes: activeWork.targetTypes,
        status: activeWork.status,
        requestedOperations: activeWork.requestedOperations,
        effectiveOperations: activeWork.effectiveOperations,
        scope: activeWork.scope
      } : null,
      pendingInteraction: activeWork?.pendingInteraction || null
    });
  };
}
