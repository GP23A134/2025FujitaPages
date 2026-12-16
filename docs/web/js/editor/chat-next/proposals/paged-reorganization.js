import { splitTargetIds, TARGET_BATCH_SIZE } from './proposal-batching.js?v=20261207-shared-batch-size-v1';

const PAGE_SIZE = TARGET_BATCH_SIZE;

function stableHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(16);
}

export function createReorganizationPages(targetIds, pageSize = PAGE_SIZE) {
  if (!Array.isArray(targetIds) || !Number.isInteger(pageSize) || pageSize < 1) {
    throw new TypeError('対象IDと正のページサイズが必要です。');
  }
  const orderedIds = [...new Set(targetIds)].sort((left, right) => String(left).localeCompare(String(right)));
  return splitTargetIds(orderedIds, pageSize)
    .map((pageTargetIds, index) => ({ id: `page-${index + 1}`, targetIds: pageTargetIds }));
}

export function verifyPageCoverage(targetIds, pageResults) {
  const expected = new Set(targetIds || []);
  const seen = new Set();
  const duplicates = [];
  const outOfScope = [];
  for (const result of pageResults || []) {
    for (const review of result?.targetReviews || []) {
      const id = review?.targetId;
      if (!expected.has(id)) outOfScope.push(id);
      else if (seen.has(id)) duplicates.push(id);
      else seen.add(id);
    }
  }
  const missing = [...expected].filter((id) => !seen.has(id));
  return { valid: !missing.length && !duplicates.length && !outOfScope.length, missing, duplicates, outOfScope };
}

function compactReasons(reasons, maxItems = 3, maxLength = 180) {
  const unique = [...new Set((reasons || []).map((reason) => String(reason || '').trim()).filter(Boolean))];
  const visible = unique.slice(0, maxItems).map((reason) =>
    reason.length > maxLength ? `${reason.slice(0, maxLength - 1)}…` : reason);
  if (unique.length > maxItems) visible.push(`ほか${unique.length - maxItems}件`);
  return visible.join('、');
}

export function resolveUnresolvedStructureTargets(combined) {
  const reviewedIds = new Set((combined?.targetReviews || []).map((review) => review.targetId));
  const affectedIds = new Set((combined?.structureAssessment?.affectedTargetIds || [])
    .filter((id) => reviewedIds.has(id)));
  if (!affectedIds.size) return null;
  const targetReviews = (combined.targetReviews || []).map((review) => affectedIds.has(review.targetId)
    ? { ...review, disposition: 'hold', reason: String(review.reason || '').trim()
      || '構造案の見直し後も分類先を確定できないため、個別に判断保留としました。' }
    : review);
  const proposals = (combined.proposals || []).map((item) => {
    const operations = (item.operations || []).filter((operation) =>
      operation.type !== 'moveClass' || !affectedIds.has(operation.classId));
    if (!operations.some((operation) => operation.type === 'moveClass')) return null;
    const movedIds = new Set(operations.filter((operation) => operation.type === 'moveClass')
      .map((operation) => operation.classId));
    return {
      ...item,
      operations,
      editableIds: (item.editableIds || []).filter((id) => movedIds.has(id)),
      proposal: { ...item.proposal, operations }
    };
  }).filter(Boolean);
  const proposalIds = new Set(proposals.map((item) => item.proposal?.id));
  const alternativeGroups = (combined.alternativeGroups || []).map((group) => ({
    ...group,
    proposalIds: (group.proposalIds || []).filter((id) => proposalIds.has(id))
  })).filter((group) => group.proposalIds.length > 1);
  const moveCounts = new Map();
  for (const item of proposals) {
    for (const operation of item.operations) {
      if (operation.type !== 'moveClass') continue;
      moveCounts.set(operation.destinationId, (moveCounts.get(operation.destinationId) || 0) + 1);
    }
  }
  return {
    ...combined,
    proposals,
    alternativeGroups,
    targetReviews,
    categorySummary: (combined.categorySummary || []).filter((item) => moveCounts.has(item.destinationId))
      .map((item) => ({ ...item, count: moveCounts.get(item.destinationId) })),
    structureAssessment: {
      ...combined.structureAssessment,
      needsRevision: false,
      unresolved: true,
      reason: compactReasons([combined.structureAssessment.reason]),
      affectedTargetIds: [...affectedIds]
    }
  };
}

export function summarizeReorganizationPage(result, classes = []) {
  const labelById = new Map(classes.map((item) => [item.id, item.label]));
  const categories = new Map();
  for (const item of result?.proposals || []) {
    for (const operation of item.operations || []) {
      if (operation.type !== 'moveClass') continue;
      const addition = (item.operations || []).find((candidate) =>
        candidate.type === 'addClass' && candidate.temporaryId === operation.destinationId);
      const label = addition?.label || labelById.get(operation.destinationId) || '未特定';
      const entry = categories.get(operation.destinationId) || {
        destinationId: operation.destinationId, label, count: 0,
        definition: String(item.proposal?.reason || item.proposal?.summary || '').slice(0, 300)
      };
      entry.count += 1;
      categories.set(operation.destinationId, entry);
    }
  }
  const counts = { move: 0, unchanged: 0, hold: 0, unprocessed: 0 };
  for (const review of result?.targetReviews || []) {
    if (Object.hasOwn(counts, review.disposition)) counts[review.disposition] += 1;
  }
  return {
    categories: [...categories.values()],
    dispositionCounts: counts,
    holdExamples: (result?.targetReviews || []).filter((review) => review.disposition === 'hold')
      .slice(0, 5).map((review) => ({ targetId: review.targetId, reason: String(review.reason || '').slice(0, 300) })),
    uncertainties: [...new Set((result?.proposals || []).flatMap((item) => item.proposal?.uncertainties || []))].slice(0, 8),
    structureAssessment: result?.structureAssessment || { needsRevision: false, reason: '', affectedTargetIds: [] }
  };
}

export function mergeReorganizationPageResults(pageResults, editor, structurePlanId) {
  const allItems = (pageResults || []).flatMap((result) => result?.proposals || []);
  const allReviews = (pageResults || []).flatMap((result) => result?.targetReviews || []);
  const allBlocked = (pageResults || []).flatMap((result) => result?.blocked || []);
  const referenceRequests = new Map();
  (pageResults || []).flatMap((result) => result?.scopeRequests || []).forEach((request) => {
    const previous = referenceRequests.get(request.classId) || { ...request };
    previous.needsReference ||= request.needsReference;
    previous.needsChange ||= request.needsChange;
    referenceRequests.set(request.classId, previous);
  });

  const canonicalByItem = new Map();
  const additionByCanonicalId = new Map();
  for (const item of allItems) {
    const canonicalByTemporaryId = new Map();
    for (const operation of item.operations || []) {
      if (operation.type !== 'addClass' || !operation.temporaryId) continue;
      const parentId = canonicalByTemporaryId.get(operation.parentId) || operation.parentId || '';
      const key = JSON.stringify([operation.classType || 'middle', operation.temporaryId, parentId]);
      const canonicalId = `reorg:${stableHash(key)}`;
      canonicalByTemporaryId.set(operation.temporaryId, canonicalId);
      const existingAddition = additionByCanonicalId.get(canonicalId);
      if (existingAddition && (existingAddition.classType !== operation.classType
        || existingAddition.parentId !== parentId)) {
        throw new Error(`新設クラスID「${operation.temporaryId}」に異なる親が指定されています。`);
      }
      if (!existingAddition) additionByCanonicalId.set(canonicalId, {
        ...operation, temporaryId: canonicalId, parentId
      });
    }
    canonicalByItem.set(item, canonicalByTemporaryId);
  }

  const buckets = new Map();
  const getBucket = (key, item) => {
    if (!buckets.has(key)) buckets.set(key, { base: item, operations: [], operationKeys: new Set(), uncertainties: [], sourceProposalIds: [] });
    return buckets.get(key);
  };
  for (const item of allItems) {
    const sourceOperations = item.operations || [];
    const canonicalByTemporaryId = canonicalByItem.get(item) || new Map();
    const moves = sourceOperations.filter((operation) => operation.type === 'moveClass').map((operation) => ({
      ...operation,
      destinationId: canonicalByTemporaryId.get(operation.destinationId) || operation.destinationId
    }));
    for (const operation of moves) {
      const key = `destination:${operation.destinationId}`;
      const bucket = getBucket(key, item);
      const operationKey = JSON.stringify(operation);
      if (!bucket.operationKeys.has(operationKey)) {
        bucket.operationKeys.add(operationKey);
        bucket.operations.push(operation);
      }
      bucket.sourceProposalIds.push(item.proposal?.id);
      for (const uncertainty of item.proposal?.uncertainties || []) bucket.uncertainties.push(uncertainty);
    }
    for (const operation of sourceOperations.filter((candidate) => candidate.type !== 'addClass' && candidate.type !== 'moveClass')) {
      const key = `operation:${JSON.stringify(operation)}`;
      const bucket = getBucket(key, item);
      const operationKey = JSON.stringify(operation);
      if (!bucket.operationKeys.has(operationKey)) {
        bucket.operationKeys.add(operationKey);
        bucket.operations.push(operation);
      }
      bucket.sourceProposalIds.push(item.proposal?.id);
    }
  }

  const proposals = [];
  const groupBySource = new Map();
  const emittedAdditionIds = new Set();
  for (const [key, bucket] of buckets) {
    const destinationId = key.startsWith('destination:') ? key.slice('destination:'.length) : null;
    const additionChain = [];
    const visitedAdditions = new Set();
    let parentId = destinationId;
    while (parentId && additionByCanonicalId.has(parentId)) {
      if (visitedAdditions.has(parentId)) throw new Error('再編構造案の親子関係に循環があります。');
      visitedAdditions.add(parentId);
      const addition = additionByCanonicalId.get(parentId);
      additionChain.push(addition);
      parentId = addition.parentId || '';
    }
    additionChain.reverse();
    const additionsForProposal = additionChain.filter((addition) => !emittedAdditionIds.has(addition.temporaryId));
    additionsForProposal.forEach((addition) => emittedAdditionIds.add(addition.temporaryId));
    const maxMoves = 100 - additionChain.length;
    if (maxMoves < 1) throw new Error('再編の入れ子が深すぎて、親子構造と移動を一つの変更案にまとめられません。');
    const destination = destinationId ? editor.getState().classes.find((item) => item.id === destinationId) : null;
    for (let offset = 0; offset < bucket.operations.length; offset += maxMoves) {
      const part = [
        ...(offset === 0 ? additionsForProposal : []),
        ...bucket.operations.slice(offset, offset + maxMoves)
      ];
      const partNumber = Math.floor(offset / maxMoves) + 1;
      const id = `page_reorg_${proposals.length + 1}`;
      const moveIds = part.filter((operation) => operation.type === 'moveClass').map((operation) => operation.classId);
      const availableIds = [...new Set([
        ...moveIds,
        ...part.flatMap((operation) => [operation.destinationId, operation.parentId]).filter(Boolean),
        ...(bucket.base.availableIds || [])
      ])];
      let candidate = null;
      if (!part.some((operation) => operation.type === 'addClass')
        && !part.some((operation) => typeof operation.destinationId === 'string' && operation.destinationId.startsWith('reorg:'))) {
        candidate = editor.applyOperations(part, bucket.base.baseFingerprint, moveIds, availableIds, bucket.base.operationPolicy);
      }
      proposals.push({
        ...bucket.base,
        proposal: {
          ...bucket.base.proposal,
          id,
          title: additionChain.length
            ? `新設「${additionChain.at(-1).label}」への移動${partNumber > 1 ? ` ${partNumber}` : ''}`
            : destination ? `移動案（${destination.label}）${partNumber > 1 ? ` ${partNumber}` : ''}` : bucket.base.proposal?.title,
          summary: additionChain.length
            ? `新設構造と移動を ${part.filter((operation) => operation.type === 'moveClass').length}件まとめます。`
            : `移動操作 ${part.filter((operation) => operation.type === 'moveClass').length}件`,
          operations: part,
          uncertainties: [...new Set(bucket.uncertainties)].slice(0, 8)
        },
        operations: part,
        editableIds: [...new Set([...moveIds, ...(bucket.base.editableIds || [])])],
        availableIds,
        candidate,
        stage: null,
        structurePlanId,
        status: 'pending'
      });
      for (const sourceId of bucket.sourceProposalIds) {
        if (!groupBySource.has(sourceId)) groupBySource.set(sourceId, []);
        groupBySource.get(sourceId).push(id);
      }
    }
  }

  const alternatives = [];
  const seenGroups = new Set();
  for (const page of pageResults || []) {
    for (const group of page?.alternativeGroups || []) {
      const choices = (group.proposalIds || []).map((sourceId) => ({
        id: sourceId,
        proposalIds: [...new Set(groupBySource.get(sourceId) || [])]
      })).filter((choice) => choice.proposalIds.length);
      const ids = [...new Set(choices.flatMap((choice) => choice.proposalIds))];
      if (ids.length < 2) continue;
      const key = [...ids].sort().join('|');
      if (seenGroups.has(key)) continue;
      seenGroups.add(key);
      alternatives.push({ id: `page_alt_${alternatives.length + 1}`, proposalIds: ids, choices });
    }
  }

  return {
    proposals,
    alternativeGroups: alternatives,
    targetReviews: allReviews,
    blocked: allBlocked,
    scopeRequests: [...referenceRequests.values()],
    message: [...new Set((pageResults || []).map((result) => result?.message).filter(Boolean))].join('\n\n'),
    structureAssessment: {
      needsRevision: (pageResults || []).some((result) => result?.structureAssessment?.needsRevision),
      reason: compactReasons((pageResults || []).map((result) => result?.structureAssessment?.reason)),
      affectedTargetIds: [...new Set((pageResults || []).flatMap((result) =>
        result?.structureAssessment?.needsRevision ? result.structureAssessment.affectedTargetIds || [] : []))]
    },
    pageSummaries: (pageResults || []).map((result) => result?.pageSummary).filter(Boolean),
    categorySummary: [...buckets.entries()].filter(([key]) => key.startsWith('destination:')).map(([key, bucket]) => ({
      destinationId: key.slice('destination:'.length),
      label: bucket.addition?.label || editor.getState().classes.find((item) => item.id === key.slice('destination:'.length))?.label || '未特定',
      count: bucket.operations.filter((operation) => operation.type === 'moveClass').length,
      definition: String(bucket.base.proposal?.reason || bucket.base.proposal?.summary || '').slice(0, 300)
    }))
  };
}
