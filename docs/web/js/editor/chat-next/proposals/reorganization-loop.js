const STRUCTURE_TYPES = new Set(['addClass', 'renameClass', 'deleteClass', 'promoteClass']);
const MOVE_TYPES = new Set(['moveClass']);

export const MAX_REORGANIZATION_REVISIONS = 2;

export function getReorganizationSignature(result) {
  const sourceOperations = (result?.proposals || []).flatMap((item) => item.operations || []);
  const additions = new Map(sourceOperations.filter((operation) => operation.type === 'addClass' && operation.temporaryId)
    .map((operation) => [operation.temporaryId, operation]));
  const destinationKey = (id, seen = new Set()) => {
    if (!id) return 'root';
    const addition = additions.get(id);
    if (!addition) return `existing:${id}`;
    if (seen.has(id)) return 'temporary-cycle';
    const nextSeen = new Set(seen).add(id);
    return `new:${addition.classType}:${addition.label}:${destinationKey(addition.parentId, nextSeen)}`;
  };
  const operations = sourceOperations
    .map((operation) => ({
      type: operation.type,
      classId: operation.classId || null,
      destinationId: operation.type === 'moveClass' ? destinationKey(operation.destinationId) : null,
      parentId: operation.type === 'addClass' ? destinationKey(operation.parentId) : null,
      classType: operation.classType || null,
      label: operation.label || null
    }))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return JSON.stringify(operations);
}

export function createReorganizationFeedback(result, classes, round) {
  const assessment = result?.structureAssessment;
  if (!assessment?.needsRevision) return null;
  const classById = new Map((classes || []).map((item) => [item.id, item]));
  const labelsByTemporaryId = new Map();
  (result.proposals || []).flatMap((item) => item.operations || []).forEach((operation) => {
    if (operation.type === 'addClass' && operation.temporaryId) labelsByTemporaryId.set(operation.temporaryId, operation.label);
  });
  const labelFor = (id) => classById.get(id)?.label || labelsByTemporaryId.get(id) || '不明なクラス';
  const parentLabel = (id) => id ? labelFor(id) : '最上位';
  const affectedIds = new Set(assessment.affectedTargetIds || []);
  const assignments = [];
  for (const item of result.proposals || []) {
    for (const operation of item.operations || []) {
      if (MOVE_TYPES.has(operation.type) && affectedIds.has(operation.classId)) {
        assignments.push({
          target: labelFor(operation.classId),
          destination: parentLabel(operation.destinationId)
        });
      }
      if (STRUCTURE_TYPES.has(operation.type) && operation.type === 'addClass') {
        assignments.push({
          structure: `新設${operation.classType === 'middle' ? '中間' : '上位'}クラス「${operation.label}」`,
          parent: parentLabel(operation.parentId)
        });
      }
    }
  }
  const affectedReviews = (result.targetReviews || [])
    .filter((review) => affectedIds.has(review.targetId))
    .slice(0, 200)
    .map((review) => ({
      target: review.targetLabel,
      disposition: review.disposition,
      reason: review.reason,
      ...(review.destinationLabel ? { destination: review.destinationLabel } : {})
    }));
  return {
    round,
    reason: assessment.reason,
    affectedTargets: affectedReviews,
    currentStructure: assignments.slice(0, 100)
  };
}
