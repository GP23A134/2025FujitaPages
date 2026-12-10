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

  const savedScopeIds = Array.isArray(savedScope?.editableIds) ? savedScope.editableIds : [];
  const savedScopeIdsProvided = savedScopeIds.length > 0;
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

  if (reorganizationStyle === 'rebuild_subclasses' && !expanded?.editableIds?.length) {
    return { status: 'stale', reason: 'missing_descendant_targets' };
  }

  const expectedStateSignature = savedStructure.sourceStateSignature || savedScope?.stateSignature || '';
  if (expectedStateSignature && approvedSnapshot.scope.stateSignature !== expectedStateSignature) {
    return { status: 'stale', reason: 'fingerprint_changed' };
  }
  if (!expectedStateSignature && savedStructure.sourceFingerprint
    && savedStructure.sourceFingerprint.length < 500000
    && approvedSnapshot.fingerprint !== savedStructure.sourceFingerprint) {
    return { status: 'stale', reason: 'fingerprint_changed' };
  }

  const currentScopeSnapshot = expanded?.editableIds?.length ? expanded
    : savedScopeIds.length ? snapshotFor(savedScopeIds) : approvedSnapshot;
  const scopeDiffers = !approvedIdsRestorable
    || (savedScopeIdsProvided && !sameIds(savedScopeIds, targetIds))
    || Boolean(expanded?.editableIds?.length && !sameIds(expanded.editableIds, targetIds));
  if (scopeDiffers) {
    return {
      status: 'scope_mismatch',
      scopeSnapshot: currentScopeSnapshot,
      approvedTargetCount: targetIds.length,
      savedScopeTargetCount: savedScopeIds.length,
      currentTargetCount: currentScopeSnapshot.editableIds.length
    };
  }

  const scopeSnapshot = {
    ...approvedSnapshot,
    scope: { ...approvedSnapshot.scope, rootIds: savedScope?.rootIds || approvedSnapshot.scope.rootIds }
  };
  return { status: 'restored', scopeSnapshot, structureTargetsDiffer: false };
}
