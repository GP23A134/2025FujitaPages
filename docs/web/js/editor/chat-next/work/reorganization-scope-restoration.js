function sameIds(left, right) {
  return Array.isArray(left) && Array.isArray(right)
    && [...left].sort().join('\n') === [...right].sort().join('\n');
}

export function restoreConfirmedReorganizationScope({
  editorContext, savedScope, savedStructure, targetTypes, referenceHierarchy, reorganizationStyle, replan = false
}) {
  if (!editorContext || typeof editorContext.createSnapshot !== 'function') {
    throw new TypeError('再編対象を復元する編集コンテキストが必要です。');
  }
  const targetIds = Array.isArray(savedStructure?.targetIds) ? savedStructure.targetIds : [];

  const types = reorganizationStyle === 'rebuild_subclasses'
    ? ['class']
    : Array.isArray(targetTypes) ? targetTypes.filter((type) => ['top', 'middle', 'class'].includes(type)) : [];
  const snapshotFor = (ids) => editorContext.createSnapshot({
    message: '', selectedIds: ids,
    explicitlySelectedIds: savedScope?.explicitlySelectedIds || [],
    targetTypes: types.length ? types : null,
    includeDescendantTargets: false,
    additionalReferenceIds: savedScope?.referenceIds || [],
    referenceHierarchy: referenceHierarchy === true
  });
  if (replan) {
    const roots = Array.isArray(savedScope?.rootIds) && savedScope.rootIds.length
      ? savedScope.rootIds : (savedScope?.editableIds || []);
    const scopeSnapshot = editorContext.createSnapshot({
      message: '', selectedIds: roots,
      explicitlySelectedIds: savedScope?.explicitlySelectedIds || [],
      targetTypes: types.length ? types : null,
      includeDescendantTargets: reorganizationStyle === 'rebuild_subclasses',
      additionalReferenceIds: savedScope?.referenceIds || [],
      referenceHierarchy: referenceHierarchy === true
    });
    if (!scopeSnapshot.editableIds.length) return { status: 'stale', reason: 'missing_replan_targets' };
    return { status: 'replan', scopeSnapshot };
  }

  if (!targetIds.length) return { status: 'stale', reason: 'missing_targets' };
  const approvedSnapshot = snapshotFor(targetIds);
  const approvedIdsRestorable = approvedSnapshot.editableIds.length === new Set(targetIds).size
    && sameIds(approvedSnapshot.editableIds, targetIds);
  if (!approvedIdsRestorable) return { status: 'stale', reason: 'missing_approved_targets' };

  // Resume against the exact targets shown in the approved structure plan.
  // Re-expanding selected roots can add or remove targets after approval.
  const scopeSnapshot = {
    ...approvedSnapshot,
    scope: { ...approvedSnapshot.scope, rootIds: savedScope?.rootIds || approvedSnapshot.scope.rootIds }
  };
  return { status: 'restored', scopeSnapshot, structureTargetsDiffer: false };
}
