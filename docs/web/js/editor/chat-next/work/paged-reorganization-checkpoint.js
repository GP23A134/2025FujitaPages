export function buildPagedReorganizationCheckpoint({
  stage,
  pageResultMap,
  orderedTargetIds,
  dataVersion,
  scopeSignature,
  sourceFingerprint,
  sourceStateSignature,
  pageSize,
  revisionCount,
  structurePlan,
  structurePlanState,
  structureApproval,
  pages
}) {
  const pageResults = [...pageResultMap.values()];
  const completedIds = [];
  const reviewedIds = new Set();
  let cursor = 0;
  for (const result of pageResults) {
    const reviews = result.targetReviews || [];
    cursor += reviews.length;
    for (const review of reviews) {
      completedIds.push(review.targetId);
      reviewedIds.add(review.targetId);
    }
  }
  return {
    stage,
    cursor,
    completedIds,
    remainingIds: orderedTargetIds.filter((id) => !reviewedIds.has(id)),
    dataVersion: dataVersion || '',
    pagedReorganization: {
      version: 'fixed-structure-paged-reorganization-v8', scopeSignature,
      sourceFingerprint: sourceFingerprint || '', sourceStateSignature: sourceStateSignature || '',
      pageSize, revisionCount, structureApproval,
      structurePlan, structurePlanState: structurePlanState === 'ready' || structureApproval === 'approved' ? 'ready' : 'planning',
      pages: pages.map((page) => ({ ...page, result: pageResultMap.get(page.id) || page.result || null }))
    }
  };
}
