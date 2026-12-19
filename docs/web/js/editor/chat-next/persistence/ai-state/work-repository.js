import { CHANGE_OPERATIONS } from '../../conversation/turn-plan.js?v=20261204-full-prompt-review-v1';
import { createRecordId } from '../ids.js';
import { isReorganizationDiagnosticsEnabled, recordReorganizationPerformanceValues } from '../../work/reorganization-performance-metrics.js?v=20261209-dev3-reorganization-diagnostics-v2';

const STORAGE_KEY = 'classEditorChatNextWorkState-v1';
const STATUSES = new Set(['running', 'awaiting_user', 'proposal_review', 'unsupported', 'completed', 'cancelled', 'interrupted', 'stale', 'failed']);
const safeText = (value, limit) => {
  if (typeof value !== 'string') return '';
  if (value.length <= limit && value.trim() === value) return value;
  return value.trim().slice(0, limit);
};
const safeIds = (value) => Array.isArray(value)
  ? [...new Set(value.filter((id) => typeof id === 'string' && id.length <= 256))] : [];
const safeConversationMemo = (value) => value && typeof value === 'object' ? {
  summary: safeText(value.summary, 800),
  confirmedPoints: Array.isArray(value.confirmedPoints)
    ? value.confirmedPoints.slice(0, 12).filter((item) => typeof item === 'string').map((item) => item.slice(0, 300)) : [],
  preferences: Array.isArray(value.preferences)
    ? value.preferences.slice(0, 8).filter((item) => typeof item === 'string').map((item) => item.slice(0, 240)) : [],
  labelRules: Array.isArray(value.labelRules)
    ? value.labelRules.slice(0, 8).filter((item) => typeof item === 'string').map((item) => item.slice(0, 240)) : [],
  tentativeSuggestions: Array.isArray(value.tentativeSuggestions)
    ? value.tentativeSuggestions.slice(0, 8).filter((item) => typeof item === 'string').map((item) => item.slice(0, 300)) : [],
  openItems: Array.isArray(value.openItems)
    ? value.openItems.slice(0, 8).filter((item) => typeof item === 'string').map((item) => item.slice(0, 240)) : [],
  structureDesign: value.structureDesign && typeof value.structureDesign === 'object' ? {
    groupingRules: Array.isArray(value.structureDesign.groupingRules)
      ? value.structureDesign.groupingRules.slice(0, 12).filter((item) => typeof item === 'string').map((item) => item.slice(0, 300)) : [],
    maxDepthBelowFixedRoot: Number.isSafeInteger(value.structureDesign.maxDepthBelowFixedRoot)
      && value.structureDesign.maxDepthBelowFixedRoot >= 1 && value.structureDesign.maxDepthBelowFixedRoot <= 12
      ? value.structureDesign.maxDepthBelowFixedRoot : null,
    otherConstraints: Array.isArray(value.structureDesign.otherConstraints)
      ? value.structureDesign.otherConstraints.slice(0, 8).filter((item) => typeof item === 'string').map((item) => item.slice(0, 240)) : []
  } : null
} : null;
const safeMetric = (value) => Number.isFinite(value) && value >= 0 ? Math.min(value, 1_000_000_000_000) : 0;
function normalizeProposalCheckpoint(item) {
  if (!item || typeof item !== 'object' || !item.proposal || typeof item.proposal !== 'object') return null;
  const source = item.proposal;
  const proposal = {};
  for (const key of ['id', 'title', 'summary', 'reason']) {
    if (typeof source[key] === 'string') proposal[key] = source[key].slice(0, 4000);
  }
  for (const key of ['uncertainties', 'questions', 'operations', 'conflictGroups']) {
    if (Array.isArray(source[key])) proposal[key] = source[key];
  }
  try { JSON.stringify(proposal); } catch { return null; }
  const job = item.executionJob && typeof item.executionJob === 'object' ? item.executionJob : null;
  return {
    type: safeText(item.type, 40),
    proposal,
    reorganizationCleanupDeletion: item.reorganizationCleanupDeletion === true,
    status: safeText(item.status, 40),
    stage: safeText(item.stage, 40),
    structurePlanId: safeText(item.structurePlanId, 256),
    reorganizationPairId: safeText(item.reorganizationPairId, 256),
    structureDependencyId: safeText(item.structureDependencyId, 256),
    structureGateIds: safeIds(item.structureGateIds),
    structureGateGroups: Array.isArray(item.structureGateGroups)
      ? item.structureGateGroups.slice(0, 1000).map(safeIds).filter((ids) => ids.length > 1) : [],
    failureReason: safeText(item.failureReason, 1200),
    dependencyFailureReason: safeText(item.dependencyFailureReason, 1200),
    alternativeGroupId: safeText(item.alternativeGroupId, 256),
    choiceBundleId: safeText(item.choiceBundleId, 256),
    choiceBundleRootId: safeText(item.choiceBundleRootId, 256),
    choiceBundleMemberIds: safeIds(item.choiceBundleMemberIds),
    resolvedTemporaryIds: item.resolvedTemporaryIds && typeof item.resolvedTemporaryIds === 'object'
      ? Object.fromEntries(Object.entries(item.resolvedTemporaryIds).filter(([temporaryId, realId]) =>
        typeof temporaryId === 'string' && temporaryId.length <= 256 && typeof realId === 'string' && realId.length <= 256).slice(0, 500)) : {},
    excludedOperationIndexes: Array.isArray(item.excludedOperationIndexes)
      ? item.excludedOperationIndexes.filter(Number.isSafeInteger).slice(0, 100000) : [],
    selectedConflictChoices: item.selectedConflictChoices && typeof item.selectedConflictChoices === 'object'
      ? item.selectedConflictChoices : {},
    editableIds: safeIds(item.editableIds),
    availableIds: safeIds(item.availableIds),
    operationPolicy: item.operationPolicy && typeof item.operationPolicy === 'object' ? item.operationPolicy : null,
    baseFingerprint: safeText(item.baseFingerprint, 500000),
    baseDataHash: safeText(item.baseDataHash, 256),
    executionJob: job ? {
      status: safeText(job.status, 40),
      batchCount: Number.isSafeInteger(job.batchCount) ? job.batchCount : 0,
      totalOperations: Number.isSafeInteger(job.totalOperations) ? job.totalOperations : 0,
      operationIndexes: Array.isArray(job.operationIndexes) ? job.operationIndexes.filter(Number.isSafeInteger).slice(0, 100000) : [],
      completedOperationIndexes: Array.isArray(job.completedOperationIndexes)
        ? job.completedOperationIndexes.filter(Number.isSafeInteger).slice(0, 100000) : [],
      nextBatchIndex: Number.isSafeInteger(job.nextBatchIndex) ? job.nextBatchIndex : 0,
      expectedFingerprint: safeText(job.expectedFingerprint, 500000),
      failureReason: safeText(job.failureReason, 1200)
    } : null
  };
}

function normalizePagedReorganization(value) {
  if (!value || typeof value !== 'object' || typeof value.sourceFingerprint !== 'string'
    || !Array.isArray(value.pages)) return null;
  const pages = value.pages.slice(0, 2000).flatMap((page) => {
    if (!page || typeof page !== 'object' || typeof page.id !== 'string') return [];
    const result = page.result && typeof page.result === 'object' ? page.result : null;
    return [{
      id: safeText(page.id, 120),
      targetIds: safeIds(page.targetIds),
      status: ['pending', 'completed', 'failed', 'split'].includes(page.status) ? page.status : 'pending',
      error: safeText(page.error, 1000),
      result: result ? {
        status: safeText(result.status, 40),
        message: safeText(result.message, 4000),
        structureAssessment: result.structureAssessment && typeof result.structureAssessment === 'object' ? {
          needsRevision: result.structureAssessment.needsRevision === true,
          reason: safeText(result.structureAssessment.reason, 2000),
          affectedTargetIds: safeIds(result.structureAssessment.affectedTargetIds)
        } : { needsRevision: false, reason: '', affectedTargetIds: [] },
        pageSummary: result.pageSummary && typeof result.pageSummary === 'object' ? {
          categories: Array.isArray(result.pageSummary.categories) ? result.pageSummary.categories.slice(0, 500).map((item) => ({
            destinationId: safeText(item?.destinationId, 256), label: safeText(item?.label, 500),
            count: safeMetric(item?.count), definition: safeText(item?.definition, 300)
          })) : [],
          dispositionCounts: Object.fromEntries(['move', 'unchanged', 'hold', 'unprocessed'].map((key) =>
            [key, safeMetric(result.pageSummary.dispositionCounts?.[key])])),
          holdExamples: Array.isArray(result.pageSummary.holdExamples) ? result.pageSummary.holdExamples.slice(0, 5).map((item) => ({
            targetId: safeText(item?.targetId, 256), reason: safeText(item?.reason, 300)
          })) : [],
          uncertainties: Array.isArray(result.pageSummary.uncertainties)
            ? result.pageSummary.uncertainties.slice(0, 8).map((item) => safeText(item, 500)) : []
        } : null,
        proposals: Array.isArray(result.proposals) ? result.proposals.slice(0, 100).map((item) => {
          const normalized = normalizeProposalCheckpoint(item);
          return normalized ? { ...normalized, operations: normalized.proposal.operations || [] } : null;
        }).filter(Boolean) : [],
        alternativeGroups: Array.isArray(result.alternativeGroups)
          ? result.alternativeGroups.slice(0, 100).map((group) => ({ id: safeText(group.id, 256), proposalIds: safeIds(group.proposalIds) })).filter((group) => group.proposalIds.length > 1) : [],
        targetReviews: Array.isArray(result.targetReviews) ? result.targetReviews.slice(0, 10000).flatMap((item) => {
          if (!item || typeof item !== 'object' || typeof item.targetId !== 'string') return [];
          return [{
            targetId: safeText(item.targetId, 256), targetLabel: safeText(item.targetLabel, 500),
            disposition: ['move', 'unchanged', 'hold', 'unprocessed'].includes(item.disposition) ? item.disposition : 'unprocessed',
            reason: safeText(item.reason, 1500), destinationId: safeText(item.destinationId, 256),
            destinationLabel: safeText(item.destinationLabel, 500)
          }];
        }) : [],
        blocked: Array.isArray(result.blocked) ? result.blocked.slice(0, 1000).map((item) => ({
          reason: safeText(item?.reason, 1500), targetIds: safeIds(item?.targetIds)
        })) : [],
        scopeRequests: Array.isArray(result.scopeRequests) ? result.scopeRequests.slice(0, 1000).map((item) => ({
          classId: safeText(item?.classId, 256), needsReference: item?.needsReference === true, needsChange: item?.needsChange === true
        })).filter((item) => item.classId) : [],
        metrics: result.metrics && typeof result.metrics === 'object' ? {
          apiCalls: safeMetric(result.metrics.apiCalls), retries: safeMetric(result.metrics.retries),
          requestBytes: safeMetric(result.metrics.requestBytes), largestRequestBytes: safeMetric(result.metrics.largestRequestBytes),
          elapsedMs: safeMetric(result.metrics.elapsedMs), validationExclusionCount: safeMetric(result.metrics.validationExclusionCount)
        } : null
      } : null
    }];
  });
  const auditSource = value.classAudit && typeof value.classAudit === 'object' ? value.classAudit : null;
  const classAudit = auditSource?.version === 'class-audit-inventory-v1' && Array.isArray(auditSource.items) ? (() => {
    const items = auditSource.items.slice(0, 25000).flatMap((item) => {
      if (!item || typeof item !== 'object' || typeof item.targetId !== 'string') return [];
      return [{
        targetId: safeText(item.targetId, 256), label: safeText(item.label, 500),
        type: ['top', 'middle', 'class'].includes(item.type) ? item.type : 'class',
        currentParentId: safeText(item.currentParentId, 256),
        currentPath: Array.isArray(item.currentPath) ? item.currentPath.slice(0, 64).map((part) => ({
          id: safeText(part?.id, 256), label: safeText(part?.label, 500),
          type: ['top', 'middle', 'class'].includes(part?.type) ? part.type : 'class'
        })) : [],
        similarityHintGroup: safeText(item.similarityHintGroup, 256),
        status: ['pending', 'suggested', 'confirmed', 'hold'].includes(item.status) ? item.status : 'pending',
        reason: safeText(item.reason, 1500), destinationId: safeText(item.destinationId, 256),
        destinationLabel: safeText(item.destinationLabel, 500)
      }];
    });
    const counts = { total: items.length, pending: 0, suggested: 0, confirmed: 0, hold: 0 };
    for (const item of items) counts[item.status] += 1;
    return {
      version: 'class-audit-inventory-v1', sourceFingerprint: safeText(auditSource.sourceFingerprint, 500000),
      sourceStateSignature: safeText(auditSource.sourceStateSignature, 64), dataVersion: safeText(auditSource.dataVersion, 256),
      targetIds: safeIds(auditSource.targetIds).slice(0, 25000), items, counts
    };
  })() : null;
  return {
    version: safeText(value.version, 80),
    scopeSignature: safeText(value.scopeSignature, 500000),
    sourceFingerprint: safeText(value.sourceFingerprint, 500000),
    sourceStateSignature: safeText(value.sourceStateSignature, 64),
    pageSize: Number.isSafeInteger(value.pageSize) ? Math.max(1, Math.min(value.pageSize, 1000)) : 100,
    revisionCount: Number.isSafeInteger(value.revisionCount) ? Math.max(0, Math.min(value.revisionCount, 2)) : 0,
    structureApproval: ['pending', 'approved'].includes(value.structureApproval) ? value.structureApproval : null,
    structurePlanState: value.structurePlanState === 'ready' || value.structureApproval === 'approved' ? 'ready' : 'planning',
    structurePlan: value.structurePlan && typeof value.structurePlan === 'object' ? {
      version: safeText(value.structurePlan.version, 80),
      ...(value.structurePlan.structureContract === 'instance-upper-terminal-v1'
        ? { structureContract: value.structurePlan.structureContract } : {}),
      structureSignature: safeText(value.structurePlan.structureSignature, 500000),
      structureContextMode: ['selected_targets_only', 'use_existing_structure'].includes(value.structurePlan.structureContextMode)
        ? value.structurePlan.structureContextMode : 'selected_targets_only',
      structureApplied: value.structurePlan.structureApplied === true,
      appliedClassIds: safeIds(value.structurePlan.appliedClassIds),
      sourceFingerprint: safeText(value.structurePlan.sourceFingerprint, 500000),
      sourceStateSignature: safeText(value.structurePlan.sourceStateSignature, 64),
      rootIds: safeIds(value.structurePlan.rootIds),
      targetIds: safeIds(value.structurePlan.targetIds),
      targetTypes: Array.isArray(value.structurePlan.targetTypes)
        ? [...new Set(value.structurePlan.targetTypes.filter((item) => ['top', 'middle', 'class'].includes(item)))] : [],
      preservedOldMiddleIds: safeIds(value.structurePlan.preservedOldMiddleIds),
      cleanupDeletions: safeIds(value.structurePlan.cleanupDeletions),
      excludedOldMiddleIds: safeIds(value.structurePlan.excludedOldMiddleIds),
      categories: Array.isArray(value.structurePlan.categories) ? value.structurePlan.categories.slice(0, 100).flatMap((item) => {
        if (!item || !['existing_middle', 'new_middle', 'new_top'].includes(item.kind)) return [];
        const id = safeText(item.id, 256);
        const label = safeText(item.label, 160);
        const criteria = safeText(item.criteria, 500);
        if (!id || !label || !criteria) return [];
        const category = {
          id, kind: item.kind,
          classId: item.kind === 'existing_middle' ? safeText(item.classId, 256) || null : null,
          tempId: ['new_middle', 'new_top'].includes(item.kind) ? safeText(item.tempId, 256) || null : null,
          label, parentId: safeText(item.parentId, 256) || null, criteria,
          ...(item.parentKey ? { parentKey: safeText(item.parentKey, 40) } : {}),
          ...(item.currentParentId ? { currentParentId: safeText(item.currentParentId, 256) } : {})
        };
        if (['new_middle', 'new_top'].includes(item.kind)) category.key = safeText(item.key, 40) || null;
        if (item.kind === 'new_top') category.rootKey = safeText(item.rootKey, 40) || null;
        return [category];
      }) : [],
      additions: Array.isArray(value.structurePlan.additions) ? value.structurePlan.additions.slice(0, 100).flatMap((item) => {
        if (!item || !['top', 'middle'].includes(item.classType)) return [];
        const temporaryId = safeText(item.temporaryId, 256);
        const label = safeText(item.label, 160);
        const parentId = safeText(item.parentId, 256) || null;
        if (!temporaryId || !label || (item.classType === 'middle' && !parentId)
          || (item.classType === 'top' && parentId !== null)) return [];
        return [{ temporaryId, label, parentId, classType: item.classType, description: safeText(item.description, 500) }];
      }) : [],
      moves: Array.isArray(value.structurePlan.moves) ? value.structurePlan.moves.slice(0, 100).flatMap((item) => {
        const classId = safeText(item?.classId, 256);
        const destinationId = safeText(item?.destinationId, 256);
        return classId && destinationId ? [{ type: 'moveClass', classId, destinationId }] : [];
      }) : [],
      rejectedCategories: Array.isArray(value.structurePlan.rejectedCategories)
        ? value.structurePlan.rejectedCategories.slice(0, 100).flatMap((item) => {
          const label = safeText(item?.label, 160);
          const criteria = safeText(item?.criteria, 500);
          if (!label || !criteria) return [];
          return [{ label, criteria, reason: safeText(item.reason, 200) || '新設分類先の親クラスが許可範囲外' }];
        }) : []
    } : null,
    pages,
    ...(classAudit ? { classAudit } : {})
  };
}

function measureCheckpointFingerprintStorage(checkpoint) {
  const pageFingerprints = [];
  for (const page of checkpoint?.pagedReorganization?.pages || []) {
    for (const item of page?.result?.proposals || []) {
      if (typeof item?.baseFingerprint === 'string') pageFingerprints.push(item.baseFingerprint);
    }
  }
  const reviewFingerprints = (checkpoint?.proposals || [])
    .map((item) => item?.baseFingerprint)
    .filter((value) => typeof value === 'string');
  const summarize = (values) => {
    const uniqueValues = new Set(values);
    return {
      count: values.length,
      totalCharacters: values.reduce((sum, value) => sum + value.length, 0),
      uniqueCount: uniqueValues.size,
      uniqueCharacters: [...uniqueValues].reduce((sum, value) => sum + value.length, 0),
      largestCharacters: values.reduce((max, value) => Math.max(max, value.length), 0)
    };
  };
  const pageState = checkpoint?.pagedReorganization;
  const structurePlan = checkpoint?.structurePlan;
  return {
    pageProposalCount: (pageState?.pages || []).reduce((sum, page) => sum + (page?.result?.proposals?.length || 0), 0),
    pageBaseFingerprints: summarize(pageFingerprints),
    reviewProposalCount: (checkpoint?.proposals || []).length,
    reviewBaseFingerprints: summarize(reviewFingerprints),
    pagedSourceFingerprintCharacters: typeof pageState?.sourceFingerprint === 'string' ? pageState.sourceFingerprint.length : 0,
    structureSourceFingerprintCharacters: typeof structurePlan?.sourceFingerprint === 'string' ? structurePlan.sourceFingerprint.length : 0
  };
}

function cloneWorkRecordWithInternedFingerprints(record) {
  const fingerprintIds = new Map();
  const fingerprints = [];
  const seen = new WeakMap();
  const clone = (value) => {
    if (!value || typeof value !== 'object') return value;
    if (seen.has(value)) return seen.get(value);
    if (Array.isArray(value)) {
      const copy = new Array(value.length);
      seen.set(value, copy);
      for (let index = 0; index < value.length; index += 1) {
        if (Object.hasOwn(value, index)) copy[index] = clone(value[index]);
      }
      return copy;
    }
    const copy = {};
    seen.set(value, copy);
    for (const [key, item] of Object.entries(value)) {
      if (['baseFingerprint', 'expectedFingerprint', 'sourceFingerprint'].includes(key)
        && typeof item === 'string') {
        let index = fingerprintIds.get(item);
        if (index === undefined) {
          index = fingerprints.length;
          fingerprintIds.set(item, index);
          fingerprints.push(item);
        }
        copy[`${key}Ref`] = index;
      } else copy[key] = clone(item);
    }
    return copy;
  };
  const copy = clone(record);
  if (fingerprints.length) copy._storedFingerprints = fingerprints;
  return copy;
}

function stringifyWorkRecordsWithInternedFingerprints(records) {
  return JSON.stringify(records.map(cloneWorkRecordWithInternedFingerprints));
}

function expandInternedWorkFingerprints(record) {
  const fingerprints = Array.isArray(record?._storedFingerprints) ? record._storedFingerprints : [];
  const restoreReferences = (value, seen = new WeakSet()) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item) => restoreReferences(item, seen));
      return;
    }
    for (const field of ['baseFingerprint', 'expectedFingerprint', 'sourceFingerprint']) {
      const refField = `${field}Ref`;
      const index = value[refField];
      if (!Number.isSafeInteger(index) || index < 0 || index >= fingerprints.length) continue;
      value[field] = fingerprints[index];
      delete value[refField];
    }
    Object.values(value).forEach((item) => restoreReferences(item, seen));
  };
  restoreReferences(record?.checkpoint);
  if (record && typeof record === 'object') delete record._storedFingerprints;
  return record;
}

function normalizeWork(record) {
  if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id
    || typeof record.conversationId !== 'string' || !record.conversationId) return null;
  const status = STATUSES.has(record.status) ? record.status : 'interrupted';
  return {
    id: record.id,
    conversationId: record.conversationId,
    objective: safeText(record.objective, 1200),
    policy: safeText(record.policy, 2400),
    structureMode: ['existing', 'design'].includes(record.structureMode) ? record.structureMode : 'existing',
    reorganizationStyle: ['not_applicable', 'undetermined', 'targeted_adjustment', 'rebuild_subclasses'].includes(record.reorganizationStyle)
      ? record.reorganizationStyle : 'not_applicable',
    structureContextMode: ['selected_targets_only', 'use_existing_structure'].includes(record.structureContextMode)
      ? record.structureContextMode : 'selected_targets_only',
    conversationMemo: safeConversationMemo(record.conversationMemo || (record.structureNotes ? {
      summary: '', confirmedPoints: record.structureNotes.confirmedDecisions || [], preferences: [], labelRules: record.structureNotes.labelRules || [],
      tentativeSuggestions: record.structureNotes.tentativeSuggestions || [], openItems: record.structureNotes.unresolvedQuestions || [],
      structureDesign: {
        groupingRules: record.structureNotes.confirmedDecisions || [],
        maxDepthBelowFixedRoot: record.structureNotes.maxDepthBelowFixedRoot,
        otherConstraints: []
      }
    } : null)),
    targetTypes: Array.isArray(record.targetTypes)
      ? [...new Set(record.targetTypes.filter((item) => ['top', 'middle', 'class'].includes(item)))] : [],
    requestedOperations: Array.isArray(record.requestedOperations)
      ? [...new Set(record.requestedOperations.filter((item) => CHANGE_OPERATIONS.includes(item)))] : [],
    effectiveOperations: Array.isArray(record.effectiveOperations)
      ? [...new Set(record.effectiveOperations.filter((item) => CHANGE_OPERATIONS.includes(item)))] : [],
    scope: record.scope && typeof record.scope === 'object' ? {
      rootIds: safeIds(record.scope.rootIds),
      explicitlySelectedIds: safeIds(record.scope.explicitlySelectedIds),
      editableIds: safeIds(record.scope.editableIds),
      referenceIds: safeIds(record.scope.referenceIds),
      referenceHierarchy: typeof record.scope.referenceHierarchy === 'boolean' ? record.scope.referenceHierarchy : null,
      dataVersion: safeText(record.scope.dataVersion, 256),
      stateSignature: safeText(record.scope.stateSignature, 64)
    } : null,
    checkpoint: record.checkpoint && typeof record.checkpoint === 'object' ? {
      stage: safeText(record.checkpoint.stage, 100),
      cursor: Number.isSafeInteger(record.checkpoint.cursor) && record.checkpoint.cursor >= 0 ? record.checkpoint.cursor : 0,
      completedIds: safeIds(record.checkpoint.completedIds),
      remainingIds: safeIds(record.checkpoint.remainingIds),
      dataVersion: safeText(record.checkpoint.dataVersion, 256),
      structurePartitioning: record.checkpoint.structurePartitioning
        && record.checkpoint.structurePartitioning.version === 'structure-partitioning-v2'
        && Array.isArray(record.checkpoint.structurePartitioning.partitions) ? {
          version: 'structure-partitioning-v2',
          scopeSignature: safeText(record.checkpoint.structurePartitioning.scopeSignature, 500000),
          partitions: record.checkpoint.structurePartitioning.partitions.slice(0, 1000).flatMap((part) => {
            if (!part || typeof part.id !== 'string' || !Array.isArray(part.categories)) return [];
            const categories = part.categories.slice(0, 1000).flatMap((item) => {
              if (!item || !['new_middle', 'existing_middle'].includes(item.k)) return [];
              return [{ k: item.k, c: item.c == null ? null : safeText(item.c, 500),
                i: item.i == null ? null : safeText(item.i, 80), n: safeText(item.n, 500),
                p: item.p == null ? null : safeText(item.p, 500), q: item.q == null ? null : safeText(item.q, 80),
                r: safeText(item.r, 1000) }];
            });
            return categories.length ? [{ id: safeText(part.id, 256), categories }] : [];
          })
        } : null,
      scopeRestorationRevisionCount: Number.isSafeInteger(record.checkpoint.scopeRestorationRevisionCount)
        ? Math.max(0, Math.min(record.checkpoint.scopeRestorationRevisionCount, 2)) : 0,
      scopeRestorationNotice: record.checkpoint.scopeRestorationNotice
        && typeof record.checkpoint.scopeRestorationNotice === 'object' ? {
          previousTargetCount: safeMetric(record.checkpoint.scopeRestorationNotice.previousTargetCount),
          currentTargetCount: safeMetric(record.checkpoint.scopeRestorationNotice.currentTargetCount)
        } : null,
      partialReorganization: record.checkpoint.partialReorganization
        && Array.isArray(record.checkpoint.partialReorganization.remainingIds) ? {
          remainingIds: safeIds(record.checkpoint.partialReorganization.remainingIds),
          sourceFingerprint: safeText(record.checkpoint.partialReorganization.sourceFingerprint, 500000)
        } : null,
      fixedMoveDestinations: record.checkpoint.fixedMoveDestinations
        && record.checkpoint.fixedMoveDestinations.version === 'fixed-existing-move-destinations-v1'
        ? {
          version: 'fixed-existing-move-destinations-v1',
          sourceFingerprint: safeText(record.checkpoint.fixedMoveDestinations.sourceFingerprint, 500000),
          scopeSignature: safeText(record.checkpoint.fixedMoveDestinations.scopeSignature, 500000),
          targetIds: safeIds(record.checkpoint.fixedMoveDestinations.targetIds),
          categories: Array.isArray(record.checkpoint.fixedMoveDestinations.categories)
            ? record.checkpoint.fixedMoveDestinations.categories.slice(0, 5000).flatMap((item) => {
              if (!item || !['existing_middle', 'existing_top'].includes(item.kind)) return [];
              const id = safeText(item.id, 500);
              const classId = safeText(item.classId, 500);
              const label = safeText(item.label, 160);
              if (!id || !classId || !label) return [];
              return [{ id, kind: item.kind, classId, tempId: null, label, parentId: null,
                criteria: safeText(item.criteria, 500) }];
            }) : []
        }
        : null,
        pagedReorganization: normalizePagedReorganization(record.checkpoint.pagedReorganization),
      metrics: record.checkpoint.metrics && typeof record.checkpoint.metrics === 'object' ? {
        apiCalls: safeMetric(record.checkpoint.metrics.apiCalls),
        retries: safeMetric(record.checkpoint.metrics.retries),
        requestBytes: safeMetric(record.checkpoint.metrics.requestBytes),
        largestRequestBytes: safeMetric(record.checkpoint.metrics.largestRequestBytes),
        elapsedMs: safeMetric(record.checkpoint.metrics.elapsedMs),
        validationExclusionCount: safeMetric(record.checkpoint.metrics.validationExclusionCount),
        batchFailureCount: safeMetric(record.checkpoint.metrics.batchFailureCount)
      } : null,
      structurePlan: record.checkpoint.structurePlan && typeof record.checkpoint.structurePlan === 'object' ? {
        id: safeText(record.checkpoint.structurePlan.id, 256),
        createdAt: Number.isFinite(record.checkpoint.structurePlan.createdAt) ? record.checkpoint.structurePlan.createdAt : 0,
        iterationCount: Number.isSafeInteger(record.checkpoint.structurePlan.iterationCount)
          ? Math.max(0, Math.min(record.checkpoint.structurePlan.iterationCount, 2)) : 0,
        maxRevisions: Number.isSafeInteger(record.checkpoint.structurePlan.maxRevisions)
          ? Math.max(0, Math.min(record.checkpoint.structurePlan.maxRevisions, 2)) : 0,
        converged: typeof record.checkpoint.structurePlan.converged === 'boolean'
          ? record.checkpoint.structurePlan.converged : null,
        revisionReason: safeText(record.checkpoint.structurePlan.revisionReason, 2000),
        affectedTargetIds: safeIds(record.checkpoint.structurePlan.affectedTargetIds),
        sourceFingerprint: safeText(record.checkpoint.structurePlan.sourceFingerprint, 500000),
        sourceStateSignature: safeText(record.checkpoint.structurePlan.sourceStateSignature, 64),
        targetIds: safeIds(record.checkpoint.structurePlan.targetIds),
        referenceIds: safeIds(record.checkpoint.structurePlan.referenceIds),
        allowedOperations: Array.isArray(record.checkpoint.structurePlan.allowedOperations)
          ? [...new Set(record.checkpoint.structurePlan.allowedOperations.filter((operation) => CHANGE_OPERATIONS.includes(operation)))] : [],
        structureProposalIds: safeIds(record.checkpoint.structurePlan.structureProposalIds),
        structureOperationIds: safeIds(record.checkpoint.structurePlan.structureOperationIds),
        structureAlternativeGroups: Array.isArray(record.checkpoint.structurePlan.structureAlternativeGroups)
          ? record.checkpoint.structurePlan.structureAlternativeGroups.slice(0, 1000).map(safeIds).filter((ids) => ids.length > 1) : [],
        moveDependencies: Array.isArray(record.checkpoint.structurePlan.moveDependencies)
          ? record.checkpoint.structurePlan.moveDependencies.slice(0, 10000).flatMap((item) =>
            item && typeof item === 'object' && typeof item.movementProposalId === 'string'
              && typeof item.structureProposalId === 'string'
              ? [{
                movementProposalId: safeText(item.movementProposalId, 256),
                structureProposalId: safeText(item.structureProposalId, 256),
                requiredStructureProposalIds: safeIds(item.requiredStructureProposalIds),
                structureAlternativeGroups: Array.isArray(item.structureAlternativeGroups)
                  ? item.structureAlternativeGroups.slice(0, 1000).map(safeIds).filter((ids) => ids.length > 1) : []
              }] : []) : []
      } : null,
      targetReviews: Array.isArray(record.checkpoint.targetReviews) ? record.checkpoint.targetReviews.slice(0, 25000).flatMap((item) => {
        if (!item || typeof item !== 'object' || !['move', 'unchanged', 'hold', 'unprocessed'].includes(item.disposition)) return [];
        return [{
          targetId: safeText(item.targetId, 256),
          targetLabel: safeText(item.targetLabel, 500),
          disposition: item.disposition,
          reason: safeText(item.reason, 1500),
          destinationId: safeText(item.destinationId, 256),
          destinationLabel: safeText(item.destinationLabel, 500)
        }];
      }) : [],
      proposals: (() => {
        if (!Array.isArray(record.checkpoint.proposals)) return [];
        return record.checkpoint.proposals.map(normalizeProposalCheckpoint).filter(Boolean);
      })(),
      lastFailure: record.checkpoint.lastFailure && typeof record.checkpoint.lastFailure === 'object' ? {
        code: safeText(record.checkpoint.lastFailure.code, 100),
        message: safeText(record.checkpoint.lastFailure.message, 1200),
        occurredAt: Number.isFinite(record.checkpoint.lastFailure.occurredAt) ? record.checkpoint.lastFailure.occurredAt : 0
      } : null
    } : null,
    pendingInteraction: record.pendingInteraction && typeof record.pendingInteraction === 'object'
      && typeof record.pendingInteraction.question === 'string' ? {
        id: safeText(record.pendingInteraction.id, 160),
        question: safeText(record.pendingInteraction.question, 1200),
        options: Array.isArray(record.pendingInteraction.options)
          ? record.pendingInteraction.options.slice(0, 4).map((option) => safeText(option, 300)) : []
      } : null,
    status,
    errorCode: safeText(record.errorCode, 100),
    errorMessage: safeText(record.errorMessage, 1200),
    createdAt: Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
    updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now()
  };
}

export function createWorkRepository({ storage, key = STORAGE_KEY, makeId = () => createRecordId('work'), now = () => Date.now() }) {
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') {
    throw new TypeError('作業保存アダプターが必要です。');
  }
  async function readAll() {
    try {
      const parsed = JSON.parse((await storage.get(key)) || '[]');
      return Array.isArray(parsed) ? parsed.map(expandInternedWorkFingerprints).map(normalizeWork).filter(Boolean) : [];
    } catch { return []; }
  }
  async function writeAll(records, preserveId = null, writeMetrics = null) {
    const normalizeStartedAt = writeMetrics ? globalThis.performance?.now?.() ?? Date.now() : null;
    const pending = records.map(normalizeWork).filter(Boolean);
    if (writeMetrics) writeMetrics.writeNormalizeMs = (globalThis.performance?.now?.() ?? Date.now()) - normalizeStartedAt;
    const writePending = async () => {
      const serializeStartedAt = writeMetrics ? globalThis.performance?.now?.() ?? Date.now() : null;
      const serialized = stringifyWorkRecordsWithInternedFingerprints(pending);
      if (writeMetrics) {
        writeMetrics.serializationMs += (globalThis.performance?.now?.() ?? Date.now()) - serializeStartedAt;
        writeMetrics.serializedCharacters = serialized.length;
        writeMetrics.recordCount = pending.length;
      }
      const storageStartedAt = writeMetrics ? globalThis.performance?.now?.() ?? Date.now() : null;
      const saved = await storage.set(key, serialized);
      if (writeMetrics) {
        writeMetrics.storageWriteMs += (globalThis.performance?.now?.() ?? Date.now()) - storageStartedAt;
        writeMetrics.writeAttempts += 1;
      }
      return saved;
    };
    if (await writePending()) return true;

    // Keep the active work record and evict older records if the backing store
    // rejects a write because its available quota is exhausted.
    const discardable = pending
      .filter((record) => record.id !== preserveId)
      .sort((left, right) => left.updatedAt - right.updatedAt);
    while (discardable.length) {
      const discarded = discardable.shift();
      const index = pending.findIndex((record) => record.id === discarded.id);
      if (index >= 0) pending.splice(index, 1);
      if (await writePending()) return true;
    }
    return false;
  }
  return Object.freeze({
    async create(input) {
      const record = normalizeWork({ ...input, id: makeId(), createdAt: now(), updatedAt: now() });
      if (!record) throw new TypeError('作業記録に会話IDが必要です。');
      const records = await readAll();
      if (!await writeAll([record, ...records], record.id)) throw new Error('作業状態を保存できませんでした。');
      return record;
    },
    async get({ conversationId, workId }) {
      return (await readAll()).find((record) => record.id === workId && record.conversationId === conversationId) || null;
    },
    async list({ conversationId }) {
      return (await readAll()).filter((record) => record.conversationId === conversationId)
        .sort((left, right) => right.updatedAt - left.updatedAt);
    },
    async update({ id, patch }) {
      const checkpoint = patch?.checkpoint;
      const pageState = checkpoint?.pagedReorganization;
      const measureReorganization = Boolean(isReorganizationDiagnosticsEnabled()
        && pageState && /^reorganization_/u.test(checkpoint.stage || ''));
      const readStartedAt = measureReorganization ? globalThis.performance?.now?.() ?? Date.now() : null;
      const records = await readAll();
      const readMs = measureReorganization ? (globalThis.performance?.now?.() ?? Date.now()) - readStartedAt : 0;
      const index = records.findIndex((record) => record.id === id);
      if (index < 0) return false;
      records[index] = normalizeWork({ ...records[index], ...patch, id, updatedAt: now() });
      const writeMetrics = measureReorganization ? {
        readMs, serializationMs: 0, storageWriteMs: 0, writeAttempts: 0,
        serializedCharacters: 0, recordCount: 0
      } : null;
      const saved = await writeAll(records, id, writeMetrics);
      if (writeMetrics) {
        const memory = globalThis.performance?.memory;
        recordReorganizationPerformanceValues({
          phase: 'repository_save',
          elapsedMs: writeMetrics.readMs + writeMetrics.writeNormalizeMs
            + writeMetrics.serializationMs + writeMetrics.storageWriteMs,
          completedPages: Array.isArray(pageState.pages) ? pageState.pages.filter((page) => page.status === 'completed').length : 0,
          totalPages: Array.isArray(pageState.pages) ? pageState.pages.length : 0,
          targetCount: (checkpoint.completedIds?.length || 0) + (checkpoint.remainingIds?.length || 0),
          readAndNormalizeMs: writeMetrics.readMs,
          writeNormalizeMs: writeMetrics.writeNormalizeMs,
          jsonStringifyMs: writeMetrics.serializationMs,
          indexedDbWriteMs: writeMetrics.storageWriteMs,
          jsonCharacters: writeMetrics.serializedCharacters,
          ...(() => {
            const stats = measureCheckpointFingerprintStorage(records[index]?.checkpoint);
            return {
              pageProposalCount: stats.pageProposalCount,
              pageBaseFingerprintCount: stats.pageBaseFingerprints.count,
              pageBaseFingerprintCharacters: stats.pageBaseFingerprints.totalCharacters,
              pageBaseFingerprintUniqueCount: stats.pageBaseFingerprints.uniqueCount,
              pageBaseFingerprintUniqueCharacters: stats.pageBaseFingerprints.uniqueCharacters,
              pageBaseFingerprintLargestCharacters: stats.pageBaseFingerprints.largestCharacters,
              reviewProposalCount: stats.reviewProposalCount,
              reviewBaseFingerprintCount: stats.reviewBaseFingerprints.count,
              reviewBaseFingerprintCharacters: stats.reviewBaseFingerprints.totalCharacters,
              reviewBaseFingerprintUniqueCount: stats.reviewBaseFingerprints.uniqueCount,
              reviewBaseFingerprintUniqueCharacters: stats.reviewBaseFingerprints.uniqueCharacters,
              reviewBaseFingerprintLargestCharacters: stats.reviewBaseFingerprints.largestCharacters,
              pagedSourceFingerprintCharacters: stats.pagedSourceFingerprintCharacters,
              structureSourceFingerprintCharacters: stats.structureSourceFingerprintCharacters
            };
          })(),
          recordCount: writeMetrics.recordCount,
          writeAttempts: writeMetrics.writeAttempts,
          heapUsedBytes: Number.isFinite(memory?.usedJSHeapSize) ? memory.usedJSHeapSize : null,
          heapLimitBytes: Number.isFinite(memory?.jsHeapSizeLimit) ? memory.jsHeapSizeLimit : null
        }, records[index].conversationId);
      }
      return saved;
    }
  });
}
