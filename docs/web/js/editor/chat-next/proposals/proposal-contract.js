const TYPES = new Set([
  'move_target_class', 'move_middle_class', 'move_top_class', 'promote_middle_class',
  'delete_middle_class', 'delete_top_class', 'add_top_class', 'add_middle_class',
  'rename_top_class', 'rename_middle_class', 'rename_target_class'
]);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const only = (value, keys) => Object.keys(value).every((key) => keys.includes(key));

function resolveReference(reference, byId, temporaryIds, purpose) {
  if (!record(reference) || !only(reference, ['kind', 'classId', 'tempId'])) throw new Error(`${purpose}のクラス参照形式が不正です。`);
  if (reference.kind === 'existing_class' && nonempty(reference.classId) && reference.tempId === null) {
    if (!byId.has(reference.classId)) throw new Error(`${purpose}のクラスIDが見つかりません。`);
    return reference.classId;
  }
  if (reference.kind === 'temporary_class' && nonempty(reference.tempId) && reference.classId === null && temporaryIds.has(reference.tempId)) {
    return reference.tempId;
  }
  throw new Error(`${purpose}の既存IDまたは仮IDが不正です。`);
}

function toEditorOperation(operation, byId, temporaryIds, targetRenameEnabled) {
  if (!record(operation) || !only(operation, ['type', 'target', 'newParent', 'tempId', 'label']) || !TYPES.has(operation.type)) {
    throw new Error('提案操作の形式または種類が不正です。');
  }
  const targetId = operation.target?.kind === 'existing_class'
    ? resolveReference(operation.target, byId, temporaryIds, '操作対象')
    : operation.target?.kind === 'temporary_class'
      ? resolveReference(operation.target, byId, temporaryIds, '操作対象') : null;
  const target = targetId && byId.get(targetId);
  const targetKind = operation.target?.kind === 'temporary_class' ? temporaryIds.get(targetId) : target?.type;
  const ensureType = (expected) => {
    if (targetKind !== expected) throw new Error(`操作 ${operation.type} の対象クラス種別が一致しません。`);
  };
  const parentId = operation.newParent === null ? null : resolveReference(operation.newParent, byId, temporaryIds, '移動先');

  if (operation.type.startsWith('move_')) {
    ensureType(operation.type === 'move_target_class' ? 'class'
      : operation.type === 'move_middle_class' ? 'middle' : 'top');
    if (!parentId) throw new Error('移動先の親クラスが必要です。');
    if (operation.tempId !== null || operation.label !== null) throw new Error('移動操作に追加専用項目があります。');
    return { type: 'moveClass', classId: targetId, destinationId: parentId };
  }
  if (operation.type === 'promote_middle_class') {
    ensureType('middle');
    if (operation.newParent !== null || operation.tempId !== null || operation.label !== null) throw new Error('上位化操作の指定が不正です。');
    return { type: 'promoteClass', classId: targetId };
  }
  if (operation.type === 'delete_middle_class' || operation.type === 'delete_top_class') {
    ensureType(operation.type === 'delete_middle_class' ? 'middle' : 'top');
    if (operation.newParent !== null || operation.tempId !== null || operation.label !== null) throw new Error('削除操作の指定が不正です。');
    return { type: 'deleteClass', classId: targetId };
  }
  if (operation.type === 'add_top_class' || operation.type === 'add_middle_class') {
    const classType = operation.type === 'add_top_class' ? 'top' : 'middle';
    if (operation.target !== null || !nonempty(operation.tempId) || temporaryIds.has(operation.tempId) || !nonempty(operation.label)) {
      throw new Error('追加クラスのIDまたは名称が不正です.');
    }
    temporaryIds.set(operation.tempId, classType);
    if (classType === 'top' && operation.newParent !== null) throw new Error('上位クラスには親を指定できません。');
    if (classType === 'middle' && !parentId) throw new Error('中間クラスには親が必要です。');
    return { type: 'addClass', classType, temporaryId: operation.tempId, label: operation.label, parentId };
  }
  if (operation.type === 'rename_top_class' || operation.type === 'rename_middle_class') {
    ensureType(operation.type === 'rename_top_class' ? 'top' : 'middle');
    if (operation.newParent !== null || operation.tempId !== null || !nonempty(operation.label)) throw new Error('名称変更の指定が不正です。');
    return { type: 'renameClass', classId: targetId, label: operation.label };
  }
  if (operation.type === 'rename_target_class') {
    if (!targetRenameEnabled) throw new Error('対象クラス名の変更は開発者設定で無効です。');
    ensureType('class');
    if (operation.newParent !== null || operation.tempId !== null || !nonempty(operation.label)) throw new Error('名称変更の指定が不正です。');
    return { type: 'renameClass', classId: targetId, label: operation.label };
  }
  throw new Error('未対応の提案操作です。');
}

export function validateProposalResponse(response, { editor, referenceIds, changeIds, allowedOperations = [...TYPES], targetRenameEnabled = false, dataVersion = null, structureMode = 'existing', requireTargetCoverage = false, allowMissingTargetReviews = false }) {
  const errors = [];
  const scopeRequests = new Map();
  if (!record(response) || !only(response, ['message', 'structureAssessment', 'proposals', 'alternativeGroups', 'targetReviews'])) throw new Error('変更案の応答形式が不正です。');
  if (!nonempty(response.message) || !Array.isArray(response.proposals) || !Array.isArray(response.alternativeGroups)
    || !Array.isArray(response.targetReviews) || !record(response.structureAssessment)
    || !only(response.structureAssessment, ['needsRevision', 'reason', 'affectedTargetIds'])
    || typeof response.structureAssessment.needsRevision !== 'boolean'
    || typeof response.structureAssessment.reason !== 'string'
    || !Array.isArray(response.structureAssessment.affectedTargetIds)) throw new Error('変更案の必須項目がありません。');
  const state = editor.getState();
  const byId = new Map(state.classes.map((item) => [item.id, item]));
  const baseFingerprint = JSON.stringify({ classes: state.classes, relations: state.relations });
  const references = new Set([...referenceIds, ...changeIds]);
  const affectedTargetIds = response.structureAssessment.affectedTargetIds;
  if (structureMode !== 'design' && (response.structureAssessment.needsRevision || affectedTargetIds.length)) {
    throw new Error('通常作業に再編の構造評価が含まれています。');
  }
  if (new Set(affectedTargetIds).size !== affectedTargetIds.length
    || affectedTargetIds.some((id) => !nonempty(id) || !changeIds.includes(id))
    || (response.structureAssessment.needsRevision && (!nonempty(response.structureAssessment.reason) || !affectedTargetIds.length))
    || (!response.structureAssessment.needsRevision && affectedTargetIds.length)) {
    throw new Error('構造再評価の対象または理由が不正です。');
  }
  const validated = [];
  const ids = new Set();

  for (const raw of response.proposals) {
    try {
      if (!record(raw) || !only(raw, ['id', 'title', 'summary', 'reason', 'uncertainties', 'questions', 'operations'])) throw new Error('提案の項目が不正です。');
      if (!nonempty(raw.id) || ids.has(raw.id)) throw new Error('提案IDが空または重複しています。');
      ids.add(raw.id);
      if (![raw.title, raw.summary, raw.reason].every(nonempty) || !Array.isArray(raw.operations) || !raw.operations.length) throw new Error('提案の説明または操作がありません。');
      if (raw.operations.length > 100) throw new Error('一つの提案に含められる操作は100件までです。');
      const moveOperations = raw.operations.filter((operation) => typeof operation?.type === 'string' && operation.type.startsWith('move_'));
      const destinations = new Set(moveOperations.map((operation) => operation.newParent?.kind === 'existing_class'
        ? `existing:${operation.newParent.classId}`
        : operation.newParent?.kind === 'temporary_class' ? `temporary:${operation.newParent.tempId}` : 'invalid'));
      if (destinations.size > 1) throw new Error('異なる移動先の親クラスが含まれています。親クラスごとに提案を分けてください。');
      if (structureMode === 'design') {
        const additions = raw.operations.filter((operation) => ['add_top_class', 'add_middle_class'].includes(operation?.type));
        if (additions.length) {
          const additionsById = new Map(additions.map((operation) => [operation.tempId, operation]));
          const destination = destinations.size === 1 ? [...destinations][0] : '';
          const destinationId = destination.startsWith('temporary:') ? destination.slice('temporary:'.length) : '';
          const chain = new Set();
          let parentId = destinationId;
          while (parentId && additionsById.has(parentId)) {
            if (chain.has(parentId)) throw new Error('新設クラスの親子関係に循環があります。');
            chain.add(parentId);
            const parentOperation = additionsById.get(parentId);
            parentId = parentOperation.newParent?.kind === 'temporary_class'
              ? parentOperation.newParent.tempId : '';
          }
          if (!moveOperations.length || destinations.size !== 1 || chain.size !== additions.length
            || [...chain].some((id) => {
              const operationIndex = raw.operations.indexOf(additionsById.get(id));
              const parent = additionsById.get(id)?.newParent;
              return parent?.kind === 'temporary_class'
                && raw.operations.indexOf(additionsById.get(parent.tempId)) >= operationIndex;
            })) {
            throw new Error('追加クラスと、その配下へ移す操作を同じ提案に含めてください。');
          }
        }
      }
      if (!Array.isArray(raw.uncertainties) || raw.uncertainties.some((item) => !nonempty(item))
        || !Array.isArray(raw.questions) || raw.questions.some((question) => !record(question)
          || !only(question, ['id', 'text', 'options']) || !nonempty(question.id) || !nonempty(question.text)
          || !Array.isArray(question.options) || question.options.length > 4
          || question.options.some((option, index) => !record(option) || !only(option, ['id', 'label'])
            || !nonempty(option.id) || !nonempty(option.label)
            || question.options.findIndex((item) => item?.id === option.id) !== index))) {
        throw new Error('提案の質問・不確実点が不正です。');
      }
      if (raw.operations.some((operation) => !allowedOperations.includes(operation?.type))) throw new Error('計画で許可されていない操作が含まれています。');
      const proposalScopeRequests = new Map();
      const addScopeRequest = (classId, needsReference, needsChange) => {
        if (!needsReference && !needsChange) return;
        const prior = proposalScopeRequests.get(classId) || { classId, needsReference: false, needsChange: false };
        prior.needsReference ||= needsReference;
        prior.needsChange ||= needsChange;
        proposalScopeRequests.set(classId, prior);
      };
      for (const operation of raw.operations) {
        const sourceRef = operation.target;
        if (sourceRef?.kind === 'existing_class') {
          addScopeRequest(sourceRef.classId, !references.has(sourceRef.classId), !changeIds.includes(sourceRef.classId));
        }
        for (const ref of [sourceRef, operation.newParent]) {
          if (ref?.kind === 'existing_class' && !references.has(ref.classId)) addScopeRequest(ref.classId, true, false);
        }
      }
      if (proposalScopeRequests.size) {
        const requested = [...proposalScopeRequests.values()];
        requested.forEach((item) => {
          const prior = scopeRequests.get(item.classId) || { ...item };
          prior.needsReference ||= item.needsReference;
          prior.needsChange ||= item.needsChange;
          scopeRequests.set(item.classId, prior);
        });
        throw new Error('変更案に、まだ許可されていないクラス範囲が含まれています。');
      }
      const temporaryIds = new Map();
      const operations = raw.operations.map((operation) => toEditorOperation(operation, byId, temporaryIds, targetRenameEnabled));
      const candidate = editor.applyOperations(operations, baseFingerprint, [...changeIds], [...references], {
        allowedTypes: ['addClass', 'renameClass', 'moveClass', 'promoteClass', 'deleteClass'],
        moveSourceTypes: ['top', 'middle', 'class'],
        allowDelete: true,
        requireAllDescendantsEditableForDelete: true,
        reparentDescendantsOnDelete: false,
        allowTargetRename: targetRenameEnabled
      });
      validated.push({
        proposal: raw,
        operations,
        candidate,
        baseFingerprint,
        dataVersion,
        editableIds: [...changeIds],
        availableIds: [...references],
        operationPolicy: {
          allowedTypes: ['addClass', 'renameClass', 'moveClass', 'promoteClass', 'deleteClass'],
          moveSourceTypes: ['top', 'middle', 'class'],
          allowDelete: true,
          requireAllDescendantsEditableForDelete: true,
          reparentDescendantsOnDelete: false,
          allowTargetRename: targetRenameEnabled
        }
      });
    } catch (error) {
      errors.push({ proposalId: raw?.id || null, reason: error.message });
    }
  }

  const groupIds = new Set();
  const groupMembership = new Set();
  const validatedIds = new Set(validated.map(({ proposal }) => proposal.id));
  const alternativeGroups = [];
  for (const group of response.alternativeGroups) {
    if (!record(group) || !only(group, ['id', 'proposalIds']) || !nonempty(group.id) || groupIds.has(group.id)
      || !Array.isArray(group.proposalIds) || group.proposalIds.length < 2 || group.proposalIds.length > 3) {
      errors.push({ proposalId: null, reason: '代替案グループの形式が不正です。' });
      continue;
    }
    groupIds.add(group.id);
    const uniqueIds = new Set(group.proposalIds);
    if (uniqueIds.size !== group.proposalIds.length || group.proposalIds.some((id) => !validatedIds.has(id))) {
      errors.push({ proposalId: null, reason: '代替案グループに重複または存在しない提案IDがあります。' });
      continue;
    }
    group.proposalIds.forEach((id) => {
      if (groupMembership.has(id)) errors.push({ proposalId: id, reason: '提案が複数の代替案グループに含まれています。' });
      groupMembership.add(id);
    });
    alternativeGroups.push({ ...group, proposalIds: [...group.proposalIds] });
  }

  const parentOf = (operation) => operation?.newParent?.kind === 'existing_class'
    ? operation.newParent.classId : operation?.newParent?.tempId || null;
  const targetOf = (operation) => operation?.target?.kind === 'existing_class'
    ? operation.target.classId : operation?.target?.tempId || null;
  const outcomeOf = (operation) => {
    if (operation.type.startsWith('move_')) return ['parent', parentOf(operation)];
    if (operation.type.startsWith('delete_')) return ['exists', false];
    if (operation.type.startsWith('rename_')) return ['label', String(operation.label || '').trim()];
    if (operation.type === 'promote_middle_class') return ['type', 'top'];
    return null;
  };
  const parents = validated.map((_, index) => index);
  const find = (index) => parents[index] === index ? index : (parents[index] = find(parents[index]));
  const union = (left, right) => { parents[find(right)] = find(left); };
  const conflictPairs = [];
  const currentFingerprint = JSON.stringify({ classes: state.classes, relations: state.relations });
  const combinedOperations = (entry, suffix) => {
    const aliases = new Map((entry.operations || []).filter((operation) => operation.type === 'addClass' && operation.temporaryId)
      .map((operation) => [operation.temporaryId, `${suffix}:${operation.temporaryId}`]));
    return entry.operations.map((operation) => {
      const copy = { ...operation };
      ['temporaryId', 'parentId', 'classId', 'destinationId'].forEach((key) => {
        if (aliases.has(copy[key])) copy[key] = aliases.get(copy[key]);
      });
      return copy;
    });
  };
  for (let left = 0; left < validated.length; left += 1) {
    for (let right = left + 1; right < validated.length; right += 1) {
      const a = validated[left].proposal.operations;
      const b = validated[right].proposal.operations;
      let conflict = a.some((first) => b.some((second) => {
        if (!targetOf(first) || targetOf(first) !== targetOf(second)) return false;
        const firstOutcome = outcomeOf(first);
        const secondOutcome = outcomeOf(second);
        return firstOutcome && secondOutcome && firstOutcome[0] === secondOutcome[0] && firstOutcome[1] !== secondOutcome[1];
      }));
      if (!conflict) {
        const aTargets = new Set(a.map(targetOf).filter(Boolean));
        const bTargets = new Set(b.map(targetOf).filter(Boolean));
        const aParents = new Set(a.map(parentOf).filter(Boolean));
        const bParents = new Set(b.map(parentOf).filter(Boolean));
        const mayInteract = [...aTargets].some((id) => bTargets.has(id) || bParents.has(id))
          || [...bTargets].some((id) => aParents.has(id));
        if (!mayInteract) continue;
        try {
          editor.applyOperations([
            ...combinedOperations(validated[left], `p${left}`),
            ...combinedOperations(validated[right], `p${right}`)
          ], currentFingerprint, [...changeIds], [...references], validated[left].operationPolicy);
        } catch { conflict = true; }
      }
      if (conflict) { union(left, right); conflictPairs.push([left, right]); }
    }
  }
  const conflictRoots = new Set(conflictPairs.map(([left]) => find(left)));
  const conflictComponents = new Map();
  validated.forEach((item, index) => {
    const root = find(index);
    if (!conflictRoots.has(root)) return;
    if (!conflictComponents.has(root)) conflictComponents.set(root, []);
    conflictComponents.get(root).push(item.proposal.id);
  });
  const detectedConflicts = [];
  let generatedGroupSequence = 1;
  conflictComponents.forEach((proposalIds) => {
    const overlapping = alternativeGroups.find((group) => group.proposalIds.some((id) => proposalIds.includes(id)));
    if (overlapping) {
      const unionIds = [...new Set([...overlapping.proposalIds, ...proposalIds])];
      overlapping.proposalIds = unionIds;
      detectedConflicts.push(overlapping);
    } else {
      while (groupIds.has(`conflict_${generatedGroupSequence}`)) generatedGroupSequence += 1;
      const id = `conflict_${generatedGroupSequence++}`;
      groupIds.add(id);
      detectedConflicts.push({ id, proposalIds });
    }
  });
  for (const group of detectedConflicts) {
    if (group.proposalIds.length > 3) {
      validated.filter((item) => group.proposalIds.includes(item.proposal.id)).forEach((item) => {
        const index = validated.indexOf(item);
        validated.splice(index, 1);
        errors.push({ proposalId: item.proposal.id, reason: '競合する提案が4件以上あるため、安全に選択肢へまとめられず保留しました。' });
      });
      group.proposalIds = [];
    }
  }
  const usableConflictGroups = detectedConflicts.filter((group) => group.proposalIds.length >= 2);
  for (const group of usableConflictGroups) {
    group.proposalIds.forEach((id) => {
      if (groupMembership.has(id)) return;
      groupMembership.add(id);
    });
    if (!alternativeGroups.some((item) => item.id === group.id)) alternativeGroups.push(group);
  }
  const finalProposalIds = new Set(validated.map((item) => item.proposal.id));
  for (let index = alternativeGroups.length - 1; index >= 0; index -= 1) {
    const group = alternativeGroups[index];
    group.proposalIds = group.proposalIds.filter((id) => finalProposalIds.has(id));
    if (group.proposalIds.length < 2) alternativeGroups.splice(index, 1);
  }

  const targetReviews = [];
  let missingTargetCount = 0;
  if (requireTargetCoverage) {
    const expectedTargetIds = new Set(changeIds);
    const unsafeTargetIds = new Set();
    const reviewByTargetId = new Map();
    for (const review of response.targetReviews) {
      if (!record(review) || !only(review, ['targetId', 'disposition', 'reason'])
        || !nonempty(review.targetId) || !['move', 'unchanged', 'hold'].includes(review.disposition)
        || typeof review.reason !== 'string') {
        errors.push({ proposalId: null, reason: '選択対象の判定形式が不正です。' });
        if (nonempty(review?.targetId) && expectedTargetIds.has(review.targetId)) unsafeTargetIds.add(review.targetId);
        continue;
      }
      if (!expectedTargetIds.has(review.targetId)) {
        errors.push({ proposalId: null, reason: `選択範囲外の対象「${review.targetId}」が判定結果に含まれています。` });
        continue;
      }
      if (reviewByTargetId.has(review.targetId)) {
        errors.push({ proposalId: null, reason: `対象「${review.targetId}」の判定が重複しています。` });
        unsafeTargetIds.add(review.targetId);
        continue;
      }
      if (review.disposition === 'hold' && !nonempty(review.reason)) {
        errors.push({ proposalId: null, reason: `保留対象「${review.targetId}」に理由がありません。` });
        unsafeTargetIds.add(review.targetId);
        continue;
      }
      reviewByTargetId.set(review.targetId, review);
    }
    const proposedMoveIds = new Set(validated.flatMap(({ proposal }) => proposal.operations
      .filter((operation) => operation.type.startsWith('move_'))
      .map((operation) => operation.target?.kind === 'existing_class' ? operation.target.classId : null)
      .filter(Boolean)));
    expectedTargetIds.forEach((targetId) => {
      let review = reviewByTargetId.get(targetId);
      if (!review && !allowMissingTargetReviews) {
        errors.push({ proposalId: null, reason: `選択対象「${targetId}」の判定がありません。` });
        unsafeTargetIds.add(targetId);
        return;
      }
      if (!review) missingTargetCount += 1;
      review ||= {
        targetId,
        disposition: proposedMoveIds.has(targetId) ? 'move' : 'unprocessed',
        reason: proposedMoveIds.has(targetId)
          ? '有効な移動提案に基づいて判定しました。'
          : 'AIから対象判定が返らなかったため未処理です。'
      };
      const hasMove = proposedMoveIds.has(targetId);
      if ((review.disposition === 'move') !== hasMove) {
        errors.push({ proposalId: null, reason: `選択対象「${targetId}」の判定と移動操作が一致しません。` });
        unsafeTargetIds.add(targetId);
        return;
      }
      const item = byId.get(targetId);
      const move = validated.flatMap((entry) => entry.operations)
        .find((operation) => operation.type === 'moveClass' && operation.classId === targetId);
      const temporaryLabels = new Map(validated.flatMap((entry) => entry.operations)
        .filter((operation) => operation.type === 'addClass')
        .map((operation) => [operation.temporaryId, operation.label]));
      const destinationLabel = move
        ? byId.get(move.destinationId)?.label || temporaryLabels.get(move.destinationId) || move.destinationId
        : '';
      targetReviews.push({
        targetId,
        targetLabel: item?.label || targetId,
        disposition: review.disposition,
        reason: review.reason.trim(),
        ...(move ? { destinationId: move.destinationId, destinationLabel } : {})
      });
    });
    for (let index = validated.length - 1; index >= 0; index -= 1) {
      const item = validated[index];
      const unsafe = item.proposal.operations.some((operation) => operation.type.startsWith('move_')
        && operation.target?.kind === 'existing_class' && unsafeTargetIds.has(operation.target.classId));
      if (!unsafe) continue;
      errors.push({ proposalId: item.proposal.id, reason: '対象判定と移動操作を照合できないため、この提案だけを保留しました。' });
      validated.splice(index, 1);
    }
  }

  return {
    message: response.message,
    structureAssessment: {
      needsRevision: response.structureAssessment.needsRevision,
      reason: response.structureAssessment.reason.trim(),
      affectedTargetIds: [...affectedTargetIds]
    },
    proposals: validated,
    alternativeGroups,
    targetReviews,
    missingTargetCount,
    reevaluateTargetCount: targetReviews.filter((review) => ['hold', 'unprocessed'].includes(review.disposition)).length,
    blocked: errors,
    scopeRequests: [...scopeRequests.values()]
  };
}

export function createProposalValidationFailure(validation, workScope = null) {
  if (validation?.scopeRequests?.length) return {
    status: 'scope_blocked',
    message: 'AIの変更案に、現在許可されていないクラス範囲が含まれていたため停止しました。対象範囲を選び直して依頼してください。',
    scopeRequests: validation.scopeRequests,
    checkpoint: { scope: workScope }
  };
  const reason = validation?.blocked?.[0]?.reason || '有効な変更操作を含む提案がありません。';
  return {
    status: 'failed',
    errorCode: Array.isArray(validation?.responseDiagnostics) && validation.responseDiagnostics.length
      ? 'INVALID_STRUCTURED_OUTPUT' : 'INVALID_PROPOSAL_RESPONSE',
    message: `AIの変更案を安全に検証できませんでした（${reason}）。移動元と移動先を明記して、もう一度依頼してください。`,
    ...(Array.isArray(validation?.responseDiagnostics) && validation.responseDiagnostics.length
      ? { details: validation.responseDiagnostics } : {}),
    checkpoint: { scope: workScope }
  };
}
