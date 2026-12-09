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
    summary: `${additions.length ? `追加${additions.length}件` : ''}${additions.length && moves.length ? '・' : ''}${moves.length ? `移動${moves.length}件` : ''}をまとめます。`,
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

/** Group changes by parent P: add P's direct children and move existing classes to
 *  destinations directly under P. Deeper changes form Proposal(child) and depend on P. */
function buildParentGroupedProposals(proposals, editor, structurePlanId, structurePlan = null) {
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
  const parentById = new Map((state.relations || []).map(({ child, parent }) => [child, parent]));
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
    parentById.set(operation.temporaryId, operation.parentId);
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
        parentById.set(operation.temporaryId, operation.parentId || '');
      } else if (operation.type === 'moveClass') {
        if (!operation.classId || !operation.destinationId) throw assemblyError('移動元または移動先が不足しているため統合できません。');
        const previous = movesByClassId.get(operation.classId);
        if (previous && previous.destinationId !== operation.destinationId) throw assemblyError('同じクラスに複数の移動先が指定されているため統合できません。');
        if (!previous) movesByClassId.set(operation.classId, operation);
      } else throw assemblyError('統合に対応していない操作が含まれています。');
    }
  }

  const parentOf = (id) => parentById.get(id) || '';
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

  const totalOperationCount = validAdditionIds.size + movesByClassId.size;
  if (totalOperationCount <= MAX_PROPOSAL_OPERATIONS) {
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
    const additions = [...validAdditionIds].map((id) => additionsById.get(id))
      .sort((left, right) => depthOfAddition(left.temporaryId) - depthOfAddition(right.temporaryId)
        || left.temporaryId.localeCompare(right.temporaryId));
    const moves = [...movesByClassId.values()];
    const operations = uniqueOperations([...additions, ...moves]);
    const group = newGroup('');
    const operationSources = new Set(operations.map((operation) => sourceByOperationKey.get(JSON.stringify(operation)))
      .filter(Boolean));
    operationSources.forEach((item) => {
      addSourceDetails(group, item);
      if (item.proposal?.reason && item.proposal.reason !== '理由は判定後に作成します。') group.reasons.add(item.proposal.reason);
    });
    const sourceItems = [...operationSources];
    const sourceBase = sourceItems[0] || base;
    const editableIds = [...new Set(moves.map((operation) => operation.classId))];
    const availableIds = new Set(sourceItems.flatMap((item) => item.availableIds || []));
    for (const operation of operations) {
      for (const id of [operation.classId, operation.destinationId, operation.parentId, operation.temporaryId]) {
        if (id) availableIds.add(id);
      }
    }
    const preview = makePreview({
      sourceBase,
      proposalId: `hierarchy_reorganization_${structurePlanId || 'combined'}_all_1`,
      parentId: '', parentLabel: '再編', operations, editableIds,
      availableIds: [...availableIds], uncertainties: group.uncertainties, reasons: group.reasons,
      dependencyId: null, chunkIndex: 0, chunkCount: 1, structurePlanId, structurePlan
    });
    preview.sourceProposalIds = sourceItems.map((item) => item.proposal?.id).filter(Boolean);
    preview.parentGroupKey = '*';
    preview.parentGroupChunkIndex = 0;
    try {
      editor.applyOperations(operations, base.baseFingerprint, editableIds,
        [...availableIds], sourceBase.operationPolicy);
    } catch (error) {
      throw assemblyError('統合した変更案の事前検証に失敗しました。', error);
    }
    return [preview];
  }

  const groups = new Map();
  const ensureGroup = (parentId) => {
    const key = parentId || '';
    if (!groups.has(key)) groups.set(key, newGroup(key));
    return groups.get(key);
  };
  for (const id of validAdditionIds) {
    const operation = additionsById.get(id);
    const group = ensureGroup(operation.parentId);
    group.additions.push(operation);
    const source = sourceByOperationKey.get(JSON.stringify(operation));
    if (source) addSourceDetails(group, source);
  }
  for (const move of movesByClassId.values()) {
    const parentId = parentOf(move.destinationId);
    const group = ensureGroup(parentId);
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
    if (!group.additions.length && !group.moves.length) continue;
    const parentDependency = additionsById.has(group.parentId)
      ? proposalIdByAdditionId.get(group.parentId) || null : null;
    if (additionsById.has(group.parentId) && !parentDependency) throw assemblyError('新設クラスの親にあたる提案を特定できません。');
    const sourceItems = [...group.sourceItems];
    const sourceBase = sourceItems[0] || base;
    const orderedOperations = [...group.additions, ...group.moves];
    const chunks = [];
    for (let offset = 0; offset < orderedOperations.length; offset += MAX_PROPOSAL_OPERATIONS) {
      chunks.push(orderedOperations.slice(offset, offset + MAX_PROPOSAL_OPERATIONS));
    }
    const chunkCount = chunks.length;
    let previousId = null;
    for (const [chunkIndex, rawOperations] of chunks.entries()) {
      const operations = uniqueOperations(rawOperations);
      if (!operations.length) continue;
      const editableIds = [...new Set(operations.filter((operation) => operation.type === 'moveClass')
        .map((operation) => operation.classId))];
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
      preview.sourceProposalIds = sourceItems.map((item) => item.proposal?.id).filter(Boolean);
      preview.parentGroupKey = String(group.parentId || '');
      preview.parentGroupChunkIndex = chunkIndex;
      if (!dependencyId) {
        try {
          editor.applyOperations(operations, base.baseFingerprint, editableIds,
            [...availableIds], sourceBase.operationPolicy);
        } catch (error) {
          throw assemblyError('分割した変更案の事前検証に失敗しました。', error);
        }
      }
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
  if (!alternatives.length) return buildParentGroupedProposals(items, editor, structurePlanId, structurePlan);
  const itemById = new Map(items.map((item) => [item.proposal?.id, item]));
  const alternativeSourceIds = new Set(alternatives.flatMap((group) => group.proposalIds || []));
  const output = [];
  const outputAlternativeGroups = [];

  const independentItems = items.filter((item) => !alternativeSourceIds.has(item.proposal?.id));
  if (independentItems.length) {
    const independent = buildParentGroupedProposals(independentItems, editor, structurePlanId, structurePlan);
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
        root.proposal.operations = branch.flatMap((proposal) => proposal.proposal.operations || proposal.operations || []);
        root.operations = root.proposal.operations;
        const additionCount = root.operations.filter((operation) => operation.type === 'addClass').length;
        const moveCount = root.operations.filter((operation) => operation.type === 'moveClass').length;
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
