function readAdditionChain(destinationId, additionsById) {
  const chain = [];
  const visiting = new Set();
  let currentId = destinationId;
  while (additionsById.has(currentId)) {
    if (visiting.has(currentId)) return null;
    visiting.add(currentId);
    const addition = additionsById.get(currentId);
    chain.push(addition);
    currentId = addition.parentId || '';
  }
  if (String(currentId).startsWith('reorg:')) return null;
  if (destinationId && !chain.length && String(destinationId).startsWith('reorg:')) return null;
  return chain.reverse();
}

/**
 * Build one preview proposal for each independently applicable middle-class
 * destination. Destinations that share a newly-created ancestor stay together
 * so the ancestor is never duplicated across proposals.
 */
export function createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId) {
  const items = Array.isArray(proposals) ? proposals : [];
  if (!items.length || (alternativeGroups || []).length) return null;
  if (items.some((item) => item.proposal?.questions?.length)) return null;

  const additionsById = new Map();
  const movesByTarget = new Map();
  const sourceByTarget = new Map();
  const reasons = new Set();
  const uncertainties = new Set();
  const groupByKey = new Map();
  const base = items[0];

  for (const item of items) {
    if (item.baseFingerprint !== base.baseFingerprint) return null;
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
      sourceByTarget.set(operation.classId, item);
    }
  }
  if (!movesByTarget.size) return null;

  for (const move of movesByTarget.values()) {
    const chain = readAdditionChain(move.destinationId, additionsById);
    if (!chain) return null;
    const root = chain[0];
    const key = root ? `added-tree:${root.temporaryId}` : `existing:${move.destinationId}`;
    if (!groupByKey.has(key)) groupByKey.set(key, { key, root, moves: [], additions: new Map() });
    const group = groupByKey.get(key);
    group.moves.push(move);
    chain.forEach((addition) => group.additions.set(addition.temporaryId, addition));
  }

  const state = editor.getState();
  const classById = new Map((state.classes || []).map((item) => [item.id, item]));
  const groups = [...groupByKey.values()].sort((left, right) => {
    const leftLabel = left.root?.label || classById.get(left.moves[0]?.destinationId)?.label || left.key;
    const rightLabel = right.root?.label || classById.get(right.moves[0]?.destinationId)?.label || right.key;
    return leftLabel.localeCompare(rightLabel, 'ja');
  });

  const previews = [];
  for (const [groupIndex, group] of groups.entries()) {
    const orderedAdditions = [];
    const visiting = new Set();
    const visited = new Set();
    const visitAddition = (id) => {
      if (visited.has(id)) return true;
      if (visiting.has(id)) return false;
      const operation = group.additions.get(id);
      if (!operation) return false;
      visiting.add(id);
      if (operation.parentId && group.additions.has(operation.parentId)
        && !visitAddition(operation.parentId)) return false;
      visiting.delete(id);
      visited.add(id);
      orderedAdditions.push(operation);
      return true;
    };
    for (const id of group.additions.keys()) if (!visitAddition(id)) return null;

    const moves = group.moves;
    const operations = [...orderedAdditions, ...moves];
    const groupItems = moves.map((operation) => sourceByTarget.get(operation.classId)).filter(Boolean);
    const groupEditableIds = [...new Set(moves.map((operation) => operation.classId))];
    const groupAvailableIds = new Set(groupItems.flatMap((item) => item.availableIds || []));
    for (const operation of operations) {
      for (const id of [operation.classId, operation.destinationId, operation.parentId]) {
        if (id) groupAvailableIds.add(id);
      }
    }
    try {
      editor.applyOperations(operations, base.baseFingerprint,
        groupEditableIds, [...groupAvailableIds], base.operationPolicy);
    } catch {
      return null;
    }

    const { candidate: _candidate, ...proposalBase } = base;
    const destinationLabel = group.root?.label
      || classById.get(moves[0]?.destinationId)?.label
      || '中間クラス';
    previews.push({
      ...proposalBase,
      proposal: {
        ...base.proposal,
        id: `hierarchy_reorganization_${structurePlanId || 'combined'}${groupIndex ? `_${groupIndex + 1}` : ''}`,
        title: `再編案（${destinationLabel}）`,
        summary: `中間クラスの追加${orderedAdditions.length}件と対象クラスの移動${moves.length}件をまとめます。`,
        reason: [...reasons].join('\n\n') || '確定した構造案に沿って対象クラスを移動します。',
        uncertainties: [...uncertainties],
        operations
      },
      operations,
      editableIds: groupEditableIds,
      availableIds: [...groupAvailableIds],
      stage: 'combined',
      structurePlanId,
      structureDependencyId: null,
      structureGateIds: [],
      structureGateGroups: [],
      status: 'pending'
    });
  }
  return previews;
}

// Kept for callers that require a single safe combined preview.
export function createCombinedReorganizationPreview(proposals, alternativeGroups, editor, structurePlanId) {
  const previews = createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId);
  return previews?.length === 1 ? previews[0] : null;
}
