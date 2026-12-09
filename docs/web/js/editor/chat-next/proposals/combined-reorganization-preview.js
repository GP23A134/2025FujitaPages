const MAX_PROPOSAL_OPERATIONS = 100;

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

function canonicalizeStructurePlan(structurePlan) {
  if (!structurePlan || !Array.isArray(structurePlan.additions)) return structurePlan;
  const idMap = new Map();
  const additions = structurePlan.additions.map((addition) => {
    const parentId = idMap.get(addition.parentId) || addition.parentId;
    const temporaryId = String(addition.temporaryId || '').startsWith('reorg:')
      ? addition.temporaryId
      : `reorg:${stableHash(JSON.stringify([
        addition.classType || 'middle',
        String(addition.label || '').normalize('NFKC').trim().toLocaleLowerCase(),
        parentId || ''
      ]))}`;
    idMap.set(addition.temporaryId, temporaryId);
    return { ...addition, temporaryId, parentId };
  });
  const categories = (structurePlan.categories || []).map((category) => ({
    ...category,
    ...(idMap.has(category.tempId) ? { tempId: idMap.get(category.tempId) } : {}),
    ...(idMap.has(category.parentId) ? { parentId: idMap.get(category.parentId) } : {})
  }));
  return { ...structurePlan, additions, categories };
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
    : approvedCriteria({ additions }, new Map(), structurePlan)
      || '承認済みの分類基準に基づいてクラス構造を追加します。';
  const proposal = {
    ...sourceBase.proposal,
    id: proposalId,
    title: `${moves.length ? '再編案' : '構造案'}（${label}）${chunkCount > 1 ? ` ${chunkIndex + 1}` : ''}`,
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
  for (const root of proposals.filter((item) => !item.structureDependencyId && !item.choiceBundleRootId)) {
    const members = [];
    const collect = (parentId) => {
      for (const item of proposals) {
        if (item.structureDependencyId !== parentId || members.includes(item)) continue;
        members.push(item);
        collect(item.proposal.id);
      }
    };
    collect(root.proposal.id);
    if (!members.length) continue;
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
    root.proposal.summary = `${root.proposal.summary} 連動する${members.length}件もまとめて確認・適用します。`;
    members.forEach((item, index) => {
      item.choiceBundleId = bundleId;
      item.choiceBundleRootId = root.proposal.id;
      item.proposal.title = `連動カード ${index + 2}/${members.length + 1}：${item.proposal.title}`;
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
  if (!items.length && (structurePlan?.additions || []).length) {
    const state = editor.getState();
    const availableIds = [...new Set([
      ...(state.classes || []).map((item) => item.id),
      ...(structurePlan.targetIds || []),
      ...(structurePlan.additions || []).map((item) => item.parentId)
    ].filter(Boolean))];
    const fingerprint = JSON.stringify({ classes: state.classes || [], relations: state.relations || [] });
    items.push({
      proposal: { id: 'approved-structure', title: '承認済み構造案', summary: '承認済み構造案を適用します。', reason: '' },
      operations: [], editableIds: structurePlan.targetIds || [], availableIds,
      operationPolicy: {
        allowedTypes: ['addClass', 'moveClass'], moveSourceTypes: ['top', 'middle', 'class'],
        allowDelete: false, requireAllDescendantsEditableForDelete: true,
        reparentDescendantsOnDelete: false, allowTargetRename: false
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
  const sourceByOperationKey = new Map();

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
        if (previous && previous.destinationId !== operation.destinationId) throw assemblyError('同じクラスに複数の移動先が指定されているため統合できません。');
        if (!previous) movesByClassId.set(operation.classId, operation);
      } else throw assemblyError('統合に対応していない操作が含まれています。');
    }
  }

  const parentByChild = new Map((state.relations || []).map(({ child, parent }) => [child, parent]));
  const replacementsByTemporaryId = new Map();
  const replacementDescendantsByClassId = new Map();
  const replacedClassIds = new Set();
  for (const [temporaryId, addition] of additionsById) {
    const normalizedLabel = String(addition.label || '').normalize('NFKC').trim().toLocaleLowerCase();
    const duplicates = classes.filter((item) => item.type === addition.classType
      && String(item.label || '').normalize('NFKC').trim().toLocaleLowerCase() === normalizedLabel);
    if (duplicates.length > 1) throw assemblyError(`同じ種類の「${addition.label}」が複数あるため、削除対象を特定できません。`);
    if (!duplicates.length) continue;
    const existing = duplicates[0];
    if (replacedClassIds.has(existing.id)) throw assemblyError(`既存「${existing.label}」を複数の新設クラスへ置き換える案は統合できません。`);
    replacedClassIds.add(existing.id);
    movesByClassId.delete(existing.id);
    const oldParentId = parentByChild.get(existing.id);
    if (!oldParentId || !classes.some((item) => item.id === oldParentId)) {
      throw assemblyError(`既存「${existing.label}」の親クラスを特定できないため、安全に置き換えられません。`);
    }
    let temporaryLabel = `__reorg_removed_${stableHash(`${existing.id}:${existing.label}`)}`;
    let suffix = 1;
    while (classes.some((item) => String(item.label || '').trim() === temporaryLabel)
      || [...additionsById.values()].some((item) => String(item.label || '').trim() === temporaryLabel)) {
      temporaryLabel = `__reorg_removed_${stableHash(`${existing.id}:${existing.label}`)}_${suffix++}`;
    }
    replacementsByTemporaryId.set(temporaryId, {
      existing,
      temporaryLabel,
      rename: { type: 'renameClass', classId: existing.id, label: temporaryLabel, internalReplacementRename: true },
      remove: { type: 'deleteClass', classId: existing.id }
    });
    const descendants = [];
    const queue = [...(state.relations || []).filter((relation) => relation.parent === existing.id).map((relation) => relation.child)];
    while (queue.length) {
      const id = queue.pop();
      descendants.push(id);
      queue.push(...(state.relations || []).filter((relation) => relation.parent === id).map((relation) => relation.child));
    }
    if (addition.parentId === existing.id || descendants.includes(addition.parentId)) {
      throw assemblyError(`新設「${addition.label}」の親が削除対象クラスの配下にあるため、置き換えできません。`);
    }
    replacementDescendantsByClassId.set(existing.id, descendants);
    // Reparent the old class's direct children so its whole descendant tree
    // follows the new class without flattening any nested middle classes.
    for (const relation of state.relations || []) {
      if (relation.parent !== existing.id) continue;
      const child = classes.find((item) => item.id === relation.child);
      if (!child || !['middle', 'class'].includes(child.type)) {
        throw assemblyError(`既存「${existing.label}」の配下を安全に新設クラスへ移せません。`);
      }
      movesByClassId.set(child.id, { type: 'moveClass', classId: child.id, destinationId: temporaryId });
    }
  }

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
  const ensureGroup = (parentId) => {
    const key = parentId || '';
    if (!groups.has(key)) groups.set(key, { ...newGroup(key), preOperations: [], deletions: [], editableIds: new Set() });
    return groups.get(key);
  };
  for (const id of validAdditionIds) {
    const operation = additionsById.get(id);
    const group = ensureGroup(id);
    group.additions.push(operation);
    const replacement = replacementsByTemporaryId.get(id);
    if (replacement) {
      group.preOperations.push(replacement.rename);
      group.deletions.push(replacement.remove);
      group.editableIds.add(replacement.existing.id);
      (replacementDescendantsByClassId.get(replacement.existing.id) || []).forEach((id) => group.editableIds.add(id));
      group.uncertainties.add(`同名の既存「${replacement.existing.label}」を削除し、配下を新設クラスへ移します。`);
    }
    const source = sourceByOperationKey.get(JSON.stringify(operation));
    if (source) addSourceDetails(group, source);
  }
  for (const move of movesByClassId.values()) {
    const group = ensureGroup(move.destinationId);
    group.moves.push(move);
    const source = sourceByOperationKey.get(JSON.stringify(move));
    if (source) addSourceDetails(group, source);
    const sourceReason = source?.proposal?.reason;
    if (sourceReason && sourceReason !== '理由は判定後に作成します。') group.reasons.add(sourceReason);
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
    ...[...replacementsByTemporaryId.values()].map((item) => item.rename),
    ...[...validAdditionIds].map((id) => additionsById.get(id))
      .sort((left, right) => depthOfAddition(left.temporaryId) - depthOfAddition(right.temporaryId)
        || left.temporaryId.localeCompare(right.temporaryId)),
    ...movesByClassId.values(),
    ...[...replacementsByTemporaryId.values()].map((item) => item.remove)
  ]);
  const hasAuthoritativeStructurePlan = Array.isArray(structurePlan?.additions);
  const unapprovedAdditionIds = hasAuthoritativeStructurePlan
    ? [...validAdditionIds].filter((id) => !approvedAdditionIds.has(id)) : [];
  if (unapprovedAdditionIds.length) throw assemblyError('固定済み構造案に含まれていない新設クラスがあるため統合できません。');
  const approvedAdditionTypes = [...new Set([...validAdditionIds]
    .map((id) => additionsById.get(id)?.classType).filter(Boolean))];
  const validationPolicy = {
    ...(base.operationPolicy || {}),
    allowedTypes: [...new Set([
      ...(base.operationPolicy?.allowedTypes || []),
      ...(movesByClassId.size ? ['moveClass'] : []),
      ...(validAdditionIds.size ? ['addClass'] : []),
      ...(replacementsByTemporaryId.size ? ['renameClass', 'deleteClass'] : [])
    ])],
    ...(replacementsByTemporaryId.size ? {
      ...(base.operationPolicy?.moveSourceTypes
        ? { moveSourceTypes: [...new Set([...base.operationPolicy.moveSourceTypes, 'middle', 'class'])] } : {}),
      allowDelete: true
    } : {}),
    ...(approvedAdditionTypes.length ? { addClassTypes: approvedAdditionTypes } : {})
  };
  const validationEditableIds = [...new Set([...movesByClassId.keys(),
    ...[...replacementsByTemporaryId.values()].flatMap((item) => [item.existing.id,
      ...(replacementDescendantsByClassId.get(item.existing.id) || [])])])];
  const validationAvailableIds = new Set(items.flatMap((item) => item.availableIds || []));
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

  const orderedGroups = [...groupByParent.values()].sort((left, right) => {
    const leftDepth = depthOf(left.parentId);
    const rightDepth = depthOf(right.parentId);
    return leftDepth - rightDepth || String(left.parentId).localeCompare(String(right.parentId));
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
    const orderedOperations = [...group.preOperations, ...group.additions, ...group.moves, ...group.deletions];
    const chunks = [];
    const chunkCount = Math.ceil(orderedOperations.length / MAX_PROPOSAL_OPERATIONS);
    const balancedChunkSize = Math.floor(orderedOperations.length / chunkCount);
    const largerChunkCount = orderedOperations.length % chunkCount;
    let operationOffset = 0;
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
      const size = balancedChunkSize + Number(chunkIndex < largerChunkCount);
      chunks.push(orderedOperations.slice(operationOffset, operationOffset + size));
      operationOffset += size;
    }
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
      for (const operation of operations) {
        for (const id of [operation.classId, operation.destinationId, operation.parentId, operation.temporaryId]) {
          if (id) availableIds.add(id);
        }
      }
      const proposalId = `hierarchy_reorganization_${structurePlanId || 'combined'}_parent_${groupIndex + 1}_${chunkIndex + 1}`;
      const dependencyId = chunkIndex > 0 ? previousId : parentDependency;
      const parentLabel = classes.find((item) => item.id === group.parentId)?.label
        || additionsById.get(group.parentId)?.label || '';
      const preview = makePreview({
        sourceBase, proposalId, parentId: group.parentId, parentLabel, operations, editableIds,
        availableIds: [...availableIds], uncertainties: group.uncertainties, reasons: group.reasons,
        dependencyId, chunkIndex, chunkCount, structurePlanId, structurePlan
      });
      preview.operationPolicy = validationPolicy;
      preview.sourceProposalIds = sourceItems.map((item) => item.proposal?.id).filter(Boolean);
      preview.parentGroupKey = String(group.parentId || '');
      preview.parentGroupChunkIndex = chunkIndex;
      result.push(preview);
      operations.filter((operation) => operation.type === 'addClass').forEach((operation) => {
        proposalIdByAdditionId.set(operation.temporaryId, proposalId);
      });
      previousId = proposalId;
    }
  }
  return result;
}

export function createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId, structurePlan = null) {
  const items = Array.isArray(proposals) ? proposals : [];
  const alternatives = Array.isArray(alternativeGroups) ? alternativeGroups : [];
  if (!items.length && !(structurePlan?.additions || []).length) {
    const empty = [];
    empty.alternativeGroups = [];
    return empty;
  }
  if (!alternatives.length) return bundleDependentProposals(
    buildParentGroupedProposals(items, editor, structurePlanId, structurePlan),
    `reorganization:${structurePlanId || 'combined'}`
  );
  const itemById = new Map(items.map((item) => [item.proposal?.id, item]));
  const alternativeSourceIds = new Set(alternatives.flatMap((group) => group.proposalIds || []));
  const output = [];
  const outputAlternativeGroups = [];

  const independentItems = items.filter((item) => !alternativeSourceIds.has(item.proposal?.id));
  if (independentItems.length) {
    const independent = bundleDependentProposals(
      buildParentGroupedProposals(independentItems, editor, structurePlanId, structurePlan),
      `reorganization:${structurePlanId || 'combined'}`
    );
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
      const branch = buildParentGroupedProposals([source], editor, structurePlanId, structurePlan);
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
  output.alternativeGroups = outputAlternativeGroups;
  return output;
}

export function createCombinedReorganizationPreview(proposals, alternativeGroups, editor, structurePlanId, structurePlan = null) {
  const combined = createCombinedReorganizationPreviews(proposals, alternativeGroups, editor, structurePlanId, structurePlan);
  return combined?.length === 1 ? combined[0] : null;
}
