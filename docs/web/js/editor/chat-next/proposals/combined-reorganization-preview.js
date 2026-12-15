const MAX_PROPOSAL_OPERATIONS = 100;
const MAX_SMALL_GROUP_OPERATIONS = 5;

function assemblyError(message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = 'REORGANIZATION_PROPOSAL_ASSEMBLY_FAILED';
  return error;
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

function stableHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(16);
}

export function canonicalizeStructurePlan(structurePlan) {
  if (!structurePlan || !Array.isArray(structurePlan.additions)) return structurePlan;
  const idMap = new Map();
  const additionsByTemporaryId = new Map(structurePlan.additions
    .filter((addition) => addition?.temporaryId).map((addition) => [addition.temporaryId, addition]));
  const canonicalIdFor = (temporaryId, visiting = new Set()) => {
    if (idMap.has(temporaryId)) return idMap.get(temporaryId);
    const addition = additionsByTemporaryId.get(temporaryId);
    if (!addition) return temporaryId;
    if (visiting.has(temporaryId)) throw assemblyError('新設クラスの親子関係に循環があります。');
    const nextVisiting = new Set(visiting).add(temporaryId);
    const parentId = additionsByTemporaryId.has(addition.parentId)
      ? canonicalIdFor(addition.parentId, nextVisiting) : addition.parentId;
    const canonicalId = String(temporaryId).startsWith('reorg:')
      ? temporaryId
      : `reorg:${stableHash(JSON.stringify([
        addition.classType || 'middle',
        String(addition.label || '').normalize('NFKC').trim().toLocaleLowerCase(),
        parentId || ''
      ]))}`;
    idMap.set(temporaryId, canonicalId);
    return canonicalId;
  };
  structurePlan.additions.forEach((addition) => canonicalIdFor(addition.temporaryId));
  const additions = structurePlan.additions.map((addition) => ({
    ...addition,
    temporaryId: idMap.get(addition.temporaryId) || addition.temporaryId,
    parentId: idMap.get(addition.parentId) || addition.parentId
  }));
  const categories = (structurePlan.categories || []).map((category) => ({
    ...category,
    ...(idMap.has(category.tempId) ? { tempId: idMap.get(category.tempId) } : {}),
    ...(idMap.has(category.parentId) ? { parentId: idMap.get(category.parentId) } : {}),
    ...(idMap.has(category.parentKey) ? { parentKey: idMap.get(category.parentKey) } : {})
  }));
  const moves = (structurePlan.moves || []).map((operation) => ({
    ...operation,
    ...(idMap.has(operation.destinationId) ? { destinationId: idMap.get(operation.destinationId) } : {})
  }));
  return { ...structurePlan, additions, categories, moves };
}

function addSourceDetails(group, item) {
  group.sourceItems.add(item);
  (item.proposal?.uncertainties || []).forEach((text) => group.uncertainties.add(text));
}

function newGroup(parentId) {
  return {
    parentId, additions: [], moves: [], sourceItems: new Set(),
    uncertainties: new Set(), reasons: new Set()
  };
}

function splitOperationsBySubclass(operations, structurePlan, maxOperations = MAX_PROPOSAL_OPERATIONS) {
  const balancedChunks = (items) => {
    const count = Math.ceil(items.length / maxOperations);
    const baseSize = Math.floor(items.length / count);
    const largerChunkCount = items.length % count;
    const chunks = [];
    let offset = 0;
    for (let index = 0; index < count; index += 1) {
      const size = baseSize + Number(index < largerChunkCount);
      chunks.push(items.slice(offset, offset + size));
      offset += size;
    }
    return chunks;
  };
  const categories = (structurePlan?.categories || [])
    .filter((item) => ['new_top', 'existing_top', 'new_middle', 'existing_middle'].includes(item.kind));
  const categoryIds = new Set(categories.map((item) => item.tempId || item.classId).filter(Boolean));
  for (const operation of operations) {
    if (operation.type !== 'addClass' || !operation.temporaryId || categoryIds.has(operation.temporaryId)) continue;
    categories.push({
      kind: operation.classType === 'top' ? 'new_top' : 'new_middle',
      tempId: operation.temporaryId,
      parentId: operation.parentId
    });
    categoryIds.add(operation.temporaryId);
  }
  const categoryById = new Map();
  const childrenByParent = new Map();
  for (const category of categories) {
    const id = category.tempId || category.classId;
    if (!id) continue;
    categoryById.set(id, category);
    const parentId = category.parentKey || category.parentId || '';
    if (!childrenByParent.has(parentId)) childrenByParent.set(parentId, []);
    childrenByParent.get(parentId).push(id);
  }
  if (!categoryById.size) return balancedChunks(operations);

  const operationsByCategory = new Map([...categoryById.keys()].map((id) => [id, []]));
  const unassigned = [];
  const deletions = [];
  for (const operation of operations) {
    if (operation.type === 'deleteClass') { deletions.push(operation); continue; }
    const id = operation.type === 'addClass' ? operation.temporaryId
      : operation.type === 'moveClass' ? operation.destinationId : null;
    if (id && operationsByCategory.has(id)) operationsByCategory.get(id).push(operation);
    else unassigned.push(operation);
  }

  const splitCategory = (id) => {
    const ownOperations = operationsByCategory.get(id) || [];
    const childIds = childrenByParent.get(id) || [];
    const ownParts = ownOperations.length <= maxOperations
      ? (ownOperations.length ? [ownOperations] : [])
      : balancedChunks(ownOperations);
    return [...ownParts, ...childIds.flatMap(splitCategory)];
  };
  const roots = categories.map((item) => item.tempId || item.classId).filter((id) => id
    && !categoryById.has(categoryById.get(id)?.parentKey || categoryById.get(id)?.parentId || ''));
  const categoryParts = roots.flatMap(splitCategory);
  const parts = [...categoryParts, ...(unassigned.length ? balancedChunks(unassigned) : [])];
  if (deletions.length) {
    if (parts.length && parts.at(-1).length + deletions.length <= maxOperations) parts.at(-1).push(...deletions);
    else parts.push(...balancedChunks(deletions));
  }
  return parts.length ? parts : balancedChunks(operations);
}

function structureCriteriaFor(addition, structurePlan) {
  const categories = structurePlan?.categories || [];
  const category = categories.find((item) => item.kind === 'new_middle'
    && (item.tempId === addition.temporaryId
      || (item.label === addition.label && item.parentId === addition.parentId)));
  return String(addition.description || category?.criteria || '').trim();
}

function approvedCriteria(group, additionsById, structurePlan) {
  return [...new Set(group.additions.map((operation) =>
    structureCriteriaFor(operation, structurePlan)).filter(Boolean))].join('\n\n');
}

function makePreview({ sourceBase, proposalId, parentId, parentLabel, operations, editableIds,
  availableIds, uncertainties, reasons, dependencyId, chunkIndex, chunkCount,
  structurePlanId, structurePlan }) {
  const additions = operations.filter((operation) => operation.type === 'addClass');
  const moves = operations.filter((operation) => operation.type === 'moveClass');
  const renames = operations.filter((operation) => operation.type === 'renameClass');
  const deletions = operations.filter((operation) => operation.type === 'deleteClass');
  const parentAddition = additions.find((operation) => operation.temporaryId === parentId);
  const label = parentAddition?.label || parentLabel || '分類先';
  const reason = moves.length
    ? [...reasons].join('\n\n') || '確定した構造案に沿って対象クラスを移動します。'
    : deletions.length && !additions.length && !renames.length
      ? '再編後に使わなくなった旧中間クラスを削除します。'
    : approvedCriteria({ additions }, new Map(), structurePlan)
      || '承認済みの分類基準に基づいてクラス構造を追加します。';
  const proposal = {
    ...sourceBase.proposal,
    id: proposalId,
    title: `${deletions.length && !moves.length && !additions.length && !renames.length ? '削除案' : moves.length ? '再編案' : '構造案'}（${label}）${chunkCount > 1 ? ` ${chunkIndex + 1}` : ''}`,
    summary: [
      additions.length ? `追加${additions.length}件` : '', moves.length ? `移動${moves.length}件` : '',
      renames.length ? `改名${renames.length}件` : '', deletions.length ? `削除${deletions.length}件` : ''
    ].filter(Boolean).join('・') + 'をまとめます。',
    reason,
    uncertainties: [...uncertainties],
    operations
  };
  return {
    ...sourceBase,
    proposal,
    operations,
    editableIds,
    availableIds,
    candidate: null,
    stage: 'combined',
    structurePlanId,
    structureDependencyId: dependencyId,
    structureGateIds: [],
    structureGateGroups: [],
    status: dependencyId ? 'waiting_structure' : 'pending',
    sourceProposalIds: [],
    parentGroupKey: String(parentId || ''),
    parentGroupChunkIndex: chunkIndex
  };
}

function bundleDependentProposals(proposals, bundleIdPrefix) {
  // Keep larger middle-class groups independently reviewable. Only combine
  // low-volume groups, and keep the resulting card within the normal operation
  // limit so a small change cannot pull a large reorganization into one preview.
  const smallGroups = proposals.filter((item) => !item.reorganizationCleanupDeletion
    && !item.structureDependencyId
    && !item.structureGateIds?.length
    && !item.choiceBundleRootId
    && (item.operations || item.proposal?.operations || []).length <= MAX_SMALL_GROUP_OPERATIONS);
  let combinedOperationCount = 0;
  const bundleMembers = [];
  for (const item of smallGroups) {
    const operationCount = (item.operations || item.proposal?.operations || []).length;
    if (combinedOperationCount + operationCount > MAX_PROPOSAL_OPERATIONS) continue;
    combinedOperationCount += operationCount;
    bundleMembers.push(item);
  }
  const root = bundleMembers[0];
  if (root) {
    // A low-volume summary card owns only the selected small groups. Larger
    // destination groups remain separate cards and can be applied on their own.
    const members = bundleMembers.slice(1);
    if (!members.length) return proposals;
    const bundleId = `${bundleIdPrefix}:${root.proposal.id}`;
    root.choiceBundleId = bundleId;
    root.choiceBundleMemberIds = members.map((item) => item.proposal.id);
    root.structureDependencyId = null;
    root.editableIds = [...new Set([root, ...members].flatMap((item) => item.editableIds || []))];
    root.availableIds = [...new Set([root, ...members].flatMap((item) => item.availableIds || []))];
    const policies = [root, ...members].map((item) => item.operationPolicy || {});
    const unionPolicyField = (field) => {
      const values = policies.flatMap((policy) => Array.isArray(policy[field]) ? policy[field] : []);
      return values.length ? [...new Set(values)] : undefined;
    };
    root.operationPolicy = {
      ...root.operationPolicy,
      ...(unionPolicyField('allowedTypes') ? { allowedTypes: unionPolicyField('allowedTypes') } : {}),
      ...(unionPolicyField('moveSourceTypes') ? { moveSourceTypes: unionPolicyField('moveSourceTypes') } : {}),
      ...(unionPolicyField('addClassTypes') ? { addClassTypes: unionPolicyField('addClassTypes') } : {}),
      allowDelete: policies.some((policy) => policy.allowDelete === true),
      requireAllDescendantsEditableForDelete: policies.every((policy) => policy.requireAllDescendantsEditableForDelete !== false),
      reparentDescendantsOnDelete: policies.some((policy) => policy.reparentDescendantsOnDelete === true)
    };
    root.proposal.title = `小規模な変更（${bundleMembers.length}グループ）`;
    const bundledOperations = bundleMembers.flatMap((item) => item.operations || item.proposal?.operations || []);
    root.proposal.summary = `追加${bundledOperations.filter((operation) => operation.type === 'addClass').length}件・移動${bundledOperations.filter((operation) => operation.type === 'moveClass').length}件を含む小規模な変更をまとめます。`;
    members.forEach((item, index) => {
      item.choiceBundleId = bundleId;
      item.choiceBundleRootId = root.proposal.id;
      item.proposal.title = `少件数グループ ${index + 2}/${members.length + 1}：${item.proposal.title}`;
      item.structureDependencyId = null;
      item.structureGateIds = [];
      item.structureGateGroups = [];
      item.status = 'pending';
    });
    root.status = 'pending';
  }
  return proposals;
}

function bundleReorganizationChunksByDestination(proposals, bundleIdPrefix) {
  const groups = new Map();
  for (const item of proposals.filter((entry) => !entry.reorganizationCleanupDeletion && !entry.structureGateIds?.length)) {
    const key = item.parentGroupKey || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const [destinationId, destinationProposals] of groups) {
    if (destinationProposals.length < 2) continue;
    const root = destinationProposals.find((item) => !item.structureDependencyId && !item.choiceBundleRootId);
    if (!root) throw assemblyError('移動先グループの連動カードを作成できません。');
    const members = destinationProposals.filter((item) => item !== root);
    const bundleId = `${bundleIdPrefix}:${destinationId || 'root'}:${root.proposal.id}`;
    root.choiceBundleId = bundleId;
    root.choiceBundleMemberIds = members.map((item) => item.proposal.id);
    root.editableIds = [...new Set([root, ...members].flatMap((item) => item.editableIds || []))];
    root.availableIds = [...new Set([root, ...members].flatMap((item) => item.availableIds || []))];
    root.proposal.summary = `${root.proposal.summary} この移動先の連動分割案${members.length}件もまとめて適用します。`;
    members.forEach((item, index) => {
      item.choiceBundleId = bundleId;
      item.choiceBundleRootId = root.proposal.id;
      item.proposal.title = `連動分割 ${index + 2}/${destinationProposals.length}：${item.proposal.title}`;
      item.structureDependencyId = null;
      item.structureGateIds = [];
      item.structureGateGroups = [];
      item.status = 'pending';
    });
    root.status = 'pending';
  }
  if (proposals.some((item) => item.structureDependencyId)) {
    throw assemblyError('親子の変更案を一括適用カードにまとめられませんでした。');
  }
  return proposals;
}

/** Group each middle class with its moves, then bundle any parent-dependent cards. */
function buildParentGroupedProposals(proposals, editor, structurePlanId, structurePlan = null) {
  structurePlan = canonicalizeStructurePlan(structurePlan);
  const items = Array.isArray(proposals) ? [...proposals] : [];
  if (!items.length && ((structurePlan?.additions || []).length || (structurePlan?.moves || []).length
    || (structurePlan?.cleanupDeletions || []).length)) {
    const state = editor.getState();
    const availableIds = [...new Set([
      ...(state.classes || []).map((item) => item.id),
      ...(structurePlan.targetIds || []),
      ...(structurePlan.additions || []).map((item) => item.parentId),
      ...(structurePlan.cleanupDeletions || [])
    ].filter(Boolean))];
    const fingerprint = JSON.stringify({ classes: state.classes || [], relations: state.relations || [] });
    items.push({
      proposal: { id: 'approved-structure', title: '承認済み構造案', summary: '承認済み構造案を適用します。', reason: '' },
      operations: [], editableIds: [...new Set([
        ...(structurePlan.targetIds || []),
        ...(structurePlan.moves || []).map((operation) => operation.classId),
        ...(structurePlan.cleanupMoves || []).map((operation) => operation.classId),
        ...(structurePlan.cleanupDeletions || [])
      ].filter(Boolean))], availableIds,
      operationPolicy: {
        allowedTypes: ['addClass', 'moveClass', ...(structurePlan.cleanupDeletions?.length ? ['deleteClass'] : [])],
        moveSourceTypes: ['top', 'middle', 'class'],
        allowDelete: Boolean(structurePlan.cleanupDeletions?.length), requireAllDescendantsEditableForDelete: true,
        reparentDescendantsOnDelete: Boolean(structurePlan.cleanupDeletions?.length), allowTargetRename: false
      },
      baseFingerprint: fingerprint, baseDataHash: structurePlan.sourceFingerprint || fingerprint,
      status: 'pending'
    });
  }
  if (!items.length) throw assemblyError('統合対象の変更案がありません。');
  if (items.some((item) => item.proposal?.questions?.length)) throw assemblyError('未回答の確認事項があるため変更案を統合できません。');
  const base = items[0];
  const state = editor.getState();
  const classes = state.classes || [];
  const additionsById = new Map();
  const approvedAdditionIds = new Set();
  const movesByClassId = new Map();
  const targetIds = new Set(structurePlan?.targetIds || []);
  const plannedStructureMoves = [
    ...(structurePlan?.moves || []).filter((operation) => !targetIds.has(operation?.classId)),
    ...(structurePlan?.cleanupMoves || [])
  ];
  const structureMoveByClassId = new Map();
  for (const operation of plannedStructureMoves) {
    if (!operation?.classId || !operation?.destinationId) continue;
    const previousDestinationId = structureMoveByClassId.get(operation.classId);
    if (previousDestinationId && previousDestinationId !== operation.destinationId) {
      throw assemblyError(`構造案内でクラス「${operation.classId}」に複数の移動先が指定されています。`);
    }
    structureMoveByClassId.set(operation.classId, operation.destinationId);
  }
  const sourceByOperationKey = new Map();
  const sourceByMoveClassId = new Map();

  for (const addition of structurePlan?.additions || []) {
    if (!addition?.temporaryId || !addition?.parentId) continue;
    const operation = {
      type: 'addClass', temporaryId: addition.temporaryId, label: addition.label,
      parentId: addition.parentId, classType: addition.classType || 'middle',
      ...(addition.description ? { description: addition.description } : {})
    };
    additionsById.set(operation.temporaryId, operation);
    approvedAdditionIds.add(operation.temporaryId);
  }

  for (const operation of plannedStructureMoves) {
    if (!operation?.classId || !operation?.destinationId) continue;
    movesByClassId.set(operation.classId, operation);
  }

  for (const item of items) {
    if (item.baseFingerprint !== base.baseFingerprint) throw assemblyError('変更案の作成時点が一致しないため統合できません。');
    for (const operation of item.operations || item.proposal?.operations || []) {
      const key = JSON.stringify(operation);
      sourceByOperationKey.set(key, item);
      if (operation.type === 'addClass') {
        if (!operation.temporaryId) throw assemblyError('新設クラスの一時IDがないため統合できません。');
        const previous = additionsById.get(operation.temporaryId);
        if (previous && (previous.label !== operation.label || previous.parentId !== operation.parentId
          || previous.classType !== operation.classType)) throw assemblyError('同じ一時IDに異なる新設クラスが割り当てられているため統合できません。');
        if (!approvedAdditionIds.has(operation.temporaryId)) additionsById.set(operation.temporaryId, operation);
      } else if (operation.type === 'moveClass') {
        if (!operation.classId || !operation.destinationId) throw assemblyError('移動元または移動先が不足しているため統合できません。');
        const previous = movesByClassId.get(operation.classId);
        if (previous && previous.destinationId !== operation.destinationId) {
          const error = assemblyError('同じクラスに複数の移動先が指定されているため統合できません。');
          error.diagnosticContext = {
            failureKind: 'conflicting_move_destinations',
            classId: operation.classId,
            existingDestinationId: previous.destinationId,
            proposedDestinationId: operation.destinationId,
            fixedStructureDestinationId: structureMoveByClassId.get(operation.classId) || null
          };
          error.repairContext = { editableIds: [operation.classId] };
          throw error;
        }
        if (!previous) {
          movesByClassId.set(operation.classId, operation);
          sourceByMoveClassId.set(operation.classId, item);
        }
      } else throw assemblyError('統合に対応していない操作が含まれています。');
    }
  }

  const parentByChild = new Map((state.relations || []).map(({ child, parent }) => [child, parent]));
  const reusedAdditionIds = new Map();
  const unresolvedAdditionIds = new Set(additionsById.keys());
  const scheduledCleanupIds = new Set(structurePlan?.cleanupDeletions || []);
  while (unresolvedAdditionIds.size) {
    let madeProgress = false;
    for (const temporaryId of [...unresolvedAdditionIds]) {
      const addition = additionsById.get(temporaryId);
      if (unresolvedAdditionIds.has(addition.parentId)) continue;
      const resolvedParentId = reusedAdditionIds.get(addition.parentId) || addition.parentId;
      const normalizedLabel = String(addition.label || '').normalize('NFKC').trim().toLocaleLowerCase();
      const duplicates = classes.filter((item) => item.type === addition.classType
        && String(item.label || '').normalize('NFKC').trim().toLocaleLowerCase() === normalizedLabel);
      const blockingDuplicates = duplicates.filter((item) =>
        addition.classType !== 'middle' || !scheduledCleanupIds.has(item.id));
      if (blockingDuplicates.length > 1) {
        throw assemblyError(`同名の既存クラス「${addition.label}」が複数あり、削除・再利用の対象を一意にできません。`);
      }
      if (blockingDuplicates.length) {
        const existing = blockingDuplicates[0];
        if (addition.classType !== 'middle') {
          throw assemblyError(`同名の既存「${existing.label}」があるため、新しい上位クラスを追加できません。`);
        }
        throw assemblyError(`新設中間クラス「${addition.label}」と同名の既存中間クラス（親: ${classes.find((item) => item.id === parentByChild.get(existing.id))?.label || '不明'}）は整理削除対象ではありません。既存クラスは直接選択されていないため再利用できず、同名のまま追加できません。`);
      }
      unresolvedAdditionIds.delete(temporaryId);
      madeProgress = true;
    }
    if (!madeProgress) throw assemblyError('既存中間クラスの再利用後に新設クラスの親を解決できません。');
  }
  const resolveReusedId = (id) => {
    let current = id;
    const visited = new Set();
    while (reusedAdditionIds.has(current)) {
      if (visited.has(current)) throw assemblyError('既存中間クラスの再利用関係に循環があります。');
      visited.add(current);
      current = reusedAdditionIds.get(current);
    }
    return current;
  };
  for (const addition of additionsById.values()) addition.parentId = resolveReusedId(addition.parentId);
  const remappedMoves = new Map();
  for (const move of movesByClassId.values()) {
    move.destinationId = resolveReusedId(move.destinationId);
    const previous = remappedMoves.get(move.classId);
    if (previous && previous.destinationId !== move.destinationId) {
      throw assemblyError('既存クラスの再利用後、同じクラスに複数の移動先が指定されました。');
    }
    if (!previous) remappedMoves.set(move.classId, move);
  }
  movesByClassId.clear();
  remappedMoves.forEach((move, id) => movesByClassId.set(id, move));

  const validAdditionIds = new Set(additionsById.keys());
  for (const move of movesByClassId.values()) {
    let current = move.destinationId;
    const visiting = new Set();
    while (additionsById.has(current)) {
      if (visiting.has(current)) throw assemblyError('新設クラスの親子関係に循環があります。');
      visiting.add(current);
      current = additionsById.get(current).parentId || '';
    }
    if (String(current).startsWith('reorg:')) throw assemblyError('移動先の親クラスが変更案内で解決できません。');
  }
  for (const temporaryId of additionsById.keys()) {
    let current = temporaryId;
    const visiting = new Set();
    while (additionsById.has(current)) {
      if (visiting.has(current)) throw assemblyError('新設クラスの親子関係に循環があります。');
      visiting.add(current);
      current = additionsById.get(current).parentId || '';
    }
    if (String(current).startsWith('reorg:')) throw assemblyError('新設クラスの親クラスが変更案内で解決できません。');
  }

  const groups = new Map();
  const classById = new Map(classes.map((item) => [item.id, item]));
  const rootNewCategoryId = (id) => {
    let current = id;
    const visited = new Set();
    while (current && additionsById.has(current) && !visited.has(current)) {
      visited.add(current);
      const parentId = additionsById.get(current).parentId;
      if (!additionsById.has(parentId)) return current;
      current = parentId;
    }
    return id;
  };
  const sourceMiddleFor = (id) => {
    let current = classById.get(id);
    const visited = new Set();
    while (current && !visited.has(current.id)) {
      if (current.type === 'middle') return current.id;
      visited.add(current.id);
      current = parentByChild.has(current.id) ? classById.get(parentByChild.get(current.id)) : null;
    }
    return null;
  };
  const sourceMiddlesByNewDestination = new Map();
  const groupParent = new Map();
  const groupRoot = (id) => {
    if (!id) return null;
    if (!groupParent.has(id)) groupParent.set(id, id);
    let root = id;
    while (groupParent.get(root) !== root) root = groupParent.get(root);
    let current = id;
    while (groupParent.get(current) !== current) {
      const next = groupParent.get(current);
      groupParent.set(current, root);
      current = next;
    }
    return root;
  };
  const joinGroups = (left, right) => {
    if (!left || !right) return;
    const leftRoot = groupRoot(left);
    const rightRoot = groupRoot(right);
    if (leftRoot !== rightRoot) groupParent.set(rightRoot, leftRoot);
  };
  for (const move of movesByClassId.values()) {
    const sourceMiddleId = sourceMiddleFor(move.classId);
    if (sourceMiddleId && additionsById.has(move.destinationId)) {
      if (!sourceMiddlesByNewDestination.has(move.destinationId)) sourceMiddlesByNewDestination.set(move.destinationId, new Set());
      sourceMiddlesByNewDestination.get(move.destinationId).add(sourceMiddleId);
    }
  }
  let propagatedSources = true;
  while (propagatedSources) {
    propagatedSources = false;
    for (const [destinationId, sourceIds] of [...sourceMiddlesByNewDestination]) {
      let parentId = additionsById.get(destinationId)?.parentId;
      const visited = new Set([destinationId]);
      while (parentId && additionsById.has(parentId) && !visited.has(parentId)) {
        visited.add(parentId);
        if (!sourceMiddlesByNewDestination.has(parentId)) sourceMiddlesByNewDestination.set(parentId, new Set());
        const parentSources = sourceMiddlesByNewDestination.get(parentId);
        for (const sourceId of sourceIds) {
          if (!parentSources.has(sourceId)) {
            parentSources.add(sourceId);
            propagatedSources = true;
          }
        }
        parentId = additionsById.get(parentId)?.parentId;
      }
    }
  }
  sourceMiddlesByNewDestination.forEach((sourceIds) => {
    const [first, ...remaining] = [...sourceIds];
    remaining.forEach((id) => joinGroups(first, id));
  });
  const groupForSourceMiddle = (id) => groupRoot(id) || id;
  const ensureGroup = (parentId, groupKey = parentId) => {
    const key = groupKey || parentId || '';
    if (!groups.has(key)) groups.set(key, {
      ...newGroup(parentId), groupKey: key, preOperations: [], deletions: [], editableIds: new Set(), isCleanupDeletion: false
    });
    return groups.get(key);
  };
  for (const id of validAdditionIds) {
    const operation = additionsById.get(id);
    const sourceIds = sourceMiddlesByNewDestination.get(id);
    const rootCategoryId = rootNewCategoryId(id);
    const groupKey = (sourceIds?.size ? groupForSourceMiddle(sourceIds.values().next().value) : null)
      || groupForSourceMiddle(sourceMiddleFor(operation.parentId)) || rootCategoryId;
    const group = ensureGroup(rootCategoryId, groupKey);
    group.additions.push(operation);
    const source = sourceByOperationKey.get(JSON.stringify(operation));
    if (source) addSourceDetails(group, source);
  }
  for (const move of movesByClassId.values()) {
    const destinationRoot = additionsById.has(move.destinationId)
      ? rootNewCategoryId(move.destinationId) : move.destinationId;
    const group = ensureGroup(destinationRoot, groupForSourceMiddle(sourceMiddleFor(move.classId)) || destinationRoot);
    group.moves.push(move);
    const source = sourceByMoveClassId.get(move.classId) || sourceByOperationKey.get(JSON.stringify(move));
    if (source) addSourceDetails(group, source);
    const sourceReason = source?.proposal?.reason;
    if (sourceReason && sourceReason !== '理由は判定後に作成します。') group.reasons.add(sourceReason);
  }
  const reusedClassIds = new Set(reusedAdditionIds.values());
  const oldClassDeletions = [];
  const cleanupEditableIds = [];
  const currentChildrenByParent = new Map();
  for (const { child, parent } of state.relations || []) {
    if (!currentChildrenByParent.has(parent)) currentChildrenByParent.set(parent, []);
    currentChildrenByParent.get(parent).push(child);
  }
  const reusedStructureIds = new Set([
    ...reusedClassIds,
    ...(structurePlan?.categories || []).filter((item) => item.kind === 'existing_middle')
      .map((item) => item.classId).filter(Boolean)
  ]);
  for (const classId of structurePlan?.cleanupDeletions || []) {
    if (reusedStructureIds.has(classId) || movesByClassId.has(classId)
      || classById.get(classId)?.type !== 'middle') continue;
    const remainingChildren = (currentChildrenByParent.get(classId) || []).filter((childId) => {
      const move = movesByClassId.get(childId);
      return !move || move.destinationId === classId;
    });
    if (remainingChildren.length) continue;
    oldClassDeletions.push({ type: 'deleteClass', classId });
    cleanupEditableIds.push(classId);
  }
  if (oldClassDeletions.length) {
    const cleanupGroup = ensureGroup('', 'cleanup-deletions');
    cleanupGroup.deletions.push(...oldClassDeletions);
    cleanupGroup.isCleanupDeletion = true;
  }

  const groupByParent = groups;
  for (const group of groupByParent.values()) {
    group.additions = uniqueOperations(group.additions);
    group.moves = uniqueOperations(group.moves);
    group.preOperations = uniqueOperations(group.preOperations || []);
    group.deletions = uniqueOperations(group.deletions || []);
  }

  const depthOfAddition = (id) => {
    let depth = 0;
    let current = id;
    const visited = new Set();
    while (current && additionsById.has(current)) {
      if (visited.has(current)) return Number.MAX_SAFE_INTEGER;
      visited.add(current);
      depth += 1;
      current = additionsById.get(current).parentId || '';
    }
    return depth;
  };
  const validationOperations = uniqueOperations([
    ...[...validAdditionIds].map((id) => additionsById.get(id))
      .sort((left, right) => depthOfAddition(left.temporaryId) - depthOfAddition(right.temporaryId)
        || left.temporaryId.localeCompare(right.temporaryId)),
    ...movesByClassId.values(),
    ...oldClassDeletions
  ]);
  const hasAuthoritativeStructurePlan = Array.isArray(structurePlan?.additions);
  const unapprovedAdditionIds = hasAuthoritativeStructurePlan
    ? [...validAdditionIds].filter((id) => !approvedAdditionIds.has(id)) : [];
  if (unapprovedAdditionIds.length) throw assemblyError('固定済み構造案に含まれていない新設クラスがあるため統合できません。');
  const approvedAdditionTypes = [...new Set([...validAdditionIds]
    .map((id) => additionsById.get(id)?.classType).filter(Boolean))];
  const moveSourceTypes = [...new Set([
    ...(base.operationPolicy?.moveSourceTypes || []),
    ...[...movesByClassId.keys(), ...oldClassDeletions.map((operation) => operation.classId)]
      .map((id) => classes.find((item) => item.id === id)?.type).filter(Boolean)
  ])];
  const validationPolicy = {
    ...(base.operationPolicy || {}),
    allowedTypes: [...new Set([
      ...(base.operationPolicy?.allowedTypes || []),
      ...(movesByClassId.size ? ['moveClass'] : []),
      ...(validAdditionIds.size ? ['addClass'] : []),
      ...(oldClassDeletions.length ? ['deleteClass'] : [])
    ])],
    ...(oldClassDeletions.length ? { allowDelete: true,
      requireAllDescendantsEditableForDelete: true, reparentDescendantsOnDelete: true } : {}),
    ...(moveSourceTypes.length ? { moveSourceTypes } : {}),
    ...(approvedAdditionTypes.length ? { addClassTypes: approvedAdditionTypes } : {})
  };
  const validationEditableIds = [...new Set([
    ...movesByClassId.keys(), ...oldClassDeletions.map((operation) => operation.classId), ...cleanupEditableIds
  ])];
  const validationAvailableIds = new Set(items.flatMap((item) => item.availableIds || []));
  cleanupEditableIds.forEach((id) => validationAvailableIds.add(id));
  validationOperations.forEach((operation) => {
    for (const id of [operation.classId, operation.destinationId, operation.parentId, operation.temporaryId]) {
      if (id) validationAvailableIds.add(id);
    }
  });
  try {
    editor.applyOperations(validationOperations, base.baseFingerprint, validationEditableIds,
      [...validationAvailableIds], validationPolicy);
  } catch (error) {
    throw assemblyError('統合した変更案の事前検証に失敗しました。', error);
  }

  const plannedClassOrder = new Map();
  for (const [index, category] of (structurePlan?.categories || []).entries()) {
    const id = category.tempId || category.classId;
    if (id && !plannedClassOrder.has(id)) plannedClassOrder.set(id, index);
  }
  const existingClassOrder = new Map(classes.map((item, index) => [item.id, index]));
  const groupOrder = (group) => {
    const rootId = rootNewCategoryId(group.parentId);
    return plannedClassOrder.get(rootId)
      ?? plannedClassOrder.get(group.parentId)
      ?? existingClassOrder.get(group.groupKey)
      ?? existingClassOrder.get(group.parentId)
      ?? Number.MAX_SAFE_INTEGER;
  };
  const orderedGroups = [...groupByParent.values()].sort((left, right) => {
    if (left.isCleanupDeletion !== right.isCleanupDeletion) return left.isCleanupDeletion ? 1 : -1;
    const leftDepth = depthOf(left.parentId);
    const rightDepth = depthOf(right.parentId);
    return leftDepth - rightDepth || groupOrder(left) - groupOrder(right)
      || String(left.parentLabel || left.groupKey || left.parentId).localeCompare(
        String(right.parentLabel || right.groupKey || right.parentId), 'ja');
  });
  function depthOf(id) {
    let depth = 0;
    let current = id;
    const visited = new Set();
    while (current && additionsById.has(current)) {
      if (visited.has(current)) return Number.MAX_SAFE_INTEGER;
      visited.add(current);
      depth += 1;
      current = additionsById.get(current).parentId || '';
    }
    return depth;
  }

  const proposalIdByAdditionId = new Map();
  const result = [];
  for (const [groupIndex, group] of orderedGroups.entries()) {
    if (!group.preOperations.length && !group.additions.length && !group.moves.length && !group.deletions.length) continue;
    const parentAddition = group.additions.find((operation) => operation.temporaryId === group.parentId);
    const parentDependency = parentAddition && additionsById.has(parentAddition.parentId)
      ? proposalIdByAdditionId.get(parentAddition.parentId) || null : null;
    if (parentAddition && additionsById.has(parentAddition.parentId) && !parentDependency) {
      throw assemblyError('新設クラスの親にあたる提案を特定できません。');
    }
    const sourceItems = [...group.sourceItems];
    const sourceBase = sourceItems[0] || base;
    const parentFirstAdditions = [...group.additions].sort((left, right) =>
      depthOfAddition(left.temporaryId) - depthOfAddition(right.temporaryId)
        || left.temporaryId.localeCompare(right.temporaryId));
    const orderedOperations = [...group.preOperations, ...parentFirstAdditions, ...group.moves, ...group.deletions];
    const chunks = splitOperationsBySubclass(orderedOperations, structurePlan);
    const chunkCount = chunks.length;
    let previousId = null;
    for (const [chunkIndex, rawOperations] of chunks.entries()) {
      const operations = uniqueOperations(rawOperations);
      if (!operations.length) continue;
      const editableIds = [...new Set([
        ...operations.filter((operation) => ['moveClass', 'renameClass', 'deleteClass'].includes(operation.type))
          .map((operation) => operation.classId),
        ...group.editableIds
      ])];
      const availableIds = new Set(sourceItems.flatMap((item) => item.availableIds || []));
      if (group.deletions.length) cleanupEditableIds.forEach((id) => availableIds.add(id));
      for (const operation of operations) {
        for (const id of [operation.classId, operation.destinationId, operation.parentId, operation.temporaryId]) {
          if (id) availableIds.add(id);
        }
      }
      const proposalId = `hierarchy_reorganization_${structurePlanId || 'combined'}_parent_${groupIndex + 1}_${chunkIndex + 1}`;
      const dependencyId = chunkIndex > 0 ? previousId : parentDependency;
      const parentLabel = group.isCleanupDeletion ? '旧構造の削除'
        : classes.find((item) => item.id === group.groupKey)?.label
        || classes.find((item) => item.id === group.parentId)?.label
        || additionsById.get(group.parentId)?.label || '';
      const preview = makePreview({
        sourceBase, proposalId, parentId: group.parentId, parentLabel, operations, editableIds,
        availableIds: [...availableIds], uncertainties: group.uncertainties, reasons: group.reasons,
        dependencyId, chunkIndex, chunkCount, structurePlanId, structurePlan
      });
      preview.operationPolicy = validationPolicy;
      preview.sourceProposalIds = sourceItems.map((item) => item.proposal?.id).filter(Boolean);
      preview.parentGroupKey = String(group.groupKey || group.parentId || '');
      preview.parentGroupChunkIndex = chunkIndex;
      if (group.isCleanupDeletion) preview.reorganizationCleanupDeletion = true;
      result.push(preview);
      operations.filter((operation) => operation.type === 'addClass').forEach((operation) => {
        proposalIdByAdditionId.set(operation.temporaryId, proposalId);
      });
      previousId = proposalId;
    }
  }
  return result;
}

function gateCleanupPreviews(proposals, alternativeGroups = []) {
  const deletionPreviews = proposals.filter((item) => item.reorganizationCleanupDeletion);
  const alternativeIds = new Set(alternativeGroups.flatMap((group) => group.proposalIds || []));
  const alternativeBundleMemberIds = new Set(proposals
    .filter((item) => alternativeIds.has(item.choiceBundleRootId))
    .map((item) => item.proposal.id));
  const priorPreviewIds = proposals.filter((item) => !item.reorganizationCleanupDeletion
    && !alternativeIds.has(item.proposal.id)
    && !alternativeBundleMemberIds.has(item.proposal.id)).map((item) => item.proposal.id);
  const priorAlternativeGroups = alternativeGroups
    .map((group) => (group.proposalIds || []).filter((id) => proposals.some((item) => item.proposal.id === id)))
    .filter((ids) => ids.length > 1);
  for (const item of deletionPreviews) {
    item.structureGateIds = [...priorPreviewIds];
    item.structureGateGroups = priorAlternativeGroups.map((ids) => [...ids]);
    item.status = priorPreviewIds.length || priorAlternativeGroups.length ? 'waiting_structure' : 'pending';
  }
  return proposals;
}

function appendAlternativeSafeCleanupPreviews(proposals, alternativeGroups, editor, structurePlanId, structurePlan) {
  const state = editor.getState();
  const classesById = new Map((state.classes || []).map((item) => [item.id, item]));
  const childrenByParent = new Map();
  for (const { child, parent } of state.relations || []) {
    if (!childrenByParent.has(parent)) childrenByParent.set(parent, []);
    childrenByParent.get(parent).push(child);
  }
  const reusedIds = new Set((structurePlan?.categories || [])
    .filter((item) => item.kind === 'existing_middle').map((item) => item.classId).filter(Boolean));
  const alternativeRootIds = new Set((alternativeGroups || []).flatMap((group) => group.proposalIds || []));
  const operationsForRoot = (rootId) => proposals
    .filter((item) => item.proposal?.id === rootId || item.choiceBundleRootId === rootId)
    .flatMap((item) => item.operations || item.proposal?.operations || []);
  const independentItems = proposals.filter((item) => !alternativeRootIds.has(item.proposal?.id)
    && !alternativeRootIds.has(item.choiceBundleRootId));
  const independentMoves = new Map();
  for (const operation of [
    ...(structurePlan?.moves || []), ...(structurePlan?.cleanupMoves || []),
    ...independentItems.flatMap((item) => item.operations || item.proposal?.operations || [])
  ]) {
    if (operation.type === 'moveClass') independentMoves.set(operation.classId, operation.destinationId);
  }
  const movesEveryChoice = (classId, oldParentId) => {
    if (independentMoves.has(classId)) return independentMoves.get(classId) !== oldParentId;
    return (alternativeGroups || []).some((group) => {
      const choices = (group.proposalIds || []).map((rootId) => operationsForRoot(rootId)
        .some((operation) => operation.type === 'moveClass'
          && operation.classId === classId && operation.destinationId !== oldParentId));
      return choices.length > 0 && choices.every(Boolean);
    });
  };
  const deletionIds = [...new Set(structurePlan?.cleanupDeletions || [])].filter((id) => {
    if (reusedIds.has(id) || classesById.get(id)?.type !== 'middle') return false;
    if (independentMoves.has(id) || (alternativeGroups || []).some((group) =>
      (group.proposalIds || []).some((rootId) => operationsForRoot(rootId)
        .some((operation) => operation.type === 'moveClass' && operation.classId === id)))) return false;
    return (childrenByParent.get(id) || []).every((childId) => movesEveryChoice(childId, id));
  });
  if (!deletionIds.length) return proposals;
  const source = proposals[0];
  const availableIds = [...new Set([
    ...proposals.flatMap((item) => item.availableIds || []), ...deletionIds
  ])];
  const chunks = [];
  for (let offset = 0; offset < deletionIds.length; offset += MAX_PROPOSAL_OPERATIONS) {
    chunks.push(deletionIds.slice(offset, offset + MAX_PROPOSAL_OPERATIONS));
  }
  chunks.forEach((ids, index) => {
    const operations = ids.map((classId) => ({ type: 'deleteClass', classId }));
    const proposal = {
      id: `reorganization_cleanup_${structurePlanId || 'combined'}_${index + 1}`,
      title: `削除案（旧構造）${chunks.length > 1 ? ` ${index + 1}` : ''}`,
      summary: `旧中間クラス${ids.length}件を削除します。`,
      reason: '他の変更案で配下クラスを移動した後に、再利用しない旧構造を削除します。',
      uncertainties: [], questions: [], operations
    };
    proposals.push({
      ...source, proposal, operations, editableIds: ids, availableIds,
      operationPolicy: {
        allowedTypes: ['deleteClass'], moveSourceTypes: ['middle'], allowDelete: true,
        requireAllDescendantsEditableForDelete: true, reparentDescendantsOnDelete: false,
        allowTargetRename: false
      },
      candidate: null, stage: 'combined', structurePlanId,
      structureDependencyId: null, structureGateIds: [], structureGateGroups: [],
      alternativeGroupId: null, choiceBundleId: null, choiceBundleRootId: null, choiceBundleMemberIds: [],
      status: 'waiting_structure', reorganizationCleanupDeletion: true,
      sourceProposalIds: [], parentGroupKey: 'cleanup-deletions', parentGroupChunkIndex: index
    });
  });
  return proposals;
}

function assertNoUnremovedMiddleLabelCollisions(proposals, editor) {
  const classes = editor.getState().classes || [];
  const scheduledDeletions = new Set((proposals || []).flatMap((item) =>
    (item.operations || item.proposal?.operations || [])
      .filter((operation) => operation.type === 'deleteClass')
      .map((operation) => operation.classId)));
  const additions = (proposals || []).flatMap((item) =>
    (item.operations || item.proposal?.operations || []).filter((operation) =>
      operation.type === 'addClass' && operation.classType === 'middle'));
  for (const addition of additions) {
    const normalizedLabel = String(addition.label || '').normalize('NFKC').trim().toLocaleLowerCase();
    const remaining = classes.filter((item) => item.type === 'middle'
      && String(item.label || '').normalize('NFKC').trim().toLocaleLowerCase() === normalizedLabel
      && !scheduledDeletions.has(item.id));
    if (remaining.length) {
      const names = remaining.map((item) => item.label).join('、');
      throw assemblyError(`新設中間クラス「${addition.label}」と同名の既存中間クラス「${names}」を今回の変更案で削除できないため、同名追加を停止しました。配下の移動案と削除条件を確認してください。`);
    }
  }
}

function gateMovesForPendingDestinations(proposals, alternativeGroups = []) {
  const proposalById = new Map(proposals.map((item) => [item.proposal?.id, item]));
  const rootIdFor = (item) => item.choiceBundleRootId || item.proposal?.id;
  const additionRootByTemporaryId = new Map();
  for (const item of proposals) {
    const rootId = rootIdFor(item);
    for (const operation of item.operations || item.proposal?.operations || []) {
      if (operation.type === 'addClass' && operation.temporaryId) {
        additionRootByTemporaryId.set(operation.temporaryId, rootId);
      }
    }
  }
  const alternativeGroupByProposalId = new Map();
  for (const group of alternativeGroups) {
    for (const id of group.proposalIds || []) alternativeGroupByProposalId.set(id, group.proposalIds);
  }
  for (const root of proposals.filter((item) => !item.choiceBundleRootId)) {
    const rootId = root.proposal?.id;
    const bundleIds = new Set([rootId, ...(root.choiceBundleMemberIds || [])]);
    const dependencies = new Set([
      ...(root.structureDependencyId ? [root.structureDependencyId] : []),
      ...(root.structureGateIds || [])
    ].filter((id) => id && id !== rootId));
    const exactClassDependencies = new Set();
    const dependencyGroups = [...(root.structureGateGroups || [])].map((ids) => [...ids]);
    for (const item of proposals) {
      if (!bundleIds.has(item.proposal?.id)) continue;
      for (const operation of item.operations || item.proposal?.operations || []) {
        // Treat temporary class IDs as ontology nodes and derive dependencies
        // from every operation's class references, independent of operation kind.
        const referencedIds = operation.type === 'addClass' ? [operation.parentId]
          : operation.type === 'moveClass' ? [operation.classId, operation.destinationId]
            : operation.type === 'moveChildren' ? [operation.from, operation.to]
              : ['renameClass', 'promoteClass', 'deleteClass'].includes(operation.type) ? [operation.classId] : [];
        for (const referencedId of referencedIds) {
          const dependencyRootId = additionRootByTemporaryId.get(referencedId);
          if (dependencyRootId && !bundleIds.has(dependencyRootId) && dependencyRootId !== rootId) {
            dependencies.add(dependencyRootId);
            exactClassDependencies.add(dependencyRootId);
          }
        }
      }
    }
    for (const dependencyId of [...dependencies]) {
      // A reference to a specific temporary class can only be satisfied by
      // the proposal that creates that exact ontology node.
      if (exactClassDependencies.has(dependencyId)) continue;
      const alternativeIds = alternativeGroupByProposalId.get(dependencyId);
      if (!alternativeIds) continue;
      alternativeIds.forEach((id) => dependencies.delete(id));
      if (!dependencyGroups.some((ids) => ids.length === alternativeIds.length
        && ids.every((id) => alternativeIds.includes(id)))) dependencyGroups.push([...alternativeIds]);
    }
    if (!dependencies.size && !dependencyGroups.length) continue;
    root.structureDependencyId = dependencies.size === 1 && !dependencyGroups.length
      ? [...dependencies][0] : null;
    root.structureGateIds = root.structureDependencyId ? [] : [...dependencies];
    root.structureGateGroups = dependencyGroups;
    root.status = 'waiting_structure';
    for (const memberId of root.choiceBundleMemberIds || []) {
      const member = proposalById.get(memberId);
      if (member) member.status = 'waiting_structure';
    }
  }
  return proposals;
}

export function createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId, structurePlan = null) {
  const items = Array.isArray(proposals) ? proposals : [];
  const alternatives = Array.isArray(alternativeGroups) ? alternativeGroups : [];
  if (!items.length && !(structurePlan?.additions || []).length && !(structurePlan?.moves || []).length
    && !(structurePlan?.cleanupDeletions || []).length) {
    const empty = [];
    empty.alternativeGroups = [];
    return empty;
  }
  if (!alternatives.length) {
    const grouped = buildParentGroupedProposals(items, editor, structurePlanId, structurePlan);
    const bundled = structurePlan?.structureApplied
      ? bundleReorganizationChunksByDestination(grouped, `reorganization:${structurePlanId || 'combined'}`)
      : structurePlan ? grouped
      : bundleDependentProposals(grouped, `reorganization:${structurePlanId || 'combined'}`);
    const finalized = gateCleanupPreviews(gateMovesForPendingDestinations(bundled));
    assertNoUnremovedMiddleLabelCollisions(finalized, editor);
    return finalized;
  }
  const itemById = new Map(items.map((item) => [item.proposal?.id, item]));
  const alternativeSourceIds = new Set(alternatives.flatMap((group) => group.proposalIds || []));
  const output = [];
  const outputAlternativeGroups = [];

  const independentItems = items.filter((item) => !alternativeSourceIds.has(item.proposal?.id));
  const structurePlanWithoutCleanup = structurePlan
    ? { ...structurePlan, cleanupDeletions: [] } : null;
  if (independentItems.length) {
    const independentGrouped = buildParentGroupedProposals(independentItems, editor, structurePlanId, structurePlanWithoutCleanup);
    const independent = structurePlan?.structureApplied
      ? bundleReorganizationChunksByDestination(independentGrouped, `reorganization:${structurePlanId || 'combined'}`)
      : structurePlan ? independentGrouped
      : bundleDependentProposals(independentGrouped, `reorganization:${structurePlanId || 'combined'}`);
    output.push(...independent);
  }

  for (const [alternativeIndex, alternative] of alternatives.entries()) {
    const choiceRoots = [];
    const choices = Array.isArray(alternative.choices) && alternative.choices.length
      ? alternative.choices
      : (alternative.proposalIds || []).map((id) => ({ id, proposalIds: [id] }));
    for (const [choiceIndex, choice] of choices.entries()) {
      const sources = (choice.proposalIds || []).map((id) => itemById.get(id)).filter(Boolean);
      if (!sources.length) throw assemblyError('代替案の構成要素を特定できません。');
      if (sources.some((item) => item.baseFingerprint !== sources[0].baseFingerprint)) {
        throw assemblyError('代替案を構成する提案の基準データが一致しません。');
      }
      const source = sources.length === 1 ? sources[0] : {
        ...sources[0],
        proposal: {
          ...sources[0].proposal,
          id: `choice_${alternative.id || alternativeIndex}_${choice.id || choiceIndex}`,
          title: sources[0].proposal?.title || `代替案 ${choiceIndex + 1}`,
          reason: [...new Set(sources.map((item) => item.proposal?.reason).filter(Boolean))].join('\n\n'),
          uncertainties: [...new Set(sources.flatMap((item) => item.proposal?.uncertainties || []))],
          operations: uniqueOperations(sources.flatMap((item) => item.operations || item.proposal?.operations || []))
        },
        operations: uniqueOperations(sources.flatMap((item) => item.operations || item.proposal?.operations || [])),
        editableIds: [...new Set(sources.flatMap((item) => item.editableIds || []))],
        availableIds: [...new Set(sources.flatMap((item) => item.availableIds || []))]
      };
      const branch = buildParentGroupedProposals([source], editor, structurePlanId, structurePlanWithoutCleanup);
      if (!branch.length) throw assemblyError('代替案の統合結果が空でした。');
      const root = branch[0];
      if (branch.length > 1) {
        const memberIds = branch.slice(1).map((proposal) => proposal.proposal.id);
        root.choiceBundleMemberIds = memberIds;
        root.choiceBundleId = `${alternative.id || `alternative_${alternativeIndex + 1}`}:${choice.id || choiceIndex}`;
        root.proposal.title = `代替案：${root.proposal.title || source.proposal?.title || '再編案'}`;
        const allOperations = branch.flatMap((proposal) => proposal.proposal.operations || proposal.operations || []);
        const additionCount = allOperations.filter((operation) => operation.type === 'addClass').length;
        const moveCount = allOperations.filter((operation) => operation.type === 'moveClass').length;
        root.proposal.summary = `${additionCount ? `追加${additionCount}件` : ''}${additionCount && moveCount ? '・' : ''}`
          + `${moveCount ? `移動${moveCount}件` : ''}を連動する分割案${branch.length}件としてまとめて適用します。`;
        root.editableIds = [...new Set(branch.flatMap((proposal) => proposal.editableIds || []))];
        root.availableIds = [...new Set(branch.flatMap((proposal) => proposal.availableIds || []))];
        root.structureDependencyId = null;
        root.status = 'pending';
        branch.slice(1).forEach((member, index) => {
          member.choiceBundleId = root.choiceBundleId;
          member.choiceBundleRootId = root.proposal.id;
          member.proposal.title = `連動分割 ${index + 2}/${branch.length}：${member.proposal.title || '再編案'}`;
          member.status = 'pending';
        });
      }
      branch.forEach((proposal) => output.push(proposal));
      choiceRoots.push(root);
    }
    if (choiceRoots.length < 2) continue;
    const id = alternative.id || `alternative_${alternativeIndex + 1}`;
    choiceRoots.forEach((proposal) => { proposal.alternativeGroupId = id; });
    outputAlternativeGroups.push({ id, proposalIds: choiceRoots.map((proposal) => proposal.proposal.id) });
  }
  appendAlternativeSafeCleanupPreviews(output, outputAlternativeGroups, editor, structurePlanId, structurePlan);
  output.alternativeGroups = outputAlternativeGroups;
  const finalized = gateCleanupPreviews(gateMovesForPendingDestinations(output, outputAlternativeGroups), outputAlternativeGroups);
  assertNoUnremovedMiddleLabelCollisions(finalized, editor);
  finalized.alternativeGroups = outputAlternativeGroups;
  return finalized;
}

export function createCombinedReorganizationPreview(proposals, alternativeGroups, editor, structurePlanId, structurePlan = null) {
  const combined = createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId, structurePlan);
  return combined?.length === 1 ? combined[0] : null;
}
