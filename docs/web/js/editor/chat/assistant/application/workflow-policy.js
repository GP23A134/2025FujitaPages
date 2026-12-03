// Pure routing and response-policy decisions used by the workflow coordinator.
export const explicitlyRequestsMoveProposal = (request, plannedText = '') => {
  const requestText = String(request || '');
  const planText = String(plannedText || '');
  const combined = `${requestText}\n${planText}`;
  const negated = /移動案.{0,16}(?:不要|出さない|作らない|求めない)|移動(?:は|を)?(?:しない|行わない|させない|したくない)|変更しない/;
  if (negated.test(combined)) return false;
  return /移動案|移す案|移動を提案|移動させて(?:ほしい|ください)|移動して(?:ほしい|ください)|移して(?:ほしい|ください)/.test(requestText)
    || /移動案|移す案|移動を提案/.test(planText);
};

export const usesBatchedTargetMove = (plan) => plan?.changeOperations?.length === 1
  && plan.changeOperations[0] === 'move_target_class'
  && plan.dataNeeds?.selectedClassDetails
  && plan.dataNeeds?.hierarchyIndex
  && plan.dataNeeds?.instanceContext === 'none';

export const hasHierarchyDeletion = (plan) => plan?.changeOperations?.some((operation) =>
  operation === 'delete_top_class' || operation === 'delete_middle_class') === true;

export const structureModeOf = (plan) => plan?.structureMode
  || (plan?.executionMode === 'reorganization' ? 'design' : 'existing');

export const correctMoveProposalPlan = (candidate, request) => {
  const brief = candidate.executionBrief || {};
  const plannedText = [candidate.summary, brief.objective, brief.expectedResult].join('\n');
  if (!explicitlyRequestsMoveProposal(request, plannedText)) return candidate;
  if (candidate.taskType !== 'read_only' && candidate.changeOperations.includes('move_target_class')
    && candidate.dataNeeds.hierarchyIndex && candidate.dataNeeds.selectedClassDetails) return candidate;
  return {
    ...candidate,
    taskType: 'mixed',
    dataNeeds: { ...candidate.dataNeeds, hierarchyIndex: true, selectedClassDetails: true },
    scopeNeeds: { ...candidate.scopeNeeds, referenceBeyondSelection: true },
    changeOperations: [...new Set([...candidate.changeOperations, 'move_target_class'])]
  };
};

export const formatAnswers = (questions, answers) => {
  if (typeof answers === 'string') return answers.trim();
  const answerById = new Map((answers || []).map((answer) => [answer.questionId, answer]));
  return (questions || []).map((question) => {
    const answer = answerById.get(question.id);
    if (!answer) return null;
    const kind = answer.optionId ? '選択した候補' : '自由入力';
    return `- ${question.text}\n  ${kind}: ${answer.text}`;
  }).filter(Boolean).join('\n');
};
