function sameIds(left, right) {
  return Array.isArray(left) && Array.isArray(right)
    && [...left].sort().join('\n') === [...right].sort().join('\n');
}

export function restoreConfirmedReorganizationScope({
  editorContext, savedScope, savedStructure, targetTypes, referenceHierarchy, reorganizationStyle
}) {
  if (!editorContext || typeof editorContext.createSnapshot !== 'function') {
    throw new TypeError('再編対象を復元する編集コンテキストが必要です。');
  }
  const targetIds = Array.isArray(savedStructure?.targetIds) ? savedStructure.targetIds : [];
  if (!targetIds.length) return { status: 'stale', reason: 'missing_targets' };

  const types = reorganizationStyle === 'rebuild_subclasses'
    ? ['class']
    : Array.isArray(targetTypes) ? targetTypes.filter((type) => ['top', 'middle', 'class'].includes(type)) : [];
  const snapshotFor = (ids) => editorContext.createSnapshot({
    message: '', selectedIds: ids,
    targetTypes: types.length ? types : null,
    includeDescendantTargets: false,
    additionalReferenceIds: savedScope?.referenceIds || [],
    referenceHierarchy: referenceHierarchy === true
  });
  const approvedSnapshot = snapshotFor(targetIds);
  const approvedIdsRestorable = approvedSnapshot.editableIds.length === new Set(targetIds).size
    && sameIds(approvedSnapshot.editableIds, targetIds);

  let expanded = null;
  if (Array.isArray(savedScope?.rootIds) && savedScope.rootIds.length && types.length) {
    expanded = editorContext.createSnapshot({
      message: '', selectedIds: savedScope.rootIds,
      targetTypes: types,
      includeDescendantTargets: true,
      additionalReferenceIds: savedScope.referenceIds || [],
      referenceHierarchy: referenceHierarchy === true
    });
  }

  if (!approvedIdsRestorable) {
    return { status: 'stale', reason: 'missing_approved_targets' };
  }

  // The approved target IDs are the authority for this continuation. Re-expanding
  // the selected roots can produce a different set after hierarchy changes and
  // must not silently replace (or block) the targets the user approved.
  const scopeSnapshot = {
    ...approvedSnapshot,
    scope: { ...approvedSnapshot.scope, rootIds: savedScope?.rootIds || approvedSnapshot.scope.rootIds }
  };
  return { status: 'restored', scopeSnapshot, structureTargetsDiffer: false };
}
