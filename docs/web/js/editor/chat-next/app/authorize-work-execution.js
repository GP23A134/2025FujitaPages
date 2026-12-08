import { createAuthorizedScope, validateProposedPlanAgainstScope } from '../conversation/plan-authorization.js?v=20261209-plan-authorization-v1';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function authorizeWorkExecution({ work, plan, workContext } = {}) {
  const snapshot = workContext?.scopeSnapshot || workContext?.expandedScopeSnapshot;
  if (!isRecord(work) || !isRecord(plan) || !isRecord(workContext) || !isRecord(snapshot)) {
    return { valid: false, errors: ['作業ID、計画、作業範囲を確認できません。'] };
  }

  const editableIds = Array.isArray(snapshot.editableIds) ? snapshot.editableIds : [];
  const editableIdSet = new Set(editableIds);
  const referenceIds = Array.isArray(snapshot.referenceIds)
    ? snapshot.referenceIds.filter((id) => !editableIdSet.has(id))
    : [];
  const targetTypes = [...new Set((snapshot.selectedClasses || [])
    .map((item) => item?.type).filter((type) => ['top', 'middle', 'class'].includes(type)))];
  const allowedOperations = Array.isArray(plan.effectiveOperations)
    ? plan.effectiveOperations
    : Array.isArray(work.effectiveOperations) ? work.effectiveOperations : [];

  let authorizedScope;
  try {
    authorizedScope = createAuthorizedScope({
      workId: work.id,
      editableIds,
      referenceIds,
      allowedTargetTypes: targetTypes,
      allowedOperations,
      dataFingerprint: snapshot.fingerprint,
      dataVersion: snapshot.dataVersion,
      // The current app has a page width, but no unified per-work call/time/token/page budget.
      budget: { maxCalls: null, maxElapsedMs: null, maxTokens: null, maxPages: null }
    });
  } catch (error) {
    return { valid: false, errors: [error.message || '作業範囲を検証できません。'] };
  }

  // Existing policy authorization has already reduced effectiveOperations.
  // Validate only the app-approved intent that is about to reach the proposal engine.
  const authorizedIntent = {
    changeOperations: allowedOperations,
    targetTypes,
    scopeNeeds: plan.scopeNeeds,
    dataNeeds: plan.dataNeeds
  };
  const validation = validateProposedPlanAgainstScope(authorizedIntent, authorizedScope);
  return validation.valid
    ? { ...validation, scope: authorizedScope }
    : validation;
}
