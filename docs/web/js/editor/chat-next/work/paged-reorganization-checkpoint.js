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
  structureApproval,
  pages
}) {
  return {
    stage,
    cursor: [...pageResultMap.values()].reduce((sum, result) => sum + (result.targetReviews || []).length, 0),
    completedIds: [...pageResultMap.values()].flatMap((result) => (result.targetReviews || []).map((review) => review.targetId)),
    remainingIds: orderedTargetIds.filter((id) => ![...pageResultMap.values()].some((result) =>
      (result.targetReviews || []).some((review) => review.targetId === id))),
    dataVersion: dataVersion || '',
    pagedReorganization: {
      version: 'fixed-structure-paged-reorganization-v8', scopeSignature,
      sourceFingerprint: sourceFingerprint || '', sourceStateSignature: sourceStateSignature || '',
      pageSize, revisionCount,
      structurePlan, structureApproval,
      pages: pages.map((page) => ({ ...page, result: pageResultMap.get(page.id) || page.result || null }))
    }
  };
}
