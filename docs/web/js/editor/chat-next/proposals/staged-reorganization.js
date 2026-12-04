const STRUCTURE_TYPES = new Set(['addClass', 'renameClass', 'deleteClass']);
const MOVEMENT_TYPES = new Set(['moveClass', 'promoteClass']);

export function stageDesignProposals(proposals, alternativeGroups, editor, structurePlanId) {
  const staged = [];
  const idsByOriginal = new Map();
  const usedIds = new Set();
  const addedClassNames = new Set();
  const uniqueId = (base) => {
    let id = base;
    let suffix = 2;
    while (usedIds.has(id)) id = `${base}_${suffix++}`;
    usedIds.add(id);
    return id;
  };

  for (const item of proposals || []) {
    const sourceOperations = item.operations || item.proposal?.operations || [];
    const baseId = item.proposal.id;
    const temporaryIds = new Map(sourceOperations
      .filter((operation) => operation.type === 'addClass' && operation.temporaryId)
      .map((operation) => [operation.temporaryId, `${structurePlanId || 'structure'}:${baseId}:${operation.temporaryId}`]));
    const operations = sourceOperations.map((operation) => {
      const next = { ...operation };
      for (const key of ['temporaryId', 'parentId', 'classId', 'destinationId']) {
        if (temporaryIds.has(next[key])) next[key] = temporaryIds.get(next[key]);
      }
      return next;
    });
    if (operations.some((operation) => !STRUCTURE_TYPES.has(operation.type) && !MOVEMENT_TYPES.has(operation.type))) {
      throw new Error('再編の段階適用で未対応の操作が含まれています。追加・改名・削除・移動以外の操作を分けて再提案してください。');
    }
    const structureOperations = operations.filter((operation) => STRUCTURE_TYPES.has(operation.type));
    const movementOperations = operations.filter((operation) => MOVEMENT_TYPES.has(operation.type));
    for (const operation of structureOperations) {
      if (operation.type !== 'addClass') continue;
      const nameKey = `${operation.classType}:${String(operation.label || '').trim()}`;
      if (addedClassNames.has(nameKey)) throw new Error(`再編案で同じ種類の「${operation.label}」が重複して追加されています。共通の追加先を1つにまとめて再提案してください。`);
      addedClassNames.add(nameKey);
    }
    const ids = { structure: null, movement: null };

    if (structureOperations.length) {
      ids.structure = uniqueId(movementOperations.length ? `${baseId}__structure` : baseId);
      const proposal = {
        ...item.proposal,
        id: ids.structure,
        title: movementOperations.length ? `${item.proposal.title || '変更案'}（構造）` : item.proposal.title,
        summary: `構造変更 ${structureOperations.length}件`,
        operations: structureOperations
      };
      let candidate;
      try {
        candidate = editor.applyOperations(structureOperations, item.baseFingerprint,
          item.editableIds, item.availableIds, item.operationPolicy);
      } catch (error) {
        if (structureOperations.some((operation) => operation.type === 'deleteClass')) {
          throw new Error(`削除を移動より先に適用できることを確認できませんでした。削除案を分けるか、子孫を含む許可範囲を見直してください。${error?.message ? ` ${error.message}` : ''}`);
        }
        throw error;
      }
      staged.push({
        ...item,
        structurePlanId,
        proposal,
        operations: structureOperations,
        candidate,
        stage: 'structure',
        status: 'pending',
        structureDependencyId: null
      });
    }

    if (movementOperations.length) {
      ids.movement = uniqueId(structureOperations.length ? `${baseId}__movement` : baseId);
      const dependsOnStructure = Boolean(ids.structure);
      const proposal = {
        ...item.proposal,
        id: ids.movement,
        title: structureOperations.length ? `${item.proposal.title || '変更案'}（移動）` : item.proposal.title,
        summary: `移動操作 ${movementOperations.length}件${dependsOnStructure ? '。構造変更の適用後に再検証します。' : ''}`,
        operations: movementOperations
      };
      staged.push({
        ...item,
        structurePlanId,
        proposal,
        operations: movementOperations,
        candidate: dependsOnStructure ? null : item.candidate,
        stage: 'movement',
        status: dependsOnStructure ? 'waiting_structure' : item.status,
        structureDependencyId: ids.structure
      });
    }
    idsByOriginal.set(baseId, ids);
  }

  const stagedAlternatives = [];
  for (const group of alternativeGroups || []) {
    for (const stage of ['structure', 'movement']) {
      const proposalIds = group.proposalIds
        .map((id) => idsByOriginal.get(id)?.[stage])
        .filter(Boolean);
      if (proposalIds.length > 1) stagedAlternatives.push({
        id: `${group.id}__${stage}`,
        proposalIds
      });
    }
  }
  const groupByProposalId = new Map();
  stagedAlternatives.forEach((group) => group.proposalIds.forEach((id) => groupByProposalId.set(id, group.id)));
  staged.forEach((item) => { item.alternativeGroupId = groupByProposalId.get(item.proposal.id) || null; });
  return { proposals: staged, alternativeGroups: stagedAlternatives };
}
