const STRUCTURE_TYPES = new Set(['addClass', 'renameClass', 'deleteClass']);
const MOVEMENT_TYPES = new Set(['moveClass', 'promoteClass']);

export function stageDesignProposals(proposals, alternativeGroups, editor, structurePlanId, plannedStructureMoves = [], combineStructureAndMovement = false) {
  const plannedStructureMoveIds = new Set((plannedStructureMoves || []).map((operation) => operation.classId).filter(Boolean));
  const isStructureMove = (operation) => operation.type === 'moveClass'
    && plannedStructureMoveIds.has(operation.classId);
  const isStructureOperation = (operation) => STRUCTURE_TYPES.has(operation.type) || isStructureMove(operation);
  const isMovementOperation = (operation) => MOVEMENT_TYPES.has(operation.type) && !isStructureMove(operation);
  const staged = [];
  const idsByOriginal = new Map();
  const usedIds = new Set();
  const stagedStructureIds = new Set();
  const plannedTemporaryIds = new Map();
  const structureProposalByTemporaryId = new Map();
  const temporaryNameKeys = new Map();
  const additionsByTemporaryId = new Map();
  const uniqueId = (base) => {
    let id = base;
    let suffix = 2;
    while (usedIds.has(id)) id = `${base}_${suffix++}`;
    usedIds.add(id);
    return id;
  };

  const items = proposals || [];
  for (const item of items) {
    const sourceOperations = item.operations || item.proposal?.operations || [];
    for (const operation of sourceOperations) {
      if (operation.type !== 'addClass' || !operation.temporaryId) continue;
      const localKey = `${item.proposal.id}::${operation.temporaryId}`;
      const previousAddition = additionsByTemporaryId.get(operation.temporaryId);
      if (previousAddition) {
        const sameDefinition = previousAddition.operation.classType === operation.classType
          && String(previousAddition.operation.label || '').trim() === String(operation.label || '').trim()
          && previousAddition.operation.parentId === operation.parentId;
        if (!sameDefinition) {
          throw new Error(`再編案で新設クラスの仮ID「${operation.temporaryId}」が異なる内容に使われています。`);
        }
        previousAddition.items.push(item);
        plannedTemporaryIds.set(localKey, previousAddition.plannedId);
        plannedTemporaryIds.set(operation.temporaryId, previousAddition.plannedId);
        continue;
      }
      const nameKey = `${operation.classType}:${String(operation.label || '').trim()}`;
      if (temporaryNameKeys.has(nameKey)) {
        throw new Error(`再編案で同じ種類の「${operation.label}」が重複して追加されています。共通の追加先を1つにまとめて再提案してください。`);
      }
      temporaryNameKeys.set(nameKey, true);
      const plannedId = `${structurePlanId || 'structure'}:${localKey}`;
      additionsByTemporaryId.set(operation.temporaryId, { operation, item, items: [item], plannedId });
      plannedTemporaryIds.set(localKey, plannedId);
      plannedTemporaryIds.set(operation.temporaryId, plannedId);
      const structureProposalId = combineStructureAndMovement ? item.proposal.id
        : sourceOperations.some(isMovementOperation) ? `${item.proposal.id}__structure` : item.proposal.id;
      structureProposalByTemporaryId.set(plannedId, structureProposalId);
      structureProposalByTemporaryId.set(operation.temporaryId, structureProposalId);
    }
  }

  // Validate the approved structure additions as one parent-before-child
  // batch. Validating each proposal separately makes a newly added parent in
  // another proposal look unauthorized even though it is part of this plan.
  if (additionsByTemporaryId.size) {
    const pending = [...additionsByTemporaryId.values()];
    const orderedAdditions = [];
    const availableTemporaryIds = new Set();
    while (pending.length) {
      const readyIndex = pending.findIndex(({ operation, items: sourceItems }) => {
        if (operation.classType === 'top') return true;
        const parentId = operation.parentId;
        if (additionsByTemporaryId.has(parentId)) return availableTemporaryIds.has(parentId);
        if (!sourceItems.some((item) => (item.availableIds || []).includes(parentId)
          || (item.editableIds || []).includes(parentId))) {
          throw new Error('選択中または共有許可済みのクラスだけを追加先に指定できます。');
        }
        return true;
      });
      if (readyIndex < 0) throw new Error('承認済みの新設クラスの親子関係を解決できません。');
      const [{ operation }] = pending.splice(readyIndex, 1);
      orderedAdditions.push(operation);
      availableTemporaryIds.add(operation.temporaryId);
    }
    // The structure additions must share the same source snapshot.
    const sourceItems = [...new Set([...additionsByTemporaryId.values()].flatMap(({ items }) => items))];
    const baseFingerprints = new Set(sourceItems.map((item) => item.baseFingerprint));
    if (baseFingerprints.size !== 1 || !baseFingerprints.values().next().value) {
      throw new Error('新設クラスの検証対象データが一致しません。最新データで再編してください。');
    }
    const authorizedIds = new Set(sourceItems.flatMap((item) => [...(item.editableIds || []), ...(item.availableIds || [])]));
    for (const { operation, items: additionItems } of additionsByTemporaryId.values()) {
      if (!additionItems.some((item) => (item.operationPolicy?.allowedTypes || []).includes('addClass')
        && (!item.operationPolicy?.addClassTypes || item.operationPolicy.addClassTypes.includes(operation.classType)))) {
        throw new Error('この依頼では指定した種類のクラス追加が許可されていません。');
      }
    }
    editor.applyOperations(orderedAdditions, baseFingerprints.values().next().value,
      [...new Set(sourceItems.flatMap((item) => item.editableIds || []))], [...authorizedIds], {
        allowedTypes: ['addClass'],
        addClassTypes: [...new Set(orderedAdditions.map((operation) => operation.classType))]
      });
  }

  for (const item of items) {
    const { candidate: _candidate, ...proposalItem } = item;
    const sourceOperations = item.operations || item.proposal?.operations || [];
    const baseId = item.proposal.id;
    const temporaryIds = new Map(sourceOperations
      .filter((operation) => operation.type === 'addClass' && operation.temporaryId)
      .map((operation) => [operation.temporaryId, plannedTemporaryIds.get(`${baseId}::${operation.temporaryId}`)]));
    const operations = sourceOperations.map((operation) => {
      const next = { ...operation };
      for (const key of ['temporaryId', 'parentId', 'classId', 'destinationId']) {
        if (temporaryIds.has(next[key])) next[key] = temporaryIds.get(next[key]);
        else if (plannedTemporaryIds.has(next[key])) next[key] = plannedTemporaryIds.get(next[key]);
      }
      return next;
    });
    if (operations.some((operation) => !isStructureOperation(operation) && !isMovementOperation(operation))) {
      throw new Error('再編の段階適用で未対応の操作が含まれています。追加・改名・削除・移動以外の操作を分けて再提案してください。');
    }
    const structureOperations = operations.filter(isStructureOperation);
    const movementOperations = operations.filter(isMovementOperation);
    const ids = { structure: null, movement: null };

    if (combineStructureAndMovement) {
      const proposalId = uniqueId(baseId);
      const proposal = { ...item.proposal, id: proposalId, operations };
      staged.push({
        ...proposalItem,
        structurePlanId,
        reorganizationPairId: null,
        proposal,
        operations,
        stage: 'combined',
        status: item.status || 'pending'
      });
      ids.combined = proposalId;
      idsByOriginal.set(baseId, ids);
      continue;
    }

    if (structureOperations.length) {
      const addOperation = structureOperations.find((operation) => operation.type === 'addClass');
      const sourceTemporaryId = sourceOperations.find((operation) => operation.type === 'addClass')?.temporaryId;
      ids.structure = addOperation
        ? structureProposalByTemporaryId.get(plannedTemporaryIds.get(`${baseId}::${sourceTemporaryId}`))
        : uniqueId(movementOperations.length ? `${baseId}__structure` : baseId);
      if (addOperation && stagedStructureIds.has(ids.structure)) {
        structureOperations.splice(structureOperations.indexOf(addOperation), 1);
        if (!structureOperations.length) ids.structure = null;
      } else if (usedIds.has(ids.structure)) {
        throw new Error(`再編案で構造追加先「${addOperation?.label || ''}」が重複しています。共通の追加先を1つにまとめてください。`);
      }
      if (ids.structure) {
        usedIds.add(ids.structure);
        if (addOperation) stagedStructureIds.add(ids.structure);
      }
      if (structureOperations.length) {
        const proposal = {
          ...item.proposal,
          id: ids.structure,
          title: movementOperations.length ? `${item.proposal.title || '変更案'}（構造）` : item.proposal.title,
          summary: `構造変更 ${structureOperations.length}件`,
          operations: structureOperations
        };
        try {
          const perProposalValidation = structureOperations.filter((operation) =>
            operation.type !== 'addClass' && !isStructureMove(operation));
          if (perProposalValidation.length) {
            editor.applyOperations(perProposalValidation, item.baseFingerprint,
              item.editableIds, item.availableIds, item.operationPolicy);
          }
        } catch (error) {
          if (error?.diagnosticContext?.failureKind === 'add_parent_not_allowed') {
            const failedAddition = structureOperations.find((operation, index) =>
              operation.type === 'addClass' && operation.classType === 'middle'
              && !item.availableIds.includes(operation.parentId)
              && !structureOperations.slice(0, index).some((prior) =>
                prior.type === 'addClass' && prior.temporaryId === operation.parentId));
            if (failedAddition) error.repairContext = Object.freeze({
              proposalId: item.proposal.id,
              temporaryId: failedAddition.temporaryId,
              classLabel: failedAddition.label,
              parentId: failedAddition.parentId,
              availableIds: [...item.availableIds],
              editableIds: [...(item.editableIds || [])]
            });
          }
          if (structureOperations.some((operation) => operation.type === 'deleteClass')) {
            throw new Error(`削除を移動より先に適用できることを確認できませんでした。削除案を分けるか、子孫を含む許可範囲を見直してください。${error?.message ? ` ${error.message}` : ''}`);
          }
          throw error;
        }
        staged.push({
          ...proposalItem,
          structurePlanId,
          reorganizationPairId: movementOperations.length ? baseId : null,
          proposal,
          operations: structureOperations,
          stage: 'structure',
          status: 'pending',
          structureDependencyId: null
        });
      }
    }

    if (movementOperations.length) {
      ids.movement = uniqueId(structureOperations.length ? `${baseId}__movement` : baseId);
      const destinationTemporaryId = operations
        .filter(isMovementOperation)
        .map((operation) => operation.destinationId)
        .find((id) => structureProposalByTemporaryId.has(id));
      const dependencyId = ids.structure || (destinationTemporaryId
        ? structureProposalByTemporaryId.get(destinationTemporaryId)
        : null);
      const dependsOnStructure = Boolean(dependencyId);
      const proposal = {
        ...item.proposal,
        id: ids.movement,
        title: structureOperations.length ? `${item.proposal.title || '変更案'}（移動）` : item.proposal.title,
        summary: `移動操作 ${movementOperations.length}件${dependsOnStructure ? '。構造変更の適用後に再検証します。' : ''}`,
        operations: movementOperations
      };
      staged.push({
        ...proposalItem,
        structurePlanId,
        reorganizationPairId: structureOperations.length ? baseId : null,
        proposal,
        operations: movementOperations,
        stage: 'movement',
        status: dependsOnStructure ? 'waiting_structure' : item.status,
        structureDependencyId: dependencyId
      });
    }
    idsByOriginal.set(baseId, ids);
  }

  const stagedAlternatives = [];
  for (const group of alternativeGroups || []) {
    for (const stage of combineStructureAndMovement ? ['combined'] : ['structure', 'movement']) {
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
