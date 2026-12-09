function readAdditionChain(destinationId, additionsById) {
  const chain = [];
  const visiting = new Set();
  let currentId = destinationId;
  while (additionsById.has(currentId)) {
    if (visiting.has(currentId)) return null;
    visiting.add(currentId);
    const addition = additionsById.get(currentId);
    chain.push(addition);
    currentId = addition.operation.parentId || '';
  }
  if (String(currentId).startsWith('reorg:')) return null;
  if (destinationId && !chain.length && String(destinationId).startsWith('reorg:')) return null;
  return chain.reverse();
}

function uniqueOperations(operations) {
  const seen = new Set();
  return operations.filter((operation) => {
    const key = JSON.stringify(operation);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Build review proposals by destination, keeping each new destination's add and moves together. */
export function createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId) {
  const items = Array.isArray(proposals) ? proposals : [];
  if (!items.length || (alternativeGroups || []).length) return null;
  if (items.some((item) => item.proposal?.questions?.length)) return null;

  const base = items[0];
  const additionsById = new Map();
  const movesByTarget = new Map();
  const groupByDestination = new Map();

  const ensureGroup = (destinationId) => {
    if (!groupByDestination.has(destinationId)) groupByDestination.set(destinationId, {
      destinationId, moves: [], addition: null, sourceItems: new Set(), reasons: new Set(), uncertainties: new Set()
    });
    return groupByDestination.get(destinationId);
  };

  for (const item of items) {
    if (item.baseFingerprint !== base.baseFingerprint) return null;
    for (const operation of item.operations || item.proposal?.operations || []) {
      if (operation.type === 'addClass') {
        if (!operation.temporaryId) return null;
        const previous = additionsById.get(operation.temporaryId);
        if (previous && JSON.stringify(previous.operation) !== JSON.stringify(operation)) return null;
        additionsById.set(operation.temporaryId, { operation, item });
        const group = ensureGroup(operation.temporaryId);
        group.sourceItems.add(item);
        if (item.proposal?.reason) group.reasons.add(item.proposal.reason);
        (item.proposal?.uncertainties || []).forEach((text) => group.uncertainties.add(text));
        continue;
      }
      if (operation.type !== 'moveClass' || !operation.classId || !operation.destinationId) return null;
      const previous = movesByTarget.get(operation.classId);
      if (previous && previous.operation.destinationId !== operation.destinationId) return null;
      if (!previous) movesByTarget.set(operation.classId, { operation, item });
      const group = ensureGroup(operation.destinationId);
      if (!previous) group.moves.push(operation);
      group.sourceItems.add(item);
      if (item.proposal?.reason) group.reasons.add(item.proposal.reason);
      (item.proposal?.uncertainties || []).forEach((text) => group.uncertainties.add(text));
    }
  }

  for (const [temporaryId, addition] of additionsById) {
    const group = ensureGroup(temporaryId);
    if (group.addition && JSON.stringify(group.addition.operation) !== JSON.stringify(addition.operation)) return null;
    group.addition = addition;
    group.sourceItems.add(addition.item);
  }

  const state = editor.getState();
  const classById = new Map((state.classes || []).map((item) => [item.id, item]));
  const pendingGroups = [...groupByDestination.values()];
  const groupDepth = (destinationId) => {
    const chain = readAdditionChain(destinationId, additionsById);
    return chain ? chain.length : Number.MAX_SAFE_INTEGER;
  };
  pendingGroups.sort((left, right) => groupDepth(left.destinationId) - groupDepth(right.destinationId)
    || String(left.destinationId).localeCompare(String(right.destinationId)));

  const previewGroups = [];
  const proposalIdByDestination = new Map();
  for (const [groupIndex, group] of pendingGroups.entries()) {
    const addition = group.addition?.operation || null;
    const parentId = addition?.parentId || null;
    const hasNewParent = Boolean(parentId && additionsById.has(parentId));
    const sourceItems = [...group.sourceItems];
    if (!sourceItems.length) return null;
    const destination = classById.get(group.destinationId);
    const destinationLabel = addition?.label || destination?.label || '分類先';
    const title = addition
      ? `再編案（新設「${destinationLabel}」）`
      : `移動案（${destinationLabel}）`;
    const maxMoves = 100 - (addition ? 1 : 0);
    if (maxMoves < 1) return null;
    const moveChunks = [];
    for (let offset = 0; offset < group.moves.length; offset += maxMoves) {
      moveChunks.push(group.moves.slice(offset, offset + maxMoves));
    }
    if (!moveChunks.length) moveChunks.push([]);
    let previousChunkProposalId = null;
    for (const [chunkIndex, moves] of moveChunks.entries()) {
      const chunkAddition = chunkIndex === 0 ? addition : null;
      const sourceBase = sourceItems[0];
      const operations = uniqueOperations([...(chunkAddition ? [chunkAddition] : []), ...moves]);
      const editableIds = [...new Set(moves.map((operation) => operation.classId))];
      const availableIds = new Set(sourceItems.flatMap((item) => item.availableIds || []));
      for (const operation of operations) {
        for (const id of [operation.classId, operation.destinationId, operation.parentId]) {
          if (id) availableIds.add(id);
        }
      }
      const proposalId = `hierarchy_reorganization_${structurePlanId || 'combined'}_${groupIndex + 1}_${chunkIndex + 1}`;
      const summary = chunkAddition
        ? `新設クラス1件と、移動${moves.length}件をまとめます。`
        : addition
          ? `新設「${destinationLabel}」への移動${moves.length}件`
          : `移動先「${destinationLabel}」への変更 ${moves.length}件`;
      const preview = {
        ...sourceBase,
        proposal: {
          ...sourceBase.proposal,
          id: proposalId,
          title: `${title}${moveChunks.length > 1 ? ` ${chunkIndex + 1}` : ''}`,
          summary,
          reason: [...group.reasons].join('\n\n') || '確定した構造案に沿って対象クラスを移動します。',
          uncertainties: [...group.uncertainties],
          operations
        },
        operations,
        editableIds,
        availableIds: [...availableIds],
        candidate: null,
        stage: 'combined',
        structurePlanId,
        structureDependencyId: null,
        structureGateIds: [],
        structureGateGroups: [],
        status: 'pending'
      };
      const dependencyDestination = chunkIndex > 0
        ? (addition ? group.destinationId : null)
        : hasNewParent ? parentId : null;
      const dependencyId = dependencyDestination
        ? (chunkIndex > 0 ? previousChunkProposalId : proposalIdByDestination.get(dependencyDestination))
        : null;
      if (dependencyDestination && !dependencyId) return null;
      if (dependencyId) {
        preview.structureDependencyId = dependencyId;
        preview.status = 'waiting_structure';
      }
      if (chunkIndex === 0 && addition) proposalIdByDestination.set(addition.temporaryId, proposalId);
      if (chunkIndex === 0 && !proposalIdByDestination.has(group.destinationId)) {
        proposalIdByDestination.set(group.destinationId, proposalId);
      }
      if (!dependencyId) {
        try {
          // Validate, but do not retain the candidate graph in the preview result.
          editor.applyOperations(operations, base.baseFingerprint,
            editableIds, [...availableIds], sourceBase.operationPolicy);
        } catch {
          return null;
        }
      }
      previewGroups.push(preview);
      previousChunkProposalId = proposalId;
    }
  }

  return previewGroups.length ? previewGroups : null;
}

export function createCombinedReorganizationPreview(proposals, alternativeGroups, editor, structurePlanId) {
  const combined = createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId);
  return combined?.length === 1 ? combined[0] : null;
}
