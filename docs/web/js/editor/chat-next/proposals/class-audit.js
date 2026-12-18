const idKey = (ids) => [...ids].sort((left, right) => String(left).localeCompare(String(right))).join('\n');

export function createClassAuditInventory(snapshot, targetIds, structureSummary = null) {
  if (!snapshot || !Array.isArray(targetIds) || !snapshot.scope?.stateSignature) {
    throw new TypeError('固定済みのクラス範囲が必要です。');
  }
  const expectedIds = [...new Set(targetIds)];
  if (expectedIds.length !== targetIds.length
    || idKey(expectedIds) !== idKey(snapshot.editableIds || [])) {
    throw new Error('調査対象と編集範囲が一致しません。');
  }

  const opaqueClasses = Array.isArray(snapshot.context?.classes) ? snapshot.context.classes : [];
  const byOpaqueId = new Map(opaqueClasses.map((item) => [item.id, item]));
  const hintGroupByOpaqueId = new Map();
  for (const group of structureSummary?.targetGroups || []) {
    for (const cluster of group.clusters || []) {
      for (const member of cluster.members || []) {
        if (typeof member.id === 'string') hintGroupByOpaqueId.set(member.id, cluster.key);
      }
    }
  }

  const items = expectedIds.map((targetId) => {
    const opaqueId = snapshot.opaqueIdByLocalId?.get(targetId);
    const target = opaqueId ? byOpaqueId.get(opaqueId) : null;
    if (!target || target.access !== 'editable') {
      throw new Error(`調査対象「${targetId}」を固定範囲から確認できません。`);
    }
    const reversedPath = [];
    let current = target;
    const visited = new Set();
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      reversedPath.push({ id: snapshot.localIdByOpaqueId?.get(current.id) || '', label: current.label, type: current.type });
      current = current.parentId ? byOpaqueId.get(current.parentId) : null;
    }
    return {
      targetId,
      label: String(target.label || ''),
      type: target.type,
      currentParentId: target.parentId ? snapshot.localIdByOpaqueId?.get(target.parentId) || '' : '',
      currentPath: reversedPath.reverse(),
      similarityHintGroup: hintGroupByOpaqueId.get(opaqueId) || '',
      status: 'pending',
      reason: '',
      destinationId: '',
      destinationLabel: ''
    };
  });

  return {
    version: 'class-audit-inventory-v1',
    sourceFingerprint: snapshot.fingerprint || '',
    sourceStateSignature: snapshot.scope.stateSignature,
    dataVersion: snapshot.scope.dataVersion || '',
    targetIds: expectedIds,
    items,
    counts: { total: items.length, pending: items.length, suggested: 0, confirmed: 0, hold: 0 }
  };
}

export function verifyClassAuditInventory(inventory, targetIds, fingerprint) {
  const expected = [...new Set(targetIds || [])];
  const actual = Array.isArray(inventory?.items) ? inventory.items.map((item) => item?.targetId) : [];
  const actualSet = new Set();
  const duplicates = [];
  for (const id of actual) {
    if (actualSet.has(id)) duplicates.push(id);
    actualSet.add(id);
  }
  const expectedSet = new Set(expected);
  const outOfScope = actual.filter((id) => !expectedSet.has(id));
  const missing = expected.filter((id) => !actualSet.has(id));
  const valid = inventory?.version === 'class-audit-inventory-v1'
    && inventory.sourceFingerprint === fingerprint
    && idKey(inventory.targetIds || []) === idKey(expected)
    && actual.length === expected.length
    && !duplicates.length && !outOfScope.length && !missing.length;
  return { valid, total: expected.length, recorded: actual.length, duplicates, outOfScope, missing };
}

export function updateClassAuditInventory(inventory, targetReviews = []) {
  const reviewById = new Map();
  for (const review of targetReviews) {
    if (typeof review?.targetId !== 'string' || reviewById.has(review.targetId)) continue;
    reviewById.set(review.targetId, review);
  }
  const items = (inventory?.items || []).map((item) => {
    const review = reviewById.get(item.targetId);
    if (!review) return { ...item, status: 'pending', reason: '', destinationId: '', destinationLabel: '' };
    const status = review.disposition === 'hold' ? 'hold'
      : ['move', 'unchanged'].includes(review.disposition) ? 'suggested' : 'pending';
    return {
      ...item,
      status,
      reason: String(review.reason || ''),
      destinationId: String(review.destinationId || ''),
      destinationLabel: String(review.destinationLabel || '')
    };
  });
  const counts = { total: items.length, pending: 0, suggested: 0, confirmed: 0, hold: 0 };
  for (const item of items) counts[item.status in counts ? item.status : 'pending'] += 1;
  return { ...inventory, items, counts };
}

