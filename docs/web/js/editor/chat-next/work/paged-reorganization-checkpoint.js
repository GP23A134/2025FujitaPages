import { updateClassAuditInventory } from '../proposals/class-audit.js?v=20261218-class-audit-v1';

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
  pages,
  classAudit = null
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
  const updatedClassAudit = classAudit
    ? updateClassAuditInventory(classAudit, pageResults.flatMap((result) => result.targetReviews || []))
    : null;
  return {
    stage,
    cursor,
    completedIds,
    remainingIds: orderedTargetIds.filter((id) => !reviewedIds.has(id)),
    dataVersion: dataVersion || '',
    pagedReorganization: {
      version: 'fixed-structure-paged-reorganization-v9', scopeSignature,
      sourceFingerprint: sourceFingerprint || '', sourceStateSignature: sourceStateSignature || '',
      pageSize, revisionCount, structureApproval,
      structurePlan, structurePlanState: structurePlanState === 'ready' || structureApproval === 'approved' ? 'ready' : 'planning',
      ...(updatedClassAudit ? { classAudit: updatedClassAudit } : {}),
      pages: pages.map((page) => ({ ...page, result: pageResultMap.get(page.id) || page.result || null }))
    }
  };
}
