function hasUsableProposals(result) {
  return Array.isArray(result?.proposals) && result.proposals.length > 0;
}

function isValidEmptyResult(result) {
  return Array.isArray(result?.proposals) && result.proposals.length === 0
    && Array.isArray(result?.blocked) && result.blocked.length === 0
    && Array.isArray(result?.scopeRequests) && result.scopeRequests.length === 0;
}

function validationErrors(result) {
  const errors = (Array.isArray(result?.blocked) ? result.blocked : [])
    .map((item) => typeof item?.reason === 'string' ? item.reason : '')
    .filter(Boolean)
    .slice(0, 7);
  if (Number.isSafeInteger(result?.reevaluateTargetCount) && result.reevaluateTargetCount > 0) {
    errors.push(`保留または未処理の対象${result.reevaluateTargetCount}件を確定済みの分類先に沿って再判定してください。確定できない場合だけ、対象IDと理由を明記して保留にしてください。`);
  }
  return errors.slice(0, 8);
}

function mergeReevaluatedResult(firstResult, retryResult, retryTargetIds) {
  const retryIds = new Set(retryTargetIds);
  const retryReviewList = retryResult?.targetReviews || [];
  const retryReviewCounts = new Map();
  retryReviewList.forEach((review) => retryReviewCounts.set(review.targetId, (retryReviewCounts.get(review.targetId) || 0) + 1));
  const outOfScopeReview = retryReviewList.some((review) => !retryIds.has(review.targetId));
  const duplicateRetryReview = [...retryReviewCounts.values()].some((count) => count > 1);
  const outOfScopeMove = (retryResult?.proposals || []).some((item) => (item?.operations || [])
    .some((operation) => operation?.type === 'moveClass' && !retryIds.has(operation.classId)));
  const invalidRetryScope = outOfScopeReview || duplicateRetryReview || outOfScopeMove;
  const acceptedRetryResult = invalidRetryScope ? {
    ...retryResult,
    proposals: [],
    alternativeGroups: [],
    targetReviews: [],
    blocked: [
      ...(retryResult?.blocked || []),
      { proposalId: null, reason: '再判定に確定済みまたは重複した対象が含まれていたため、再判定結果を除外しました。' }
    ],
    structureAssessment: firstResult?.structureAssessment
  } : retryResult;
  const retryReviews = new Map((acceptedRetryResult?.targetReviews || [])
    .map((review) => [review.targetId, review]));
  const targetReviews = (firstResult?.targetReviews || []).map((review) => {
    if (!retryIds.has(review.targetId)) return review;
    return retryReviews.get(review.targetId) || {
      targetId: review.targetId,
      targetLabel: review.targetLabel,
      disposition: 'unprocessed',
      reason: '再判定で対象判定が返らなかったため未処理です。'
    };
  });

  const proposals = [...(firstResult?.proposals || [])];
  const usedProposalIds = new Set(proposals.map((item) => item?.proposal?.id).filter(Boolean));
  const retryProposalIds = new Map();
  for (const item of acceptedRetryResult?.proposals || []) {
    const originalId = item?.proposal?.id;
    if (!originalId) continue;
    let nextId = originalId;
    let suffix = 1;
    while (usedProposalIds.has(nextId)) nextId = `${originalId}-reevaluation-${suffix++}`;
    usedProposalIds.add(nextId);
    retryProposalIds.set(originalId, nextId);
    proposals.push({ ...item, proposal: { ...item.proposal, id: nextId } });
  }

  const usedGroupIds = new Set((firstResult?.alternativeGroups || []).map((group) => group?.id).filter(Boolean));
  const retryGroups = (acceptedRetryResult?.alternativeGroups || []).map((group) => {
    let id = group.id;
    let suffix = 1;
    while (usedGroupIds.has(id)) id = `${group.id}-reevaluation-${suffix++}`;
    usedGroupIds.add(id);
    return {
      ...group,
      id,
      proposalIds: (group.proposalIds || []).map((proposalId) => retryProposalIds.get(proposalId) || proposalId)
    };
  });
  const blocked = [...(firstResult?.blocked || []), ...(acceptedRetryResult?.blocked || [])];
  const structureAssessment = {
    needsRevision: Boolean(firstResult?.structureAssessment?.needsRevision || acceptedRetryResult?.structureAssessment?.needsRevision),
    reason: [...new Set([firstResult?.structureAssessment?.reason, acceptedRetryResult?.structureAssessment?.reason].filter(Boolean))].join('、'),
    affectedTargetIds: [...new Set([
      ...(firstResult?.structureAssessment?.affectedTargetIds || []),
      ...(acceptedRetryResult?.structureAssessment?.affectedTargetIds || [])
    ])]
  };
  return {
    ...acceptedRetryResult,
    explicitHoldTargetIds: [...new Set([
      ...(firstResult?.explicitHoldTargetIds || []),
      ...(acceptedRetryResult?.explicitHoldTargetIds || [])
    ])],
    message: [...new Set([firstResult?.message, acceptedRetryResult?.message].filter(Boolean))].join('\n\n'),
    proposals,
    alternativeGroups: [...(firstResult?.alternativeGroups || []), ...retryGroups],
    targetReviews,
    blocked,
    structureAssessment,
    responseDiagnostics: [
      ...(firstResult?.responseDiagnostics || []), ...(retryResult?.responseDiagnostics || [])
    ],
    missingTargetCount: targetReviews.filter((review) => review.disposition === 'unprocessed').length,
    reevaluateTargetIds: targetReviews.filter((review) => ['hold', 'unprocessed'].includes(review.disposition))
      .map((review) => review.targetId),
    reevaluateTargetCount: targetReviews.filter((review) => ['hold', 'unprocessed'].includes(review.disposition)).length
  };
}

export async function generateProposalWithSingleRepair({ generate, validate, reevaluateHolds = false, deferExplicitHolds = false }) {
  if (typeof generate !== 'function' || typeof validate !== 'function') {
    throw new TypeError('提案生成と検証の関数が必要です。');
  }
  const check = async (response) => {
    try { return await validate(response); }
    catch (error) { return {
      proposals: [], scopeRequests: [],
      blocked: [{ reason: error?.message || 'AI応答を検証できませんでした。' }],
      ...(error?.diagnosticDetails ? { responseDiagnostics: [error.diagnosticDetails] } : {})
    }; }
  };

  const firstResponse = await generate();
  const firstResult = await check(firstResponse);
  const reevaluateIds = Array.isArray(firstResult?.reevaluateTargetIds)
    ? new Set(firstResult.reevaluateTargetIds) : null;
  const unresolvedReviews = (firstResult?.targetReviews || []).filter((review) =>
    ['hold', 'unprocessed'].includes(review.disposition)
    && !(deferExplicitHolds && review.disposition === 'hold')
    && (!reevaluateIds || reevaluateIds.has(review.targetId)));
  const retryTargetIds = unresolvedReviews.map((review) => review.targetId);
  const needsHoldReevaluation = reevaluateHolds && retryTargetIds.length > 0;
  if (firstResult?.scopeRequests?.length
    || (!needsHoldReevaluation && (isValidEmptyResult(firstResult)
      || (!firstResult?.blocked?.length && hasUsableProposals(firstResult))))) {
    return { response: firstResponse, validation: firstResult, attempts: 1 };
  }

  const repairResponse = await generate({
    previousResponse: firstResponse,
    errors: validationErrors(firstResult),
    ...(needsHoldReevaluation ? { retryTargetIds, retryTargetReviews: unresolvedReviews } : {})
  });
  const repairResult = await check(repairResponse);
  return {
    response: repairResponse,
    validation: needsHoldReevaluation
      ? mergeReevaluatedResult(firstResult, repairResult, retryTargetIds)
      : {
        ...repairResult,
        responseDiagnostics: [...(firstResult?.responseDiagnostics || []), ...(repairResult?.responseDiagnostics || [])]
      },
    attempts: 2
  };
}
