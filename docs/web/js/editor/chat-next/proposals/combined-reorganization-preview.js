export function createCombinedReorganizationPreview(proposals, alternativeGroups, editor, structurePlanId) {
  const items = Array.isArray(proposals) ? proposals : [];
  if (!items.length || (alternativeGroups || []).length) return null;
  if (items.some((item) => item.proposal?.questions?.length)) return null;

  const additionsById = new Map();
  const movesByTarget = new Map();
  const reasons = new Set();
  const uncertainties = new Set();
  const editableIds = new Set();
  const availableIds = new Set();
  const base = items[0];
  for (const item of items) {
    if (item.baseFingerprint !== base.baseFingerprint) return null;
    for (const id of item.editableIds || []) editableIds.add(id);
    for (const id of item.availableIds || []) availableIds.add(id);
    if (item.proposal?.reason) reasons.add(item.proposal.reason);
    (item.proposal?.uncertainties || []).forEach((text) => uncertainties.add(text));
    for (const operation of item.operations || item.proposal?.operations || []) {
      if (operation.type === 'addClass') {
        if (!operation.temporaryId) return null;
        const previous = additionsById.get(operation.temporaryId);
        if (previous && JSON.stringify(previous) !== JSON.stringify(operation)) return null;
        additionsById.set(operation.temporaryId, operation);
        continue;
      }
      if (operation.type !== 'moveClass' || !operation.classId || !operation.destinationId) return null;
      const previous = movesByTarget.get(operation.classId);
      if (previous && previous.destinationId !== operation.destinationId) return null;
      movesByTarget.set(operation.classId, operation);
    }
  }
  if (!movesByTarget.size) return null;

  const orderedAdditions = [];
  const visiting = new Set();
  const visited = new Set();
  const visitAddition = (id) => {
    if (visited.has(id)) return true;
    if (visiting.has(id)) return false;
    const operation = additionsById.get(id);
    if (!operation) return false;
    visiting.add(id);
    if (operation.parentId && additionsById.has(operation.parentId) && !visitAddition(operation.parentId)) return false;
    if (operation.parentId && String(operation.parentId).startsWith('reorg:') && !additionsById.has(operation.parentId)) return false;
    visiting.delete(id);
    visited.add(id);
    orderedAdditions.push(operation);
    return true;
  };
  for (const id of additionsById.keys()) if (!visitAddition(id)) return null;

  const moves = [...movesByTarget.values()];
  const operations = [...orderedAdditions, ...moves];
  for (const operation of operations) {
    for (const id of [operation.classId, operation.destinationId, operation.parentId]) if (id) availableIds.add(id);
  }
  const moveIds = moves.map((operation) => operation.classId);
  let candidate;
  try {
    candidate = editor.applyOperations(operations, base.baseFingerprint,
      [...new Set([...editableIds, ...moveIds])], [...availableIds], base.operationPolicy);
  } catch {
    return null;
  }
  const proposalId = `hierarchy_reorganization_${structurePlanId || 'combined'}`;
  const proposal = {
    ...base.proposal,
    id: proposalId,
    title: '再編案（構造追加・対象クラス移動）',
    summary: `中間クラスの追加${orderedAdditions.length}件と対象クラスの移動${moves.length}件をまとめて適用します。`,
    reason: [...reasons].join('\n\n') || '確定した構造案に沿って対象クラスを移動します。',
    uncertainties: [...uncertainties],
    operations
  };
  return {
    ...base,
    proposal,
    operations,
    editableIds: [...new Set([...editableIds, ...moveIds])],
    availableIds: [...availableIds],
    candidate,
    stage: 'combined',
    structurePlanId,
    structureDependencyId: null,
    structureGateIds: [],
    structureGateGroups: [],
    status: 'pending'
  };
}
