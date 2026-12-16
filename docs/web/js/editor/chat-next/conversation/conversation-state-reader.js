const ACTIVE_WORK_STATUSES = new Set(['running', 'awaiting_user', 'proposal_review', 'interrupted']);

function createDraftContext(work) {
  const checkpoint = work?.checkpoint || {};
  const paged = checkpoint.pagedReorganization || {};
  const structure = paged.structurePlan || checkpoint.structurePlan || {};
  const categoryItems = Array.isArray(structure.categories) ? structure.categories : [];
  const categoryLabelById = new Map();
  for (const item of categoryItems) {
    for (const id of [item?.id, item?.classId, item?.tempId]) {
      if (typeof id === 'string' && id) categoryLabelById.set(id, item.label);
    }
  }
  const categories = categoryItems.slice(0, 100).flatMap((item) => {
    if (typeof item?.label !== 'string' || !item.label) return [];
    return [{
      label: item.label.slice(0, 160),
      criteria: typeof item.criteria === 'string' ? item.criteria.slice(0, 500) : '',
      parent: typeof item.parentId === 'string' ? categoryLabelById.get(item.parentId) || null : null,
      kind: item.kind === 'existing_middle' ? 'existing' : 'new'
    }];
  });
  const reviews = Array.isArray(checkpoint.targetReviews) ? checkpoint.targetReviews : [];
  const counts = { move: 0, unchanged: 0, hold: 0, unprocessed: 0 };
  const destinations = new Map();
  for (const item of reviews) {
    if (Object.hasOwn(counts, item?.disposition)) counts[item.disposition] += 1;
    if (item?.disposition === 'move' && typeof item.destinationLabel === 'string' && item.destinationLabel) {
      destinations.set(item.destinationLabel, (destinations.get(item.destinationLabel) || 0) + 1);
    }
  }
  const allProposals = Array.isArray(checkpoint.proposals) ? checkpoint.proposals : [];
  const proposalStatuses = {};
  for (const item of allProposals) {
    const status = typeof item?.status === 'string' ? item.status : 'pending';
    proposalStatuses[status] = (proposalStatuses[status] || 0) + 1;
  }
  const proposals = allProposals.slice(0, 40).flatMap((item) => {
    const proposal = item?.proposal;
    if (!proposal || typeof proposal !== 'object') return [];
    const operations = Array.isArray(proposal.operations) ? proposal.operations : [];
    const operationCounts = {};
    for (const operation of operations) {
      if (typeof operation?.type === 'string') operationCounts[operation.type] = (operationCounts[operation.type] || 0) + 1;
    }
    return [{
      title: typeof proposal.title === 'string' ? proposal.title.slice(0, 240) : '',
      summary: typeof proposal.summary === 'string' ? proposal.summary.slice(0, 600) : '',
      reason: typeof proposal.reason === 'string' ? proposal.reason.slice(0, 800) : '',
      status: typeof item.status === 'string' ? item.status : 'pending',
      stage: typeof item.stage === 'string' ? item.stage : '',
      operationCounts
    }];
  });
  const assignmentLimit = 120;
  const assignments = reviews.slice(0, assignmentLimit).flatMap((item) => {
    if (!item || typeof item.targetLabel !== 'string') return [];
    return [{
      target: item.targetLabel.slice(0, 200),
      disposition: item.disposition,
      destination: typeof item.destinationLabel === 'string' ? item.destinationLabel.slice(0, 160) : '',
      reason: typeof item.reason === 'string' ? item.reason.slice(0, 300) : ''
    }];
  });
  if (!categories.length && !proposals.length && !reviews.length) return null;
  const appliedProposalCount = proposalStatuses.applied || 0;
  const hasAppliedChange = structure.structureApplied === true || appliedProposalCount > 0;
  const allProposalsApplied = allProposals.length > 0 && appliedProposalCount === allProposals.length;
  return {
    state: work.status,
    checkpointStage: typeof checkpoint.stage === 'string' ? checkpoint.stage : '',
    sourceDataVersion: typeof work.scope?.dataVersion === 'string' ? work.scope.dataVersion : '',
    structureApproval: ['pending', 'approved'].includes(paged.structureApproval) ? paged.structureApproval : null,
    structureApplied: structure.structureApplied === true,
    proposalStatuses,
    applicationState: allProposalsApplied ? 'applied'
      : hasAppliedChange ? 'partially_applied' : 'not_applied',
    categoryCount: categoryItems.length,
    categories,
    reviewCounts: counts,
    assignmentCount: reviews.length,
    assignments,
    omittedAssignmentCount: Math.max(0, reviews.length - assignments.length),
    destinations: [...destinations.entries()].slice(0, 100).map(([label, count]) => ({ label, count })),
    proposalCount: allProposals.length,
    proposals
  };
}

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
    const latestCompletedWork = !activeWork
      ? [...works].filter((work) => work.status === 'completed')
        .sort((left, right) => (right.updatedAt || right.createdAt || 0) - (left.updatedAt || left.createdAt || 0))[0] || null
      : null;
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
        scope: activeWork.scope,
        draftContext: createDraftContext(activeWork)
      } : null,
      latestCompletedWork: latestCompletedWork ? {
        objective: latestCompletedWork.objective,
        status: latestCompletedWork.status,
        draftContext: createDraftContext(latestCompletedWork)
      } : null,
      pendingInteraction: activeWork?.pendingInteraction || null
    });
  };
}
