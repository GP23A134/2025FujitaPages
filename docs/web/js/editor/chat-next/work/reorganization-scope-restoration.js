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

  const differs = Boolean(expanded?.editableIds?.length && !sameIds(expanded.editableIds, targetIds));
  const expectedIds = differs ? expanded.editableIds : targetIds;
  const snapshot = expanded?.editableIds?.length ? expanded : editorContext.createSnapshot({
    message: '', selectedIds: targetIds,
    additionalReferenceIds: savedScope?.referenceIds || [],
    referenceHierarchy: referenceHierarchy === true
  });

  if (snapshot.editableIds.length !== new Set(snapshot.editableIds).size
    || !sameIds(snapshot.editableIds, expectedIds)) {
    return { status: 'stale', reason: 'target_ids_unrestorable' };
  }
  const expectedStateSignature = savedStructure.sourceStateSignature || savedScope?.stateSignature || '';
  if (expectedStateSignature && snapshot.scope.stateSignature !== expectedStateSignature) {
    return { status: 'stale', reason: 'fingerprint_changed' };
  }
  if (!expectedStateSignature && savedStructure.sourceFingerprint
    && savedStructure.sourceFingerprint.length < 500000
    && snapshot.fingerprint !== savedStructure.sourceFingerprint) {
    return { status: 'stale', reason: 'fingerprint_changed' };
  }

  const scopeSnapshot = differs ? {
    ...snapshot,
    scope: { ...snapshot.scope, rootIds: savedScope.rootIds || snapshot.scope.rootIds }
  } : snapshot;
  return { status: 'restored', scopeSnapshot, structureTargetsDiffer: differs };
}
